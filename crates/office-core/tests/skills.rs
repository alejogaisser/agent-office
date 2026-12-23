//! N2: the skills an agent called (names only) and the plugin of a role. Synthetic
//! transcripts in temp dirs; the sentinels must never reach any JSON of the core.
use office_core::line::{parse_line, skill_name, LineEvent};
use office_core::roles::{plugin_of, role_for};
use office_core::{Config, Office, ProcessProbe, SessionView};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

const ARGS_SENTINEL: &str = "N2-ARGS-SENTINEL";
const MAIN_PROMPT_SENTINEL: &str = "N2-MAIN-PROMPT-SENTINEL";
const CWD: &str = "C:\\sim\\proy";
const ARCH: &str = "gaisser-agents:software-architect";

struct NoProbe;
impl ProcessProbe for NoProbe {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

fn prompt(ts: i64) -> String {
    json!({"type":"user","timestamp":iso(ts),"cwd":CWD,"message":{"role":"user","content":"hola"}}).to_string()
}

fn tool_use(ts: i64, id: &str, name: &str, input: Value) -> String {
    json!({"type":"assistant","timestamp":iso(ts),"cwd":CWD,"message":{"id":format!("m_{id}"),"stop_reason":"tool_use",
        "content":[{"type":"tool_use","id":id,"name":name,"input":input}]}})
    .to_string()
}

fn append(p: &Path, lines: &[String]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

struct Env {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    main: PathBuf,
}

impl Env {
    fn new() -> Env {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let main = root.join("projects/C--q/s1.jsonl");
        Env { _tmp: tmp, root, main }
    }

    fn sub(&self, id: &str, agent_type: &str, tool_use_id: &str, lines: &[String]) -> PathBuf {
        let p = self.root.join(format!("projects/C--q/s1/subagents/agent-{id}.jsonl"));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let meta = json!({"agentType":agent_type,"toolUseId":tool_use_id,"spawnDepth":1});
        std::fs::write(p.with_file_name(format!("agent-{id}.meta.json")), meta.to_string()).unwrap();
        append(&p, lines);
        p
    }

    fn scan(&self, now: i64) -> Office {
        let cfg = Config { claude_dir: self.root.clone(), ..Config::default() };
        let mut o = Office::new(cfg, Box::new(NoProbe));
        o.initial_scan(now);
        o
    }
}

fn session(o: &Office) -> SessionView {
    o.snapshot().sessions.into_iter().find(|s| s.id == "s1").expect("session s1")
}

fn skills_of(s: &SessionView, id: &str) -> Vec<String> {
    s.agents.iter().find(|a| a.id == id).unwrap_or_else(|| panic!("agent {id}")).skills.clone()
}

fn skill_call(ts: i64, id: &str, input: Value) -> String {
    tool_use(ts, id, "Skill", input)
}

/// Main spawns one architect (`tA`) and, for each lines set, the sub transcript is written by the caller.
fn spawn_line(t: i64, id: &str, extra: Value) -> String {
    let mut input = json!({"subagent_type":ARCH,"description":"d"});
    input.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    tool_use(t, id, "Agent", input)
}

#[test]
fn skill_name_validation() {
    assert_eq!(skill_name("pdf").as_deref(), Some("pdf"));
    assert_eq!(skill_name("  gaisser-agents:software-team ").as_deref(), Some("gaisser-agents:software-team"));
    assert_eq!(skill_name("a.b_c-d:e").as_deref(), Some("a.b_c-d:e"));
    for bad in ["", "   ", "tiene espacios", "../x", "-x", ":x", "a/b", "a\\b", &"a".repeat(81)] {
        assert_eq!(skill_name(bad), None, "{bad:?}");
    }
    assert!(skill_name(&"a".repeat(80)).is_some());
}

#[test]
fn parse_skill_event_reads_only_the_name() {
    let line = tool_use(1_800_000_000_000, "s", "Skill", json!({"skill":"gaisser-agents:software-team","args":ARGS_SENTINEL}));
    let evs = parse_line(line.as_bytes()).unwrap();
    assert!(evs.iter().any(|e| matches!(e, LineEvent::SkillUsed { name, .. } if name == "gaisser-agents:software-team")));
    assert!(!format!("{evs:?}").contains(ARGS_SENTINEL), "the arguments are never read");
    // old format
    let evs = parse_line(tool_use(1, "s", "Skill", json!({"command":"pdf"})).as_bytes()).unwrap();
    assert!(evs.iter().any(|e| matches!(e, LineEvent::SkillUsed { name, .. } if name == "pdf")));
    // another tool with a `skill` key is not a skill call
    let evs = parse_line(tool_use(1, "s", "Read", json!({"skill":"pdf"})).as_bytes()).unwrap();
    assert!(!evs.iter().any(|e| matches!(e, LineEvent::SkillUsed { .. })));
}

#[test]
fn main_skills_collected_validated_and_deduplicated() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 60_000;
    append(
        &env.main,
        &[
            prompt(t0),
            skill_call(t0 + 1_000, "k1", json!({"skill":"gaisser-agents:software-team","args":ARGS_SENTINEL})),
            skill_call(t0 + 2_000, "k2", json!({"command":"pdf"})),
            skill_call(t0 + 3_000, "k3", json!({"skill":"tiene espacios"})),
            skill_call(t0 + 4_000, "k4", json!({"skill":""})),
            skill_call(t0 + 5_000, "k5", json!({"skill":"a".repeat(81)})),
            skill_call(t0 + 6_000, "k6", json!({"skill":"../x"})),
            skill_call(t0 + 7_000, "k7", json!({"skill":"pdf"})),
            skill_call(t0 + 8_000, "k8", json!({"skill":"gaisser-agents:software-team"})),
        ],
    );
    let o = env.scan(real);
    let s = session(&o);
    assert_eq!(skills_of(&s, "main"), vec!["gaisser-agents:software-team".to_string(), "pdf".to_string()]);
    let json = serde_json::to_string(&o.snapshot()).unwrap();
    assert!(!json.contains(ARGS_SENTINEL), "args never reach the snapshot");
    assert!(!json.contains("tiene espacios"), "invalid names are dropped");
}

#[test]
fn skill_cap_is_24() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 120_000;
    let mut lines = vec![prompt(t0)];
    for i in 0..25 {
        lines.push(skill_call(t0 + 1_000 + i, &format!("k{i}"), json!({"skill":format!("skill-{i:02}")})));
    }
    append(&env.main, &lines);
    let s = session(&env.scan(real));
    let skills = skills_of(&s, "main");
    assert_eq!(skills.len(), 24);
    assert!(skills.contains(&"skill-23".to_string()));
    assert!(!skills.contains(&"skill-24".to_string()), "the 25th does not fit");
}

