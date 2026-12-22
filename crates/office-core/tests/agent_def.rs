//! N2: agent definitions read from an installed plugin. Trees live in unique temp dirs
//! and carry invented text only.
use office_core::agent_def::{
    card, parse_agent_md, valid_ident, CardStatus, DefCache, DESCRIPTION_MAX_CHARS, FILE_MAX_BYTES, PROMPT_MAX_BYTES,
};
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};

const PLUGIN: &str = "demo-agents";

struct Tree {
    tmp: tempfile::TempDir,
}

impl Tree {
    fn new() -> Tree {
        Tree { tmp: tempfile::tempdir().unwrap() }
    }
    fn claude(&self) -> &Path {
        self.tmp.path()
    }
    fn plugins(&self) -> PathBuf {
        self.claude().join("plugins")
    }
    /// A plugin install under `cache/` with the given agent files; registers it in the index.
    fn install(&self, plugin: &str, version: &str, scope: &str, agents: &[(&str, &str)]) -> PathBuf {
        let root = self.plugins().join("cache").join("mk").join(plugin).join(version);
        fs::create_dir_all(root.join("agents")).unwrap();
        for (file, text) in agents {
            fs::write(root.join("agents").join(file), text).unwrap();
        }
        self.register(plugin, &root, version, scope);
        root
    }
    fn register(&self, plugin: &str, path: &Path, version: &str, scope: &str) {
        let idx = self.plugins().join("installed_plugins.json");
        let mut v: serde_json::Value = fs::read(&idx)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_else(|| json!({"version":2,"plugins":{}}));
        let key = format!("{plugin}@mk");
        let arr = v["plugins"][&key].as_array().cloned().unwrap_or_default();
        let mut arr = arr;
        arr.push(json!({"scope":scope,"installPath":path.to_string_lossy(),"version":version}));
        v["plugins"][&key] = json!(arr);
        fs::create_dir_all(self.plugins()).unwrap();
        fs::write(&idx, v.to_string()).unwrap();
    }
}

fn agent(desc: &str, model: &str, body: &str) -> String {
    format!("---\nname: demo\ndescription: {desc}\nmodel: {model}\n---\n{body}")
}

fn get(t: &Tree, plugin: Option<&str>, name: &str) -> office_core::agent_def::AgentCard {
    card(t.claude(), plugin, name, &mut DefCache::default())
}

// ---- frontmatter ----

#[test]
fn frontmatter_plain_quoted_and_block() {
    let (fm, body) = parse_agent_md("---\nname: a\ndescription: Plain text here\nmodel: opus\ntools: Read, Write\n---\nBody\nlines\n");
    assert_eq!(fm.name.as_deref(), Some("a"));
    assert_eq!(fm.description.as_deref(), Some("Plain text here"));
    assert_eq!(fm.model.as_deref(), Some("opus"));
    assert_eq!(body, "Body\nlines\n");

    let (fm, _) = parse_agent_md("---\ndescription: \"Say \\\"hi\\\" and \\\\ go\"\n---\nx");
    assert_eq!(fm.description.as_deref(), Some("Say \"hi\" and \\ go"));

    let (fm, _) = parse_agent_md("---\ndescription: 'It''s fine: ok'\n---\nx");
    assert_eq!(fm.description.as_deref(), Some("It's fine: ok"));

    let (fm, _) = parse_agent_md("---\ndescription: |\n  line one\n  line two\nmodel: sonnet\n---\nx");
    assert_eq!(fm.description.as_deref(), Some("line one\nline two"));
    assert_eq!(fm.model.as_deref(), Some("sonnet"));

    let (fm, _) = parse_agent_md("---\ndescription: >\n  folded one\n  folded two\n\n  second para\n---\nx");
    assert_eq!(fm.description.as_deref(), Some("folded one folded two\nsecond para"));
}

