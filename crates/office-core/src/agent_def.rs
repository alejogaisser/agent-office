//! N2: the definition of an agent in an installed plugin (description, model, prompt).
//!
//! Read-only and local: it opens `<claude_dir>/plugins/installed_plugins.json`, the
//! `.claude-plugin/plugin.json` of a plugin and its agent `.md` files, and nothing
//! else. `card` takes no session data: the prompt it returns is always the agent's
//! definition in the plugin, never what Main wrote to the subagent.
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

pub const PROMPT_MAX_BYTES: usize = 32 * 1024;
pub const DESCRIPTION_MAX_CHARS: usize = 1000;
pub const FILE_MAX_BYTES: u64 = 256 * 1024;
pub const INDEX_MAX_BYTES: u64 = 1 << 20;
pub const SCAN_MAX: usize = 200;
/// Manifests inspected when no index entry is named after the plugin.
const MANIFEST_SCAN_MAX: usize = 64;

pub use crate::model::{AgentCard, CardStatus};

impl AgentCard {
    fn bare(status: CardStatus) -> AgentCard {
        AgentCard {
            status,
            description: None,
            model: None,
            prompt: None,
            prompt_bytes: 0,
            prompt_truncated: false,
            plugin: None,
            version: None,
        }
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Frontmatter {
    pub name: Option<String>,
    pub description: Option<String>,
    pub model: Option<String>,
}

/// `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` without `..`: safe as a file stem or plugin name.
pub fn valid_ident(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
        && !s.contains("..")
}

fn valid_model(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 40
        && b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-' | b'[' | b']'))
}

fn valid_version(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 40
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-' | b'+'))
}

// ---- frontmatter ----------------------------------------------------------

/// Splits an agent `.md` into its (minimal YAML) frontmatter and body. Without a
/// closed `---` block, everything is body.
pub fn parse_agent_md(text: &str) -> (Frontmatter, &str) {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = LineIter { rest: text };
    match lines.next() {
        Some((l, _)) if l.trim_end() == "---" => {}
        _ => return (Frontmatter::default(), text),
    }
    let mut block: Vec<&str> = Vec::new();
    let mut body: Option<&str> = None;
    while let Some((l, _)) = lines.next() {
        if l.trim_end() == "---" {
            body = Some(lines.rest);
            break;
        }
        block.push(l);
    }
    let Some(body) = body else {
        return (Frontmatter::default(), text);
    };
    (parse_block(&block), body)
}

struct LineIter<'a> {
    rest: &'a str,
}

impl<'a> Iterator for LineIter<'a> {
    type Item = (&'a str, ());
    fn next(&mut self) -> Option<Self::Item> {
        if self.rest.is_empty() {
            return None;
        }
        let (line, rest) = match self.rest.find('\n') {
            Some(i) => (&self.rest[..i], &self.rest[i + 1..]),
            None => (self.rest, ""),
        };
        self.rest = rest;
        Some((line.strip_suffix('\r').unwrap_or(line), ()))
    }
}

fn is_indented(l: &str) -> bool {
    l.starts_with(' ') || l.starts_with('\t')
}

fn parse_block(lines: &[&str]) -> Frontmatter {
    let mut fm = Frontmatter::default();
    let mut i = 0;
    while i < lines.len() {
        let l = lines[i];
        i += 1;
        if l.trim().is_empty() || is_indented(l) || l.starts_with('#') {
            continue;
        }
        let Some((key, val)) = l.split_once(':') else { continue };
        let key = key.trim();
        if !matches!(key, "name" | "description" | "model") {
            continue;
        }
        let val = val.trim();
        // indented lines after the key belong to its value
        let mut cont: Vec<&str> = Vec::new();
        while i < lines.len() && (lines[i].trim().is_empty() || is_indented(lines[i])) {
            cont.push(lines[i]);
            i += 1;
        }
        let value = scalar(val, &cont);
        match key {
            "name" => fm.name = value,
            "description" => fm.description = value,
            _ => fm.model = value,
        }
    }
    fm
}

fn scalar(val: &str, cont: &[&str]) -> Option<String> {
    let out = if val.starts_with('|') || val.starts_with('>') {
        let folded = val.starts_with('>');
        let parts: Vec<&str> = cont.iter().map(|l| l.trim()).collect();
        let text = if folded {
            // blank lines are paragraph breaks, other lines fold into spaces
            let mut s = String::new();
            for p in &parts {
                if p.is_empty() {
                    s.push('\n');
                } else {
                    if !s.is_empty() && !s.ends_with('\n') {
                        s.push(' ');
                    }
                    s.push_str(p);
                }
            }
            s
        } else {
            parts.join("\n")
        };
        text.trim().to_string()
    } else if let Some(rest) = val.strip_prefix('"') {
        let mut s = String::new();
        let mut it = rest.chars();
        while let Some(c) = it.next() {
            match c {
                '"' => break,
                '\\' => match it.next() {
                    Some('n') => s.push('\n'),
                    Some('t') => s.push('\t'),
                    Some('r') => {}
                    Some(o) => s.push(o),
                    None => {}
                },
                c => s.push(c),
            }
        }
        s
    } else if let Some(rest) = val.strip_prefix('\'') {
        let mut s = String::new();
        let mut it = rest.chars().peekable();
        while let Some(c) = it.next() {
            if c == '\'' {
                if it.peek() == Some(&'\'') {
                    it.next();
                    s.push('\'');
                } else {
                    break;
                }
            } else {
                s.push(c);
            }
        }
        s
    } else {
        let mut s = match val.find(" #") {
            Some(p) => val[..p].trim_end().to_string(),
            None => val.to_string(),
        };
        for l in cont {
            let t = l.trim();
            if !t.is_empty() {
                if !s.is_empty() {
                    s.push(' ');
                }
                s.push_str(t);
            }
        }
        s
    };
    (!out.is_empty()).then_some(out)
}

// ---- cache ----------------------------------------------------------------

type Stamp = (u64, Option<SystemTime>);

fn stamp(p: &Path) -> Option<Stamp> {
    let m = fs::metadata(p).ok()?;
    Some((m.len(), m.modified().ok()))
}

/// Most entries kept; past it the map starts over (a card is cheap to read again).
const CACHE_MAX: usize = 256;

#[derive(Debug, Clone)]
struct CacheEntry {
    index: Stamp,
    /// What produced the answer: the `.md` for an `ok` card; for any other status, also the
    /// plugin roots, their `agents` folders, manifests and the files that were scanned.
    /// A path that did not exist is kept as `None`, so its appearance invalidates the entry.
    watch: Vec<(PathBuf, Option<Stamp>)>,
    card: AgentCard,
}

/// Cards already read, by `(plugin, name)`, `ok` or not. An entry is reused while the size and
/// mtime of the index and of every watched path stay the same (a `metadata` each).
#[derive(Default, Debug)]
pub struct DefCache {
    map: HashMap<(String, String), CacheEntry>,
}

// ---- lookup ---------------------------------------------------------------

struct Install {
    path: PathBuf,
    version: Option<String>,
    user: bool,
}

/// The card of `plugin:name`. `plugin: None` is a built-in agent of Claude Code.
pub fn card(claude_dir: &Path, plugin: Option<&str>, name: &str, cache: &mut DefCache) -> AgentCard {
    let Some(plugin) = plugin else {
        return AgentCard::bare(CardStatus::Builtin);
    };
    if !valid_ident(name) {
        return AgentCard::bare(CardStatus::Missing);
    }
    if !valid_ident(plugin) {
        return AgentCard::bare(CardStatus::NotInstalled);
    }
    let plugins = claude_dir.join("plugins");
    let index_path = plugins.join("installed_plugins.json");
    let Some(index_stamp) = stamp(&index_path) else {
        return AgentCard::bare(CardStatus::NotInstalled);
    };
    let key = (plugin.to_string(), name.to_string());
    if let Some(e) = cache.map.get(&key) {
        if e.index == index_stamp && e.watch.iter().all(|(p, s)| stamp(p) == *s) {
            return e.card.clone();
        }
    }
    cache.map.remove(&key);
    let mut paths: Vec<PathBuf> = Vec::new();
    let card = lookup(&plugins, &index_path, index_stamp, plugin, name, &mut paths);
    // stamps taken after the read: a change in between is seen on the next call
    paths.dedup();
    let watch = paths.into_iter().map(|p| { let s = stamp(&p); (p, s) }).collect();
    if cache.map.len() >= CACHE_MAX {
        cache.map.clear();
    }
    cache.map.insert(key, CacheEntry { index: index_stamp, watch, card: card.clone() });
    card
}

fn lookup(
    plugins: &Path,
    index_path: &Path,
    index_stamp: Stamp,
    plugin: &str,
    name: &str,
    watch: &mut Vec<PathBuf>,
) -> AgentCard {
    let none = |s| AgentCard::bare(s);
    if index_stamp.0 > INDEX_MAX_BYTES {
        return none(CardStatus::Unreadable);
    }
    let Some(index) = read_limited(index_path, INDEX_MAX_BYTES).and_then(|b| serde_json::from_slice::<Value>(&b).ok())
    else {
        return none(CardStatus::Unreadable);
    };
    let Ok(plugins_canon) = fs::canonicalize(plugins) else {
        return none(CardStatus::NotInstalled);
    };
    let Some(entries) = index.get("plugins").and_then(Value::as_object) else {
        return none(CardStatus::NotInstalled);
    };

    let mut installs: Vec<Install> = Vec::new();
    for (k, v) in entries {
        if k.split('@').next() == Some(plugin) {
            installs.extend(installs_of(v));
        }
    }
    if installs.is_empty() {
        // the manifest name can differ from the index key
        let mut seen = 0;
        'all: for v in entries.values() {
            for ins in installs_of(v) {
                if seen >= MANIFEST_SCAN_MAX {
                    break 'all;
                }
                seen += 1;
                let Some(canon) = contained(&ins.path, &plugins_canon) else { continue };
                watch.push(canon.join(".claude-plugin").join("plugin.json"));
                let name_in_manifest = read_manifest(&canon)
                    .and_then(|m| m.get("name").and_then(Value::as_str).map(str::to_string));
                if name_in_manifest.as_deref() == Some(plugin) {
                    installs.push(ins);
                }
            }
        }
    }
    if installs.is_empty() {
        return none(CardStatus::NotInstalled);
    }
    // user scope first; the sort is stable
    installs.sort_by_key(|i| !i.user);