#[test]
fn nothing_is_added_after_done() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 120_000;
    append(&env.main, &[prompt(t0), spawn_line(t0 + 1_000, "tA", json!({}))]);
    env.sub(
        "a1",
        ARCH,
        "tA",
        &[
            prompt(t0 + 1_500),
            skill_call(t0 + 2_000, "x1", json!({"skill":"before"})),
            tool_use(t0 + 3_000, "h", "SubagentHandback", json!({"message":"done"})),
            skill_call(t0 + 4_000, "x2", json!({"skill":"after"})),
        ],
    );
    let s = session(&env.scan(real));
    assert_eq!(skills_of(&s, "a1"), vec!["before".to_string()]);
}

#[test]
fn role_total_is_the_sorted_union_of_the_instances() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 120_000;
    append(&env.main, &[prompt(t0), spawn_line(t0 + 1_000, "tA", json!({})), spawn_line(t0 + 1_100, "tB", json!({}))]);
    env.sub("a1", ARCH, "tA", &[prompt(t0 + 1_500), skill_call(t0 + 2_000, "x1", json!({"skill":"zeta"})), skill_call(t0 + 2_100, "x2", json!({"skill":"alfa"}))]);
    env.sub("a2", ARCH, "tB", &[prompt(t0 + 1_600), skill_call(t0 + 2_000, "y1", json!({"skill":"mid"})), skill_call(t0 + 2_100, "y2", json!({"skill":"alfa"}))]);
    let s = session(&env.scan(real));
    let rt = s.role_totals.iter().find(|r| r.key == "software-architect").expect("role total");
    assert_eq!(rt.skills, vec!["alfa".to_string(), "mid".to_string(), "zeta".to_string()]);
    assert_eq!(rt.calls, 2);
}