#[test]
fn frontmatter_bom_and_crlf() {
    let (fm, body) = parse_agent_md("\u{feff}---\r\nname: a\r\ndescription: \"crlf desc\"\r\nmodel: opus\r\n---\r\nBody\r\nmore");
    assert_eq!(fm.name.as_deref(), Some("a"));
    assert_eq!(fm.description.as_deref(), Some("crlf desc"));
    assert_eq!(fm.model.as_deref(), Some("opus"));
    assert_eq!(body, "Body\r\nmore");
}

#[test]
fn no_frontmatter_is_all_body() {
    let (fm, body) = parse_agent_md("Just a prompt.\nSecond line.");
    assert_eq!(fm.description, None);
    assert_eq!(body, "Just a prompt.\nSecond line.");
    // unclosed block: also all body
    let (fm, body) = parse_agent_md("---\nname: a\nno closing");
    assert_eq!(fm.name, None);
    assert!(body.starts_with("---"));
}

#[test]
fn ident_validation() {
    assert!(valid_ident("software-architect"));
    assert!(valid_ident("a.b_c-d"));
    for bad in ["", "..", "a..b", "a/b", "a\\b", "a:b", "-a", ".a", "a b", &"a".repeat(65)] {
        assert!(!valid_ident(bad), "{bad:?}");
    }
}

// ---- card ----

#[test]
fn ok_card_and_limits() {
    let t = Tree::new();
    t.install(PLUGIN, "1.2.3", "user", &[("coder.md", &agent("Does things", "opus", "You are a test agent.\nSecond line."))]);
    let c = get(&t, Some(PLUGIN), "coder");
    assert_eq!(c.status, CardStatus::Ok);
    assert_eq!(c.description.as_deref(), Some("Does things"));
    assert_eq!(c.model.as_deref(), Some("opus"));
    assert_eq!(c.prompt.as_deref(), Some("You are a test agent.\nSecond line."));
    assert_eq!(c.prompt_bytes, 34);
    assert!(!c.prompt_truncated);
    assert_eq!(c.plugin.as_deref(), Some(PLUGIN));
    assert_eq!(c.version.as_deref(), Some("1.2.3"));
    let json = serde_json::to_string(&c).unwrap();
    assert!(json.contains("\"promptBytes\":34") && json.contains("\"status\":\"ok\""));
    assert!(!json.contains("mk") && !json.contains("cache"), "no paths in the card: {json}");

    // description to 1000 chars; prompt to 32 KiB on a char boundary, flagged
    let long_desc = "d".repeat(DESCRIPTION_MAX_CHARS + 50);
    let body = "é".repeat(PROMPT_MAX_BYTES); // 2 bytes each: twice the cap
    t.install(PLUGIN, "1.2.4", "user", &[("big.md", &agent(&long_desc, "opus", &body))]);
    let c = get(&t, Some(PLUGIN), "big");
    assert_eq!(c.description.unwrap().chars().count(), DESCRIPTION_MAX_CHARS);
    assert!(c.prompt_truncated);
    assert_eq!(c.prompt_bytes, (PROMPT_MAX_BYTES * 2) as u64);
    let p = c.prompt.unwrap();
    assert!(p.len() <= PROMPT_MAX_BYTES && p.len() >= PROMPT_MAX_BYTES - 1);
}

#[test]
fn model_that_is_not_an_identifier_is_dropped() {
    let t = Tree::new();
    t.install(PLUGIN, "1", "user", &[("m.md", &agent("d", "bad model!", "x"))]);
    assert_eq!(get(&t, Some(PLUGIN), "m").model, None);
}

#[test]
fn file_over_256_kib_is_unreadable() {
    let t = Tree::new();
    let body = "x".repeat(FILE_MAX_BYTES as usize + 1);
    t.install(PLUGIN, "1", "user", &[("huge.md", &agent("d", "opus", &body))]);
    assert_eq!(get(&t, Some(PLUGIN), "huge").status, CardStatus::Unreadable);
}

