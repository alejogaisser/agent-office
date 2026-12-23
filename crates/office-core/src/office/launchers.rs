//! `launches.json` (ADR 0045): who launched each agent, for when that part of the transcript is not read any more.
//! It holds ids and hours only, beside `dismissed.json`:
//! `{"v":1,"sessions":{"<id>":{"at":ms,"orca":[["<mark>","<agent>","<call>"]],"parents":{"<agent>":"<agent>"}}}}`.
//! What it gives back is evidence and no link: the first message of the launched one still has to bring the mark, and the
//! transcript goes first. Anyone can write in the file, so everything in it is checked.
use super::open_past;
use crate::launch::{Claim, Mark};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::OpenOptions;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

pub const FILE_NAME: &str = "launches.json";
const VERSION: u64 = 1;
const MAX_BYTES: u64 = 1 << 20;
const MAX_SESSIONS: usize = 200;
const MAX_ORCA: usize = 256;
pub const MAX_PARENTS: usize = 200;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_AGE_MS: i64 = 30 * DAY_MS;
const MAX_ID: usize = 200;

/// The launches of a session.
pub struct Known {
    /// The last time something was added.
    at: i64,
    /// The mark, the agent that made the call, and the call.
    pub orca: Vec<(Mark, String, String)>,
    /// By agent, the other agent that launched it.
    pub parents: BTreeMap<String, String>,
}

impl Known {
    fn read(value: &Value) -> Option<Known> {
        let at = value["at"].as_i64()?;
        let claim = |row: &Value| match row.as_array()?.as_slice() {
            [mark, agent, call] => Some((Mark::parse(mark.as_str()?)?, id(agent.as_str()?)?, id(call.as_str()?)?)),
            _ => None,
        };
        let orca = value["orca"].as_array().into_iter().flatten().filter_map(claim).take(MAX_ORCA).collect();
        let pair = |(agent, by): (&String, &Value)| Some((id(agent)?, id(by.as_str()?)?));
        let mut parents: BTreeMap<_, _> =
            value["parents"].as_object().into_iter().flatten().filter_map(pair).take(MAX_PARENTS).collect();
        let circles: BTreeSet<String> = parents.keys().filter(|agent| in_circle(&parents, agent)).cloned().collect();
        parents.retain(|agent, _| !circles.contains(agent));
        Some(Known { at, orca, parents })
    }

    fn write(&self) -> Value {
        let orca: Vec<Value> = self.orca.iter().map(|(mark, agent, call)| json!([mark.text(), agent, call])).collect();
        json!({"at": self.at, "orca": orca, "parents": self.parents})
    }

    /// Clocks go back: a day ahead is still the present.
    fn is_recent(&self, now: i64) -> bool {
        (now.saturating_sub(MAX_AGE_MS)..=now.saturating_add(DAY_MS)).contains(&self.at)
    }
}

/// An id as Claude Code makes them. Anything else could be a text.
fn id(text: &str) -> Option<String> {
    let plain = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':');
    ((1..=MAX_ID).contains(&text.len()) && text.bytes().all(plain)).then(|| text.to_owned())
}

fn in_circle(parents: &BTreeMap<String, String>, agent: &str) -> bool {
    std::iter::successors(parents.get(agent), |by| parents.get(*by)).take(parents.len()).any(|by| by == agent)
}

/// The launches of every session. Without a file nothing is remembered.
#[derive(Default)]
pub struct Launchers {
    path: Option<PathBuf>,
    writable: bool,
    sessions: BTreeMap<String, Known>,
    changed: bool,
}

impl Launchers {
    /// A missing, broken or too big file reads as empty. So does one of a newer version or one that is not a plain file
    /// that can be read, and then it is not written either.
    pub fn load(path: PathBuf, writable: bool) -> Launchers {
        let (sessions, ours) = read(&path);
        Launchers { path: Some(path), writable: writable && ours, sessions, changed: false }
    }