#[test]
fn main_prompt_to_the_subagent_never_reaches_the_core() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 60_000;
    append(
        &env.main,
        &[prompt(t0), spawn_line(t0 + 1_000, "tA", json!({"prompt":MAIN_PROMPT_SENTINEL}))],
    );
    env.sub("a1", ARCH, "tA", &[prompt(t0 + 1_500), skill_call(t0 + 2_000, "x1", json!({"skill":"pdf","args":ARGS_SENTINEL}))]);
    let o = env.scan(real);
    let snap = serde_json::to_string(&o.snapshot()).unwrap();
    assert!(!snap.contains(MAIN_PROMPT_SENTINEL));
    assert!(!snap.contains(ARGS_SENTINEL));
    let s = session(&o);
    let sess = serde_json::to_string(&s).unwrap();
    assert!(!sess.contains(MAIN_PROMPT_SENTINEL) && !sess.contains(ARGS_SENTINEL));
    let evs = parse_line(spawn_line(1, "tA", json!({"prompt":MAIN_PROMPT_SENTINEL})).as_bytes()).unwrap();
    assert!(!format!("{evs:?}").contains(MAIN_PROMPT_SENTINEL));
}

#[test]
fn session_without_skill_serializes_without_the_key() {
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 60_000;
    append(&env.main, &[prompt(t0), spawn_line(t0 + 1_000, "tA", json!({}))]);
    env.sub("a1", "Explore", "tA", &[prompt(t0 + 1_500), tool_use(t0 + 2_000, "r", "Read", json!({"file_path":"a"}))]);
    let json = serde_json::to_string(&session(&env.scan(real))).unwrap();
    assert!(!json.contains("\"skills\":"), "no skills: same JSON as before");
    assert!(!json.contains("\"plugin\""), "no plugin on Main or built-in roles");
}

#[test]
fn plugin_of_and_role_plugin() {
    assert_eq!(plugin_of(ARCH).as_deref(), Some("gaisser-agents"));
    assert_eq!(plugin_of("Explore"), None);
    assert_eq!(plugin_of(""), None);
    assert_eq!(plugin_of(":x"), None);
    assert_eq!(plugin_of("a b:x"), None);
    assert_eq!(plugin_of("a:b:c"), None, "the prefix must be a plain identifier");
    assert_eq!(plugin_of(&format!("{}:x", "a".repeat(65))), None);
    assert!(plugin_of(&format!("{}:x", "a".repeat(64))).is_some());
    assert_eq!(role_for(Some(ARCH), false).plugin.as_deref(), Some("gaisser-agents"));
    assert_eq!(role_for(Some("software-architect"), false).plugin, None);
    assert_eq!(role_for(Some("Explore"), false).plugin, None);
    assert_eq!(role_for(None, true).plugin, None);
    assert_eq!(role_for(Some("p:product-ux"), false).plugin.as_deref(), Some("p"));
    assert_eq!(role_for(Some("p:custom-thing"), false).plugin.as_deref(), Some("p"));
    // docs/decisions/0040: another plugin's agent keeps its plugin in the key.
    assert_eq!(role_for(Some("p:custom-thing"), false).key, "p:custom-thing");
}

/// The shape Claude Code writes when a skill, an own command or a built-in prompt is typed with `/`.
fn slash(ts: i64, name: &str, args: &str) -> String {
    let content = format!(
        "<command-message>{name}</command-message>\n<command-name>/{name}</command-name>\n<command-args>{args}</command-args>"
    );
    user_text(ts, &content)
}

fn user_text(ts: i64, content: &str) -> String {
    json!({"type":"user","timestamp":iso(ts),"cwd":CWD,"message":{"role":"user","content":content}}).to_string()
}

fn skill_events(line: &str) -> (Vec<String>, bool) {
    let evs = parse_line(line.as_bytes()).unwrap();
    let names = evs
        .iter()
        .filter_map(|e| match e {
            LineEvent::SkillUsed { name, .. } => Some(name.clone()),
            _ => None,
        })
        .collect();
    (names, evs.iter().any(|e| matches!(e, LineEvent::UserPrompt { .. })))
}

#[test]
fn typed_slash_commands_count_as_skills() {
    // `init` and `security-review` are built-ins that are a prompt: same shape as a skill, they count on purpose
    for name in ["gaisser-agents:content-team", "carrusel", "init", "security-review"] {
        let line = slash(1_800_000_000_000, name, ARGS_SENTINEL);
        assert_eq!(skill_events(&line), (vec![name.to_string()], true), "{name}");
        assert!(!format!("{:?}", parse_line(line.as_bytes()).unwrap()).contains(ARGS_SENTINEL));
    }
    // without arguments
    let bare = user_text(1, "<command-message>pdf</command-message>\n<command-name>/pdf</command-name>");
    assert_eq!(skill_events(&bare), (vec!["pdf".to_string()], true));
}

