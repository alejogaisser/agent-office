//! Agent type -> role label and color.
use crate::agent_def::valid_ident;
use crate::layout::floor_plan;
use crate::model::{Catalog, RoleInfo, RoomSpec, TeamSpec};
use std::sync::OnceLock;

const TABLE: &[(&[&str], &str, &str, Option<&str>)] = &[
    (&["software-architect", "architect"], "Architect", "#4F7CAC", Some("software")),
    (&["software-engineer", "coder", "engineer"], "Engineer", "#5FA35F", Some("software")),
    (&["software-test-engineer", "tester"], "Test engineer", "#D9A441", Some("software")),
    (&["software-debugger"], "Debugger", "#C8553D", Some("software")),
    (&["software-code-reviewer"], "Code reviewer", "#8E6BBF", Some("software")),
    (&["software-security-reviewer"], "Security reviewer", "#B23A48", Some("software")),
    (&["software-performance-reviewer"], "Performance", "#E07A2E", Some("software")),
    (&["software-db-engineer"], "DB engineer", "#3A8F8F", Some("software")),
    (&["software-devops"], "DevOps", "#6C7A89", Some("software")),
    (&["software-diagrammer"], "Diagrammer", "#C76FA8", Some("software")),
    (&["software-docs-writer"], "Docs", "#9AA36B", Some("software")),
    (&["Explore"], "Explorer", "#7FB3D5", Some("general")),
    (&["Plan"], "Planner", "#6A8EAE", Some("general")),
    (&["general-purpose"], "General", "#A0A0A0", Some("general")),
];

/// Roles with their own room, per family (the suffix after the prefix).
const KNOWN_FAMILY_ROLES: &[(&str, &[&str])] = &[
    ("product", &["discovery", "reviewer", "ux"]),
    ("content", &["designer", "qa", "scout"]),
    ("game", &["qa"]),
];

/// Agents that gaisser-agents 5.0.0 turned into skills or folded into another agent. Old sessions keep their label,
/// color and team, but they have no room of their own: they fall in `<team>-other`.
const RETIRED: &[&str] = &[
    "software-performance-reviewer",
    "software-db-engineer",
    "software-devops",
    "software-diagrammer",
    "software-docs-writer",
    "product-spec",
    "content-brand",
    "content-writer",
    "game-designer",
    "game-network-engineer",
    "game-programmer",
    "game-technical-artist",
];

/// Whether an agent name (without the plugin prefix) is one that gaisser-agents retired.
pub fn is_retired(name: &str) -> bool {
    RETIRED.contains(&name)
}

/// Teams in floor order (floor = index + 1): key, label.
const TEAMS: &[(&str, &str)] = &[
    ("general", "General"),
    ("software", "Software"),
    ("product", "Product"),
    ("content", "Content"),
    ("game", "Game"),
];

const OTHER_COLOR: &str = "#8A8F98";

const FAMILIES: &[(&str, &str, &str)] = &[
    ("product-", "product", "#2A9D8F"),
    ("content-", "content", "#E76F9A"),
    ("game-", "game", "#7B5EA7"),
];

const PALETTE: [&str; 8] = [
    "#E5989B", "#B5838D", "#6D9DC5", "#80B918", "#F4A259", "#8E7DBE", "#5BC0BE", "#C9ADA7",
];

fn fnv1a(s: &str) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for b in s.bytes() {
        h ^= b as u32;
        h = h.wrapping_mul(0x01000193);
    }
    h
}