#[test]
fn builtin_not_installed_and_missing() {
    let t = Tree::new();
    t.install(PLUGIN, "1", "user", &[("coder.md", &agent("d", "opus", "x"))]);
    assert_eq!(get(&t, None, "Explore").status, CardStatus::Builtin);
    assert_eq!(get(&t, Some("other-plugin"), "coder").status, CardStatus::NotInstalled);
    assert_eq!(get(&t, Some(PLUGIN), "nobody").status, CardStatus::Missing);
    // no plugins folder at all
    let empty = Tree::new();
    assert_eq!(get(&empty, Some(PLUGIN), "coder").status, CardStatus::NotInstalled);
    // the fields of a non-ok card are empty
    let c = get(&t, Some(PLUGIN), "nobody");
    assert!(c.description.is_none() && c.prompt.is_none() && c.prompt_bytes == 0);
}

#[test]
fn unsafe_names_are_missing_without_touching_the_disk() {
    // `claude_dir` does not exist: a disk lookup would say NotInstalled, not Missing
    let nowhere = std::env::temp_dir().join("agent-office-n2-no-such-dir-xyz");
    for bad in ["..", "../x", "a/b", "a\\b", "a:b", "", "a..b"] {
        let c = card(&nowhere, Some(PLUGIN), bad, &mut DefCache::default());
        assert_eq!(c.status, CardStatus::Missing, "{bad:?}");
    }
}

#[test]
fn install_path_outside_plugins_is_outside() {
    let t = Tree::new();
    let elsewhere = tempfile::tempdir().unwrap();
    fs::create_dir_all(elsewhere.path().join("agents")).unwrap();
    fs::write(elsewhere.path().join("agents").join("coder.md"), agent("d", "opus", "x")).unwrap();
    t.register(PLUGIN, elsewhere.path(), "1", "user");
    assert_eq!(get(&t, Some(PLUGIN), "coder").status, CardStatus::Outside);
    // relative installPath: never resolved against the cwd
    let t2 = Tree::new();
    t2.register(PLUGIN, Path::new("plugins/cache/x"), "1", "user");
    assert_eq!(get(&t2, Some(PLUGIN), "coder").status, CardStatus::Outside);
}

#[test]
fn symlinked_install_or_file_pointing_out_is_outside() {
    let t = Tree::new();
    let elsewhere = tempfile::tempdir().unwrap();
    fs::create_dir_all(elsewhere.path().join("agents")).unwrap();
    fs::write(elsewhere.path().join("agents").join("coder.md"), agent("d", "opus", "x")).unwrap();
    // install inside plugins, but the agents folder is a link out
    let root = t.plugins().join("cache").join("mk").join(PLUGIN).join("1");
    fs::create_dir_all(&root).unwrap();
    if !link_dir(&elsewhere.path().join("agents"), &root.join("agents")) {
        eprintln!("cannot create links here, skipped");
        return;
    }
    t.register(PLUGIN, &root, "1", "user");
    assert_eq!(get(&t, Some(PLUGIN), "coder").status, CardStatus::Outside);

    // the install itself is a link
    let t = Tree::new();
    let link = t.plugins().join("cache").join("lnk");
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    if !link_dir(elsewhere.path(), &link) {
        return;
    }
    t.register(PLUGIN, &link, "1", "user");
    assert_eq!(get(&t, Some(PLUGIN), "coder").status, CardStatus::Outside);
}