    /// Forgets what is too old or too much. Called when the app opens, before `recall`.
    pub fn expire(&mut self, now: i64) {
        let before = self.sessions.len();
        self.sessions.retain(|_, known| known.is_recent(now));
        fit(&mut self.sessions);
        self.changed |= self.sessions.len() < before;
    }

    pub fn recall(&self, session: &str) -> Option<&Known> {
        self.sessions.get(session)
    }

    /// What was proven of a session. Only something new changes the file.
    pub fn note(&mut self, session: &str, claims: &[Claim], parents: BTreeMap<String, String>, now: i64) {
        let Some(session) = id(session).filter(|_| self.path.is_some()) else { return };
        let claim = |claim: &Claim| Some((claim.mark, id(&claim.agent)?, id(claim.call())?));
        let orca: Vec<_> = claims.iter().filter_map(claim).collect();
        let parents: BTreeMap<_, _> = parents.into_iter().filter_map(|(agent, by)| Some((id(&agent)?, id(&by)?))).collect();
        let known = self.sessions.get(&session);
        let new = orca.iter().any(|claim| known.map_or(true, |known| !known.orca.contains(claim)))
            || parents.iter().any(|(agent, by)| known.and_then(|known| known.parents.get(agent)) != Some(by));
        if new {
            self.sessions.insert(session, Known { at: now, orca, parents });
            self.changed = true;
        }
    }

    /// Writes what changed, if anything did. A failure is ignored: the app goes on as without the file.
    pub fn save(&mut self, now: i64) {
        if !std::mem::take(&mut self.changed) || !self.writable {
            return;
        }
        let Some(path) = &self.path else { return };
        self.sessions.retain(|_, known| known.is_recent(now));
        fit(&mut self.sessions);
        loop {
            let sessions: Map<String, Value> = self.sessions.iter().map(|(id, known)| (id.clone(), known.write())).collect();
            let bytes = json!({"v": VERSION, "sessions": sessions}).to_string();
            if bytes.len() as u64 <= MAX_BYTES {
                let _ = replace(path, bytes.as_bytes());
                return;
            }
            forget_oldest(&mut self.sessions);
        }
    }
}

fn forget_oldest(sessions: &mut BTreeMap<String, Known>) {
    let oldest = sessions.iter().min_by_key(|(_, known)| known.at).map(|(id, _)| id.clone());
    oldest.map(|id| sessions.remove(&id));
}

fn fit(sessions: &mut BTreeMap<String, Known>) {
    while sessions.len() > MAX_SESSIONS {
        forget_oldest(sessions);
    }
}

/// The sessions of a file, and whether it can be written.
fn read(path: &Path) -> (BTreeMap<String, Known>, bool) {
    let nothing = BTreeMap::new;
    if std::fs::symlink_metadata(path).is_err_and(|err| err.kind() == ErrorKind::NotFound) {
        return (nothing(), true);
    }
    let Some((file, _)) = open_past(path) else { return (nothing(), false) };
    let mut bytes = Vec::new();
    if file.take(MAX_BYTES + 1).read_to_end(&mut bytes).is_err() {
        return (nothing(), false);
    }
    if bytes.len() as u64 > MAX_BYTES {
        return (nothing(), true);
    }
    let file = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
    match file["v"].as_u64() {
        Some(VERSION) => {
            let sessions = file["sessions"].as_object().into_iter().flatten();
            (sessions.filter_map(|(session, known)| Some((id(session)?, Known::read(known)?))).collect(), true)
        }
        version => (nothing(), version.map_or(true, |version| version < VERSION)),
    }
}

/// In one step: a cut in the middle leaves the old file. The temporary one is always made here, so a link with its name
/// is never followed.
fn replace(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    let written = OpenOptions::new().write(true).create_new(true).open(&tmp).and_then(|mut file| file.write_all(bytes));
    written.and_then(|()| std::fs::rename(&tmp, path)).inspect_err(|_| drop(std::fs::remove_file(&tmp)))
}