pub fn title_case(s: &str) -> String {
    s.split(|c| c == '-' || c == '_' || c == ' ')
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut cs = w.chars();
            match cs.next() {
                Some(f) => f.to_uppercase().collect::<String>() + cs.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The plugins whose agents are ours: gaisser-agents and its old name. An agent of any other one keeps its own
/// identity (docs/decisions/0040), however it is called.
const OWN_PLUGINS: [&str; 2] = ["gaisser-agents", "dev-team"];

/// Longest agent name that is shown; a plugin and a name, `<plugin>:<name>`, take twice that.
const MAX_NAME: usize = 64;

/// Whether an agent type carries the prefix of a plugin that is not ours.
pub fn is_foreign(agent_type: &str) -> bool {
    agent_type.trim().split_once(':').is_some_and(|(plugin, _)| !OWN_PLUGINS.contains(&plugin))
}

/// Characters that draw nothing or reorder what is around them: format and bidi controls, fillers, variation
/// selectors and blanks that are not spaces.
const INVISIBLE: &[(char, char)] = &[
    ('\u{ad}', '\u{ad}'),
    ('\u{34f}', '\u{34f}'),
    ('\u{600}', '\u{605}'),
    ('\u{61c}', '\u{61c}'),
    ('\u{6dd}', '\u{6dd}'),
    ('\u{70f}', '\u{70f}'),
    ('\u{890}', '\u{891}'),
    ('\u{8e2}', '\u{8e2}'),
    ('\u{115f}', '\u{1160}'),
    ('\u{17b4}', '\u{17b5}'),
    ('\u{180b}', '\u{180f}'),
    ('\u{200b}', '\u{200f}'),
    ('\u{202a}', '\u{202e}'),
    ('\u{2060}', '\u{206f}'),
    ('\u{2800}', '\u{2800}'),
    ('\u{3164}', '\u{3164}'),
    ('\u{fe00}', '\u{fe0f}'),
    ('\u{feff}', '\u{feff}'),
    ('\u{ffa0}', '\u{ffa0}'),
    ('\u{fff0}', '\u{fffb}'),
    ('\u{110bd}', '\u{110bd}'),
    ('\u{110cd}', '\u{110cd}'),
    ('\u{13430}', '\u{1343f}'),
    ('\u{1bca0}', '\u{1bca3}'),
    ('\u{1d173}', '\u{1d17a}'),
    ('\u{e0000}', '\u{e0fff}'),
];

/// An agent name that can be shown: short, drawn as it is written, without path separators and with some letter or
/// digit. Look-alike letters of other scripts pass.
fn shown_name(name: &str) -> bool {
    let hidden = |c: char| INVISIBLE.iter().any(|&(from, to)| (from..=to).contains(&c));
    name.chars().count() <= MAX_NAME
        && name.chars().any(char::is_alphanumeric)
        && !name.chars().any(|c| c.is_control() || (c.is_whitespace() && c != ' ') || matches!(c, '/' | '\\') || hidden(c))
}

/// Whether the screen already uses `label` for an agent of ours, for Main or for a tool.
fn reads_like_ours(label: &str) -> bool {
    let same = |other: &str| other.eq_ignore_ascii_case(label);
    let of_family = KNOWN_FAMILY_ROLES.iter().flat_map(|(_, roles)| roles.iter().copied());
    let retired = RETIRED.iter().filter_map(|name| FAMILIES.iter().find_map(|(prefix, ..)| name.strip_prefix(prefix)));
    ["Main", "Claude", "Codex"].iter().any(|other| same(other))
        || TABLE.iter().any(|(_, ours, ..)| same(ours))
        || of_family.chain(retired).any(|name| same(&title_case(name)))
}

/// A role of a name our catalog does not have. Without a plugin prefix nothing says it is ours, so a label that
/// reads like ours says it is not; and no subagent takes the key of Main («/» is in no name, so the new one is free).
pub(crate) fn unlisted(mut role: RoleInfo, prefixed: bool) -> RoleInfo {
    let main = role.key == "main";
    if main {
        role.key = "main/externo".into();
    }
    // Names of agents that Codex and Claude Code bring themselves: not external, and nothing here proves who defined them.
    match role.key.as_str() {
        "explorer" => {}
        "claude" => role.label = "Claude (agente)".into(),
        _ if main || (!prefixed && reads_like_ours(&role.label)) => {
            role.label = format!("{} (rol externo)", role.label);
        }
        _ => {}
    }
    role
}

/// A subagent with no name to show.
fn unnamed() -> RoleInfo {
    RoleInfo {
        key: "subagent".into(),
        label: "Subagent".into(),
        color: PALETTE[0].into(),
        team: Some("general".into()),
        room: "general-other".into(),
        plugin: None,
    }
}

/// A role no catalog of ours has: its own name and color, in the general team.
pub(crate) fn outside_role(key: &str, label: String, plugin: Option<String>) -> RoleInfo {
    RoleInfo {
        key: key.to_string(),
        label,
        color: PALETTE[(fnv1a(key) % 8) as usize].into(),
        team: Some("general".into()),
        room: "general-other".into(),
        plugin,
    }
}

/// The role of another plugin's agent: `<plugin>:<name>` is its key and the plugin is part of what is read, so it
/// never passes for one of ours. A nested name (`<plugin>:<folder>:<name>`) keeps every part.
fn foreign_role(raw: &str) -> RoleInfo {
    let mut parts = raw.split(':');
    let plugin = parts.next().unwrap_or_default();
    if raw.chars().count() > 2 * MAX_NAME + 1 || !valid_ident(plugin) || !parts.all(shown_name) {
        return unnamed();
    }
    let name = raw.rsplit(':').next().unwrap_or_default();
    outside_role(raw, format!("{} ({plugin})", title_case(name)), Some(plugin.to_string()))
}

/// Plugin part of a raw agent type (`gaisser-agents` in `gaisser-agents:software-architect`).
/// `None` without a prefix or when the prefix is not a plain identifier.
pub fn plugin_of(agent_type: &str) -> Option<String> {
    let (prefix, _) = agent_type.trim().rsplit_once(':')?;
    let b = prefix.as_bytes();
    let ok = !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'));
    ok.then(|| prefix.to_string())
}

pub fn role_for(agent_type: Option<&str>, is_main: bool) -> RoleInfo {
    if is_main {
        return RoleInfo {
            key: "main".into(),
            label: "Main".into(),
            color: "#F2C14E".into(),
            team: None,
            room: "boss".into(),
            plugin: None,
        };
    }
    let raw = agent_type.unwrap_or("").trim();
    if is_foreign(raw) {
        return foreign_role(raw);
    }
    let key = raw.rsplit(':').next().unwrap_or("");
    if !shown_name(key) {
        return unnamed();
    }
    let plugin = plugin_of(raw);
    let prefixed = raw.contains(':');
    for (keys, label, color, team) in TABLE {
        if keys.contains(&key) {
            return RoleInfo {
                key: key.to_string(),
                label: (*label).into(),
                color: (*color).into(),
                team: team.map(str::to_string),
                room: match team {
                    Some(team) if is_retired(keys[0]) => format!("{team}-other"),
                    _ => keys[0].to_lowercase(),
                },
                plugin,
            };
        }
    }
    for (prefix, team, color) in FAMILIES {
        if let Some(suffix) = key.strip_prefix(prefix) {
            let known = KNOWN_FAMILY_ROLES
                .iter()
                .any(|(t, roles)| t == team && roles.contains(&suffix));
            let role = RoleInfo {
                room: if known { key.to_string() } else { format!("{team}-other") },
                key: key.to_string(),
                label: if suffix.is_empty() { title_case(team) } else { title_case(suffix) },
                color: (*color).into(),
                team: Some((*team).into()),
                plugin,
            };
            return if known || is_retired(key) { role } else { unlisted(role, prefixed) };
        }
    }
    let (team, room) = if key.starts_with("software-") {
        ("software", "software-other")
    } else {
        ("general", "general-other")
    };
    let role = RoleInfo {
        key: key.to_string(),
        label: title_case(key),
        color: PALETTE[(fnv1a(key) % 8) as usize].into(),
        team: Some(team.into()),
        room: room.into(),
        plugin,
    };
    unlisted(role, prefixed)
}

fn room_label(key: &str, team: &str) -> String {
    let suffix = key.strip_prefix(&format!("{team}-")).unwrap_or(key);
    match suffix {
        "qa" => "QA".into(),
        "ux" => "UX".into(),
        s => title_case(s),
    }
}

fn team_rooms(team: &str) -> Vec<RoomSpec> {
    let mut rooms: Vec<RoomSpec> = Vec::new();
    for (keys, label, color, t) in TABLE {
        if *t == Some(team) && !is_retired(keys[0]) {
            rooms.push(RoomSpec {
                key: keys[0].to_lowercase(),
                label: (*label).into(),
                color: (*color).into(),
            });
        }
    }
    let family_color = FAMILIES.iter().find(|(_, t, _)| *t == team).map(|f| f.2).unwrap_or(OTHER_COLOR);
    if let Some((_, roles)) = KNOWN_FAMILY_ROLES.iter().find(|(t, _)| *t == team) {
        for s in roles.iter() {
            let key = format!("{team}-{s}");
            rooms.push(RoomSpec { label: room_label(&key, team), key, color: family_color.into() });
        }
    }
    rooms.push(RoomSpec { key: format!("{team}-other"), label: "Other".into(), color: family_color.into() });
    rooms
}

/// The fixed building: five team floors with their rooms and floor plans.
pub fn catalog() -> Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG
        .get_or_init(|| Catalog {
            teams: TEAMS
                .iter()
                .enumerate()
                .map(|(i, (key, label))| {
                    let rooms = team_rooms(key);
                    TeamSpec {
                        key: (*key).into(),
                        label: (*label).into(),
                        floor: (i + 1) as u8,
                        plan: floor_plan(key, &rooms),
                        rooms,
                    }
                })
                .collect(),
        })
        .clone()
}

/// Floor index (0-based) of a team key; unknown teams sort last.
pub fn team_order(team: &str) -> usize {
    TEAMS.iter().position(|(k, _)| *k == team).unwrap_or(TEAMS.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_plugin_never_takes_the_identity_of_ours() {
        for name in ["tester", "architect", "coder", "software-engineer", "software-devops", "Explore", "product-ux"] {
            let ours = role_for(Some(name), false);
            let raw = format!("otro-plugin:{name}");
            let theirs = role_for(Some(&raw), false);
            assert_eq!(theirs.key, raw);
            assert_ne!(theirs.label, ours.label, "{raw}");
            assert_ne!(theirs.color, ours.color, "{raw}");
            assert_eq!(theirs.team.as_deref(), Some("general"), "{raw}");
            assert_eq!(theirs.room, "general-other", "{raw}");
            assert_eq!(theirs.plugin.as_deref(), Some("otro-plugin"), "{raw}");
        }
        assert_eq!(role_for(Some("otro-plugin:tester"), false).label, "Tester (otro-plugin)");
        // two plugins with the same agent are two agents, and so are two folders of one plugin
        assert_ne!(role_for(Some("a:tester"), false).key, role_for(Some("b:tester"), false).key);
        let nested = role_for(Some("otro:revision:tester"), false);
        assert_eq!((nested.key.as_str(), nested.plugin.as_deref()), ("otro:revision:tester", Some("otro")));
    }

    #[test]
    fn ours_and_names_without_a_plugin_stay_as_they_were() {
        for raw in ["tester", "gaisser-agents:tester", "dev-team:tester", "gaisser-agents:software-test-engineer"] {
            let r = role_for(Some(raw), false);
            assert_eq!((r.label.as_str(), r.color.as_str(), r.team.as_deref()), ("Test engineer", "#D9A441", Some("software")), "{raw}");
        }
        assert_eq!(role_for(Some("dev-team:tester"), false).plugin.as_deref(), Some("dev-team"));
        for (raw, label) in [("Explore", "Explorer"), ("general-purpose", "General"), ("web-fetch", "Web Fetch"), ("Data Wrangler", "Data Wrangler")] {
            assert_eq!(role_for(Some(raw), false).label, label);
        }
        assert_eq!(role_for(Some("software-foo"), false).team.as_deref(), Some("software"));
    }

    #[test]
    fn any_readable_name_of_another_plugin_keeps_its_island() {
        // the last one has a Cyrillic «е»: look-alike letters are accepted
        for name in ["Code Reviewer", "QA (mobile)", "c++-reviewer", "revisión", "t\u{435}ster"] {
            let raw = format!("otro-plugin:{name}");
            let theirs = role_for(Some(&raw), false);
            assert_eq!((theirs.key.as_str(), theirs.plugin.as_deref()), (raw.as_str(), Some("otro-plugin")), "{raw}");
            assert!(theirs.label.ends_with(" (otro-plugin)"), "{}", theirs.label);
            assert_eq!(role_for(Some(name), false).key, name);
        }
        assert_eq!(role_for(Some("otro:c++-reviewer"), false).label, "C++ Reviewer (otro)");
    }

    #[test]
    fn a_name_without_a_plugin_that_reads_like_ours_says_it_is_not() {
        let cases = [
            ("Test-Engineer", "Test Engineer (rol externo)"),
            ("Tester", "Tester"),
            ("ENGINEER", "ENGINEER (rol externo)"),
            ("code-reviewer", "Code Reviewer (rol externo)"),
            ("explorer", "Explorer"),
            ("ux", "Ux (rol externo)"),
            ("writer", "Writer (rol externo)"),
            ("content-engineer", "Engineer (rol externo)"),
            ("claude", "Claude (agente)"),
            ("Codex", "Codex (rol externo)"),
        ];
        for (raw, label) in cases {
            let role = role_for(Some(raw), false);
            assert_eq!((role.key.as_str(), role.label.as_str()), (raw, label), "{raw}");
        }
        for raw in ["main", "gaisser-agents:main", "Main"] {
            let role = role_for(Some(raw), false);
            assert_ne!(role.key, "main", "{raw}");
            assert_eq!(role.label, "Main (rol externo)", "{raw}");
        }
        // ours, by name or by the prefix of our plugin, needs no clarification
        for raw in ["tester", "Explore", "product-ux", "content-writer", "gaisser-agents:product-writer"] {
            assert!(!role_for(Some(raw), false).label.contains("externo"), "{raw}");
        }
    }

    #[test]
    fn a_name_that_is_not_plainly_a_name_is_not_shown() {
        let long = "a".repeat(MAX_NAME + 1);
        let bad = [
            long.clone(),
            "a\nb".into(),
            "a\tb".into(),
            "a\u{a0}b".into(),
            "a\u{202e}b".into(),
            "a\u{2066}b".into(),
            "a\u{200b}b".into(),
            "a\u{3164}".into(),
            "a\u{115f}".into(),
            "a\u{1160}".into(),
            "a\u{ffa0}".into(),
            "\u{3164}".into(),
            "_".into(),
            "---".into(),
            " . ".into(),
            "()".into(),
            "otro:_".into(),
            "otro::tester".into(),
            "otro:a\u{3164}".into(),
            "otro:a\\b".into(),
            "a/b".into(),
            "C:\\x\\y".into(),
            format!("otro:{long}"),
            format!("{long}:x"),
            "otro:a/b".into(),
            "otro:".into(),
            ":tester".into(),
            "a b:tester".into(),
            format!("gaisser-agents:{long}"),
        ];
        for raw in bad {
            assert_eq!(role_for(Some(&raw), false), unnamed(), "{raw:?}");
        }
        let longest = format!("otro:{}", "a".repeat(MAX_NAME));
        assert_eq!(role_for(Some(&longest), false).key, longest);
    }
}
