use office_core::roles::{catalog, role_for};
use serde_json::Value;
use std::collections::BTreeSet;

const MANIFEST: &str = include_str!("fixtures/roles-manifest.json");

/// (plugin, [(team without "-team", [agent names])])
fn manifest() -> (String, Vec<(String, Vec<String>)>) {
    let v: Value = serde_json::from_str(MANIFEST).expect("roles-manifest.json must be valid JSON");
    let plugin = v["plugin"].as_str().expect("manifest.plugin must be a string").to_string();
    let teams = v["teams"]
        .as_array()
        .expect("manifest.teams must be an array")
        .iter()
        .map(|t| {
            let team = t["team"].as_str().expect("team.team must be a string");
            let key = team
                .strip_suffix("-team")
                .unwrap_or_else(|| panic!("team '{team}' must end in -team"))
                .to_string();
            let agents = t["agents"]
                .as_array()
                .unwrap_or_else(|| panic!("team '{team}': agents must be an array"))
                .iter()
                .map(|a| {
                    a["name"]
                        .as_str()
                        .unwrap_or_else(|| panic!("team '{team}': agent.name must be a string"))
                        .to_string()
                })
                .collect();
            (key, agents)
        })
        .collect();
    (plugin, teams)
}

#[test]
fn manifest_is_well_formed() {
    let v: Value = serde_json::from_str(MANIFEST).expect("roles-manifest.json must be valid JSON");
    assert_eq!(v["schema_version"], 1, "unsupported manifest schema_version");
    let (plugin, teams) = manifest();
    assert!(!plugin.trim().is_empty(), "plugin must not be empty");
    assert!(!teams.is_empty(), "manifest must list at least one team");
    let mut seen = BTreeSet::new();
    for (team, agents) in &teams {
        assert!(!agents.is_empty(), "team '{team}' has no agents");
        for a in agents {
            assert!(seen.insert(a.clone()), "agent '{a}' is listed more than once");
        }
    }
}

#[test]
fn manifest_agents_have_known_roles() {
    let (plugin, teams) = manifest();
    let cat = catalog();
    let mut failures: Vec<String> = Vec::new();
    for (team, agents) in &teams {
        let rooms: Vec<&str> = cat
            .teams
            .iter()
            .filter(|t| &t.key == team)
            .flat_map(|t| t.rooms.iter().map(|r| r.key.as_str()))
            .collect();
        for name in agents {
            for form in [name.clone(), format!("{plugin}:{name}")] {
                let r = role_for(Some(&form), false);
                let ok = r.room == *name
                    && r.team.as_deref() == Some(team.as_str())
                    && !r.label.trim().is_empty()
                    && r.color.starts_with('#')
                    && rooms.contains(&r.room.as_str());
                if !ok {
                    failures.push(format!(
                        "{form} -> room={} team={:?} (expected room={name} team={team})",
                        r.room, r.team
                    ));
                }
            }
        }
    }
    assert!(
        failures.is_empty(),
        "roles.rs does not cover these gaisser-agents agents:\n{}",
        failures.join("\n")
    );
}

#[test]
fn no_stale_gaisser_rooms() {
    let (_, teams) = manifest();
    let cat = catalog();
    let mut stale: Vec<String> = Vec::new();
    for t in ["software", "product", "content", "game"] {
        let agents: BTreeSet<&str> = teams
            .iter()
            .filter(|(k, _)| k == t)
            .flat_map(|(_, a)| a.iter().map(|s| s.as_str()))
            .collect();
        let other = format!("{t}-other");
        for team in cat.teams.iter().filter(|x| x.key == t) {
            for room in &team.rooms {
                if room.key != other && !agents.contains(room.key.as_str()) {
                    stale.push(format!("{t}: {}", room.key));
                }
            }
        }
    }
    assert!(
        stale.is_empty(),
        "roles.rs has rooms for agents missing from the manifest:\n{}",
        stale.join("\n")
    );
}