#[test]
fn other_user_texts_are_prompts_but_not_skills() {
    for content in [
        // local built-ins start at the name
        "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>",
        "<command-name>/reload-plugins</command-name>",
        // the tags quoted in the middle of a message, or after leading text
        "mira esto: <command-message>pdf</command-message>\n<command-name>/pdf</command-name>",
        "\n<command-message>pdf</command-message>\n<command-name>/pdf</command-name>",
        "<command-message>pdf</command-message> y despues <command-name>/pdf</command-name>",
        // unfinished, without the slash, or with a name that is not one
        "<command-message>pdf</command-message>\n<command-name>/pdf",
        "<command-message>pdf",
        "<command-message>pdf</command-message>\n<command-name>pdf</command-name>",
        "<command-message>x</command-message>\n<command-name>/con espacios</command-name>",
        "<command-message>x</command-message>\n<command-name>/../x</command-name>",
        "<command-message>x</command-message>\n<command-name>/</command-name>",
    ] {
        assert_eq!(skill_events(&user_text(1, content)), (vec![], true), "{content:?}");
    }
}

#[test]
fn reading_a_skill_file_counts_as_using_it() {
    let read = |path: &str| skill_events(&tool_use(1, "r", "Read", json!({"file_path":path}))).0;
    for path in [
        "C:\\sim\\plugins\\gaisser-agents\\skills\\software-devops\\SKILL.md",
        "/sim/plugins/gaisser-agents/skills/software-devops/SKILL.md",
        "C:\\sim/skills\\software-devops/SKILL.md",
        "skills/software-devops/SKILL.md",
    ] {
        assert_eq!(read(path), ["software-devops"], "{path}");
    }
    for path in [
        "/sim/skills/SKILL.md",
        "/sim/otra/x/SKILL.md",
        "/sim/skills/x/references/y.md",
        "/sim/skills/x/SKILL.md.bak",
        "/sim/skills/con espacios/SKILL.md",
        "/sim/skills/../SKILL.md",
        "/sim/mis-skills/x/SKILL.md",
        "SKILL.md",
    ] {
        assert!(read(path).is_empty(), "{path}");
    }
    // only a read: writing or searching a skill file is not using it
    for tool in ["Write", "Edit", "Grep", "Glob"] {
        let line = tool_use(1, "w", tool, json!({"file_path":"/sim/skills/pdf/SKILL.md","pattern":"skills/pdf/SKILL.md"}));
        assert!(skill_events(&line).0.is_empty(), "{tool}");
    }
}

#[test]
fn slash_and_read_skills_reach_only_their_agent_and_no_text_leaks() {
    const TEXT_SENTINEL: &str = "N2-TYPED-TEXT-SENTINEL";
    let env = Env::new();
    let real = now_ms();
    let t0 = real - 120_000;
    let read = |ts, id: &str, skill: &str| tool_use(ts, id, "Read", json!({"file_path":format!("C:\\sim\\skills\\{skill}\\SKILL.md")}));
    append(
        &env.main,
        &[
            slash(t0, "gaisser-agents:content-team", &format!("{ARGS_SENTINEL} {}", "x".repeat(100_000))),
            user_text(t0 + 100, &format!("{TEXT_SENTINEL} <command-message>no</command-message>\n<command-name>/no</command-name>")),
            slash(t0 + 200, "carrusel", ARGS_SENTINEL),
            read(t0 + 500, "r0", "software-diagrammer"),
            spawn_line(t0 + 1_000, "tA", json!({})),
        ],
    );
    env.sub("a1", ARCH, "tA", &[user_text(t0 + 1_500, TEXT_SENTINEL), read(t0 + 2_000, "r1", "software-db-engineer")]);
    let evs = parse_line(user_text(1, TEXT_SENTINEL).as_bytes()).unwrap();
    assert!(!format!("{evs:?}").contains(TEXT_SENTINEL), "the text never reaches the events");
    let o = env.scan(real);
    let s = session(&o);
    assert_eq!(skills_of(&s, "main"), ["gaisser-agents:content-team", "carrusel", "software-diagrammer"]);
    assert_eq!(skills_of(&s, "a1"), ["software-db-engineer"]);
    let json = serde_json::to_string(&o.snapshot()).unwrap();
    assert!(!json.contains(ARGS_SENTINEL), "the arguments of a command never reach the snapshot");
    assert!(!json.contains(TEXT_SENTINEL), "the text of the person never reaches the snapshot");
}