#[cfg(windows)]
fn link_dir(target: &Path, link: &Path) -> bool {
    // a junction needs no privileges
    std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn link_dir(target: &Path, link: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

#[test]
fn finds_by_manifest_paths_and_by_frontmatter_name() {
    let t = Tree::new();
    // 1. plugin.json declares agents under another folder
    let root = t.plugins().join("cache").join("mk").join(PLUGIN).join("1");
    fs::create_dir_all(root.join(".claude-plugin")).unwrap();
    fs::create_dir_all(root.join("custom")).unwrap();
    fs::write(root.join(".claude-plugin").join("plugin.json"), json!({"name":PLUGIN,"agents":["./custom/", "./custom/solo.md", "../bad.md"]}).to_string()).unwrap();
    fs::write(root.join("custom").join("viamanifest.md"), agent("From manifest", "opus", "m")).unwrap();
    fs::write(root.join("custom").join("solo.md"), agent("Solo", "opus", "s")).unwrap();
    t.register(PLUGIN, &root, "1", "user");
    assert_eq!(get(&t, Some(PLUGIN), "viamanifest").description.as_deref(), Some("From manifest"));
    assert_eq!(get(&t, Some(PLUGIN), "solo").description.as_deref(), Some("Solo"));

    // 2. the file is named differently from the frontmatter `name`
    let t = Tree::new();
    t.install(
        PLUGIN,
        "1",
        "user",
        &[("zzz-file.md", "---\nname: renamed-agent\ndescription: By name\n---\nbody"), ("other.md", "---\nname: other\n---\nx")],
    );
    let c = get(&t, Some(PLUGIN), "renamed-agent");
    assert_eq!(c.status, CardStatus::Ok);
    assert_eq!(c.description.as_deref(), Some("By name"));
}

#[test]
fn manifest_name_can_differ_from_the_index_key() {
    let t = Tree::new();
    let root = t.plugins().join("cache").join("mk").join("dirname").join("1");
    fs::create_dir_all(root.join("agents")).unwrap();
    fs::create_dir_all(root.join(".claude-plugin")).unwrap();
    fs::write(root.join(".claude-plugin").join("plugin.json"), json!({"name":"real-name"}).to_string()).unwrap();
    fs::write(root.join("agents").join("a.md"), agent("Via manifest name", "opus", "x")).unwrap();
    t.register("entry-key", &root, "1", "user");
    assert_eq!(get(&t, Some("real-name"), "a").description.as_deref(), Some("Via manifest name"));
}

#[test]
fn user_scope_is_preferred() {
    let t = Tree::new();
    t.install(PLUGIN, "1.0.0", "project", &[("coder.md", &agent("Project one", "opus", "x"))]);
    t.install(PLUGIN, "2.0.0", "user", &[("coder.md", &agent("User one", "opus", "x"))]);
    let c = get(&t, Some(PLUGIN), "coder");
    assert_eq!(c.description.as_deref(), Some("User one"));
    assert_eq!(c.version.as_deref(), Some("2.0.0"));
}

#[test]
fn second_call_uses_the_cache_and_changes_are_reread() {
    let t = Tree::new();
    let root = t.install(PLUGIN, "1", "user", &[("coder.md", &agent("First", "opus", "x"))]);
    let file = root.join("agents").join("coder.md");
    let mut cache = DefCache::default();
    let a = card(t.claude(), Some(PLUGIN), "coder", &mut cache);
    assert_eq!(a.description.as_deref(), Some("First"));
    // same size, same mtime: the cache answers even if the bytes differ
    let mtime = fs::metadata(&file).unwrap().modified().unwrap();
    fs::write(&file, agent("Secnd", "opus", "x")).unwrap();
    filetime::set_file_mtime(&file, filetime::FileTime::from_system_time(mtime)).unwrap();
    assert_eq!(card(t.claude(), Some(PLUGIN), "coder", &mut cache).description.as_deref(), Some("First"), "from the cache");
    // new mtime: read again
    filetime::set_file_mtime(&file, filetime::FileTime::from_unix_time(1_900_000_000, 0)).unwrap();
    assert_eq!(card(t.claude(), Some(PLUGIN), "coder", &mut cache).description.as_deref(), Some("Secnd"));
    // new size: read again
    fs::write(&file, agent("A longer description", "opus", "x")).unwrap();
    assert_eq!(card(t.claude(), Some(PLUGIN), "coder", &mut cache).description.as_deref(), Some("A longer description"));
}

#[test]
fn read_only_untouched() {
    let t = Tree::new();
    t.install(PLUGIN, "1", "user", &[("coder.md", &agent("d", "opus", "body")), ("two.md", "---\nname: second\n---\nx")]);
    let before = snapshot(&t.plugins());
    let mut cache = DefCache::default();
    for i in 0..20 {
        let name = ["coder", "second", "nobody", "../x"][i % 4];
        card(t.claude(), Some(PLUGIN), name, &mut cache);
        card(t.claude(), Some("none"), "coder", &mut cache);
        card(t.claude(), None, "Explore", &mut cache);
    }
    assert_eq!(before, snapshot(&t.plugins()), "bytes, mtimes and listing are unchanged");
}

/// Every path under `dir` with its kind, bytes and mtime, sorted.
fn snapshot(dir: &Path) -> Vec<(String, Option<Vec<u8>>, Option<std::time::SystemTime>)> {
    fn walk(d: &Path, out: &mut Vec<(String, Option<Vec<u8>>, Option<std::time::SystemTime>)>) {
        let mut ents: Vec<_> = fs::read_dir(d).unwrap().flatten().collect();
        ents.sort_by_key(|e| e.path());
        for e in ents {
            let p = e.path();
            let m = fs::metadata(&p).unwrap();
            if m.is_dir() {
                out.push((p.display().to_string(), None, m.modified().ok()));
                walk(&p, out);
            } else {
                out.push((p.display().to_string(), Some(fs::read(&p).unwrap()), m.modified().ok()));
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, &mut out);
    out
}

#[test]
fn cached_misses_are_invalidated_when_what_they_lacked_appears() {
    let t = Tree::new();
    let mut cache = DefCache::default();
    // no index at all: not installed
    assert_eq!(card(t.claude(), Some(PLUGIN), "coder", &mut cache).status, CardStatus::NotInstalled);
    // the plugin gets registered, but the agent file is not there yet
    let root = t.install(PLUGIN, "1", "user", &[("other.md", &agent("Other", "opus", "x"))]);
    assert_eq!(card(t.claude(), Some(PLUGIN), "coder", &mut cache).status, CardStatus::Missing);
    // a second call is a cache hit: it must not see a file written behind the stamps
    let file = root.join("agents").join("coder.md");
    let agents_mtime = fs::metadata(root.join("agents")).unwrap().modified().unwrap();
    fs::write(&file, agent("Now here", "opus", "body")).unwrap();
    filetime::set_file_mtime(root.join("agents"), filetime::FileTime::from_system_time(agents_mtime)).unwrap();
    assert_eq!(card(t.claude(), Some(PLUGIN), "coder", &mut cache).status, CardStatus::Missing, "from the cache");
    // the folder changes (a file appears): the miss is read again
    filetime::set_file_mtime(root.join("agents"), filetime::FileTime::from_unix_time(1_900_000_000, 0)).unwrap();
    let c = card(t.claude(), Some(PLUGIN), "coder", &mut cache);
    assert_eq!(c.status, CardStatus::Ok);
    assert_eq!(c.description.as_deref(), Some("Now here"));
}

#[test]
fn a_miss_is_invalidated_by_a_new_file_without_touching_mtimes() {
    let t = Tree::new();
    let root = t.install(PLUGIN, "1", "user", &[("other.md", &agent("Other", "opus", "x"))]);
    let mut cache = DefCache::default();
    assert_eq!(card(t.claude(), Some(PLUGIN), "coder", &mut cache).status, CardStatus::Missing);
    fs::write(root.join("agents").join("coder.md"), agent("Appeared", "opus", "x")).unwrap();
    assert_eq!(card(t.claude(), Some(PLUGIN), "coder", &mut cache).status, CardStatus::Ok);
    // and a new index (the plugin installed later) turns a cached NotInstalled into a card
    let mut c2 = DefCache::default();
    assert_eq!(card(t.claude(), Some("later"), "x", &mut c2).status, CardStatus::NotInstalled);
    t.install("later", "1", "user", &[("x.md", &agent("Late", "opus", "x"))]);
    assert_eq!(card(t.claude(), Some("later"), "x", &mut c2).status, CardStatus::Ok);
}