    let mut failure: Option<CardStatus> = None;
    for ins in &installs {
        watch.push(ins.path.clone());
        let Some(root) = contained(&ins.path, &plugins_canon) else {
            failure.get_or_insert(CardStatus::Outside);
            continue;
        };
        match find_agent(&root, &plugins_canon, name, watch) {
            Found::File(file) => {
                watch.push(file.clone());
                let Some(fstamp) = stamp(&file) else {
                    failure.get_or_insert(CardStatus::Unreadable);
                    continue;
                };
                if fstamp.0 > FILE_MAX_BYTES {
                    failure.get_or_insert(CardStatus::Unreadable);
                    continue;
                }
                let Some(bytes) = read_limited(&file, FILE_MAX_BYTES) else {
                    failure.get_or_insert(CardStatus::Unreadable);
                    continue;
                };
                let text = String::from_utf8_lossy(&bytes);
                return build(&text, plugin, ins.version.clone());
            }
            Found::Outside => {
                failure.get_or_insert(CardStatus::Outside);
            }
            Found::None => {
                failure.get_or_insert(CardStatus::Missing);
            }
        }
    }
    // a Missing in one install outranks an Outside in another only by order of the list
    none(failure.unwrap_or(CardStatus::Missing))
}

fn build(text: &str, plugin: &str, version: Option<String>) -> AgentCard {
    let (fm, body) = parse_agent_md(text);
    let body = body.trim_start_matches(['\r', '\n']);
    let prompt_bytes = body.len() as u64;
    let (prompt, truncated) = if body.is_empty() {
        (None, false)
    } else if body.len() > PROMPT_MAX_BYTES {
        let mut cut = PROMPT_MAX_BYTES;
        while !body.is_char_boundary(cut) {
            cut -= 1;
        }
        (Some(body[..cut].to_string()), true)
    } else {
        (Some(body.to_string()), false)
    };
    AgentCard {
        status: CardStatus::Ok,
        description: fm.description.map(|d| d.chars().take(DESCRIPTION_MAX_CHARS).collect()),
        model: fm.model.filter(|m| valid_model(m)),
        prompt,
        prompt_bytes,
        prompt_truncated: truncated,
        plugin: Some(plugin.to_string()),
        version,
    }
}

fn installs_of(v: &Value) -> Vec<Install> {
    let Some(arr) = v.as_array() else { return Vec::new() };
    arr.iter()
        .filter_map(|e| {
            let path = e.get("installPath").and_then(Value::as_str)?;
            Some(Install {
                path: PathBuf::from(path),
                version: e.get("version").and_then(Value::as_str).filter(|s| valid_version(s)).map(str::to_string),
                user: e.get("scope").and_then(Value::as_str) == Some("user"),
            })
        })
        .collect()
}

/// `p` canonicalized, only when it is absolute and strictly inside `plugins_canon`.
fn contained(p: &Path, plugins_canon: &Path) -> Option<PathBuf> {
    if !p.is_absolute() {
        return None;
    }
    let canon = fs::canonicalize(p).ok()?;
    (canon != plugins_canon && canon.starts_with(plugins_canon)).then_some(canon)
}

fn read_limited(p: &Path, max: u64) -> Option<Vec<u8>> {
    let f = fs::File::open(p).ok()?;
    let mut buf = Vec::new();
    f.take(max + 1).read_to_end(&mut buf).ok()?;
    (buf.len() as u64 <= max).then_some(buf)
}

fn read_manifest(root: &Path) -> Option<Value> {
    let b = read_limited(&root.join(".claude-plugin").join("plugin.json"), INDEX_MAX_BYTES)?;
    serde_json::from_slice(&b).ok()
}

enum Found {
    File(PathBuf),
    Outside,
    None,
}

/// Canonical path of `p` when it is a file inside the plugins folder.
fn file_in(p: &Path, plugins_canon: &Path) -> Result<Option<PathBuf>, ()> {
    match fs::canonicalize(p) {
        Ok(c) if c.is_file() => {
            if c.starts_with(plugins_canon) {
                Ok(Some(c))
            } else {
                Err(())
            }
        }
        _ => Ok(None),
    }
}

fn find_agent(root: &Path, plugins_canon: &Path, name: &str, watch: &mut Vec<PathBuf>) -> Found {
    let mut outside = false;
    watch.push(root.to_path_buf());
    watch.push(root.join("agents"));
    watch.push(root.join(".claude-plugin").join("plugin.json"));
    let mut try_path = |p: &Path| -> Option<PathBuf> {
        match file_in(p, plugins_canon) {
            Ok(r) => r,
            Err(()) => {
                outside = true;
                None
            }
        }
    };
    // 4. agents/<name>.md
    if let Some(f) = try_path(&root.join("agents").join(format!("{name}.md"))) {
        return Found::File(f);
    }
    // 5. paths declared by plugin.json
    if let Some(m) = read_manifest(root) {
        let decl: Vec<&str> = match m.get("agents") {
            Some(Value::String(s)) => vec![s.as_str()],
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        for d in decl.into_iter().take(SCAN_MAX) {
            let Some(rel) = d.strip_prefix("./") else { continue };
            let rel = Path::new(rel);
            if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
                continue;
            }
            let full = root.join(rel);
            watch.push(full.clone());
            if full.is_dir() {
                if let Ok(rd) = fs::read_dir(&full) {
                    for e in rd.flatten().take(SCAN_MAX) {
                        let p = e.path();
                        if p.extension().and_then(|x| x.to_str()) == Some("md")
                            && p.file_stem().and_then(|x| x.to_str()) == Some(name)
                        {
                            if let Some(f) = try_path(&p) {
                                return Found::File(f);
                            }
                        }
                    }
                }
            } else if full.extension().and_then(|x| x.to_str()) == Some("md")
                && full.file_stem().and_then(|x| x.to_str()) == Some(name)
            {
                if let Some(f) = try_path(&full) {
                    return Found::File(f);
                }
            }
        }
    }
    // 6. scan agents/*.md comparing the `name` of the frontmatter
    if let Ok(rd) = fs::read_dir(root.join("agents")) {
        let mut files: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("md"))
            .collect();
        files.sort();
        for p in files.into_iter().take(SCAN_MAX) {
            watch.push(p.clone());
            let Some(f) = try_path(&p) else { continue };
            let Some(bytes) = fs::metadata(&f).ok().filter(|m| m.len() <= FILE_MAX_BYTES).and_then(|_| read_limited(&f, FILE_MAX_BYTES))
            else {
                continue;
            };
            let text = String::from_utf8_lossy(&bytes);
            if parse_agent_md(&text).0.name.as_deref() == Some(name) {
                return Found::File(f);
            }
        }
    }
    if outside {
        Found::Outside
    } else {
        Found::None
    }
}
