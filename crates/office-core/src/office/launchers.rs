//! `launches.json` (ADR 0045): who launched each agent, for when that part of the transcript is not read any more.
//! It holds ids and hours only, beside `dismissed.json`:
//! `{"v":1,"sessions":{"<id>":{"at":ms,"orca":[["<mark>","<agent>","<call>"]],"parents":{"<agent>":"<agent>"}}}}`.
//! What it gives back is evidence and no link: the first message of the launched one still has to bring the mark, and the
//! transcript goes first. Anyone can write in the file, so everything in it is checked.
use super::{elsewhere, open_past, since_epoch_ms};
use crate::launch::{Claim, Mark};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::OpenOptions;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub const FILE_NAME: &str = "launches.json";
const VERSION: u64 = 1;
const MAX_BYTES: u64 = 1 << 20;
const MAX_SESSIONS: usize = 200;
const MAX_ORCA: usize = 256;
pub const MAX_PARENTS: usize = 200;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_AGE_MS: i64 = 30 * DAY_MS;
const MAX_ID: usize = 200;
/// After a write that failed, how long until the next one.
const RETRY_MS: i64 = 60_000;

/// The mark, the agent that made the call, and the call.
pub type Launch = (Mark, String, String);

/// What was saved of a session and its transcripts deny.
#[derive(Default)]
pub struct Denied {
    pub orca: BTreeSet<Launch>,
    pub parents: BTreeSet<(String, String)>,
}

/// The launches of a session.
#[derive(Clone, PartialEq)]
pub struct Known {
    /// The last time something was added.
    at: i64,
    /// The oldest one first.
    pub orca: BTreeSet<Launch>,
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

    /// Adds what is known of the same session elsewhere, except what was denied. What is here goes first.
    fn join(&mut self, other: &Known, denied: Option<&Denied>) {
        self.orca.extend(other.orca.iter().filter(|launch| denied.map_or(true, |no| !no.orca.contains(launch))).cloned());
        while self.orca.len() > MAX_ORCA {
            self.orca.pop_first();
        }
        for (agent, by) in &other.parents {
            let pair = (agent.clone(), by.clone());
            if self.parents.len() < MAX_PARENTS && denied.map_or(true, |no| !no.parents.contains(&pair)) {
                self.parents.entry(pair.0).or_insert(pair.1);
            }
        }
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
    /// By session. Nothing else that is in the file is taken out of it: another instance of the app may have proven it.
    denied: BTreeMap<String, Denied>,
    changed: bool,
    expired_at: i64,
    failed_at: Option<i64>,
}

impl Launchers {
    /// A missing or broken file reads as empty, and so does one that is not of this app (`read`).
    pub fn load(path: PathBuf, writable: bool) -> Launchers {
        let sessions = read(&path).unwrap_or_default();
        Launchers { path: Some(path), writable, sessions, ..Launchers::default() }
    }

    /// Deletes the temporary files that a cut left here more than a day ago (`replace`). Called when the app opens.
    pub fn clean(&self, now: i64) {
        let dir = self.path.as_deref().filter(|_| self.writable).and_then(Path::parent);
        for entry in dir.and_then(|dir| std::fs::read_dir(dir).ok()).into_iter().flatten().flatten() {
            // of the entry itself: a link is no plain file
            let Ok(meta) = std::fs::symlink_metadata(entry.path()) else { continue };
            let old = since_epoch_ms(meta.modified()).is_some_and(|at| at < now - DAY_MS);
            if old && meta.is_file() && !elsewhere(&meta) && entry.file_name().to_str().is_some_and(is_temporary) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    /// Forgets what is too old or too much. Called when the app opens, before `recall`, and once a day (`save`).
    pub fn expire(&mut self, now: i64) {
        self.expired_at = now;
        let before = self.sessions.len();
        bound(&mut self.sessions, now);
        self.changed |= self.sessions.len() < before;
    }

    pub fn recall(&self, session: &str) -> Option<&Known> {
        self.sessions.get(session)
    }

    /// What was proven of a session, and what was denied. Only something new changes the file.
    pub fn note(&mut self, session: &str, claims: &[Claim], parents: BTreeMap<String, String>, denied: Denied, now: i64) {
        let Some(session) = id(session).filter(|_| self.path.is_some()) else { return };
        let claim = |claim: &Claim| Some((claim.mark, id(&claim.agent)?, id(claim.call())?));
        let mut known = Known {
            at: now,
            orca: claims.iter().filter_map(claim).collect(),
            parents: parents.into_iter().filter_map(|(agent, by)| Some((id(&agent)?, id(&by)?))).collect(),
        };
        let before = self.sessions.get(&session);
        if let Some(before) = before {
            known.join(before, Some(&denied));
        }
        let same = |before: &Known| before.orca == known.orca && before.parents == known.parents;
        if !before.map_or(known.orca.is_empty() && known.parents.is_empty(), same) {
            self.sessions.insert(session.clone(), known);
            self.changed = true;
        }
        let all = self.denied.entry(session).or_default();
        all.orca.extend(denied.orca);
        all.parents.extend(denied.parents);
    }

    /// Writes what changed, if anything did. After a failure the app goes on as without the file, and it is tried again
    /// a moment later.
    pub fn save(&mut self, now: i64) {
        if now.abs_diff(self.expired_at) >= DAY_MS as u64 {
            self.expire(now);
        }
        let waits = self.failed_at.is_some_and(|at| now.abs_diff(at) < RETRY_MS as u64);
        if self.changed && self.writable && !waits {
            self.changed = self.write(now).is_none();
            self.failed_at = self.changed.then_some(now);
        }
    }

    fn write(&mut self, now: i64) -> Option<()> {
        let path = self.path.as_deref()?;
        let saved = read(path)?;
        let mut all = self.sessions.clone();
        // what another instance saved, unless its hour is none: it would take what is here with it
        for (session, theirs) in saved.iter().filter(|(_, theirs)| theirs.is_recent(now)) {
            let known = all.entry(session.clone()).or_insert_with(|| theirs.clone());
            known.at = known.at.max(theirs.at);
            known.join(theirs, self.denied.get(session));
        }
        bound(&mut all, now);
        if all != saved {
            let sessions: Map<String, Value> = all.iter().map(|(id, known)| (id.clone(), known.write())).collect();
            replace(path, json!({"v": VERSION, "sessions": sessions}).to_string().as_bytes()).ok()?;
        }
        self.sessions = all;
        Some(())
    }
}

/// Leaves the newest sessions that fit, without the ones that are too old.
fn bound(sessions: &mut BTreeMap<String, Known>, now: i64) {
    let recent = sessions.iter().filter(|(_, known)| known.is_recent(now));
    // with its quotes, its colon and its comma
    let size = |id: &str, known: &Known| known.write().to_string().len() as u64 + id.len() as u64 + 4;
    let mut newest: Vec<(i64, String, u64)> = recent.map(|(id, known)| (known.at, id.clone(), size(id, known))).collect();
    newest.sort_by(|a, b| b.cmp(a));
    let mut left = MAX_BYTES - 64;
    let fits = |(_, _, size): &(i64, String, u64)| left.checked_sub(*size).map(|rest| left = rest).is_some();
    let kept: BTreeSet<String> = newest.into_iter().take(MAX_SESSIONS).take_while(fits).map(|(_, id, _)| id).collect();
    sessions.retain(|id, _| kept.contains(id));
}

/// The sessions of a file: none if it is missing or broken. Nothing if it cannot be read or this app did not write it (a
/// newer version, a link, one that is too big), and then it stays as it is.
fn read(path: &Path) -> Option<BTreeMap<String, Known>> {
    if std::fs::symlink_metadata(path).is_err_and(|err| err.kind() == ErrorKind::NotFound) {
        return Some(BTreeMap::new());
    }
    let mut bytes = Vec::new();
    open_past(path)?.0.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    let file = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
    match file["v"].as_u64() {
        Some(VERSION) => {
            let sessions = file["sessions"].as_object().into_iter().flatten();
            Some(sessions.filter_map(|(session, known)| Some((id(session)?, Known::read(known)?))).collect())
        }
        Some(newer) if newer > VERSION => None,
        _ => Some(BTreeMap::new()),
    }
}

/// `launches.<process>-<number>.tmp`, as `replace` names them.
fn is_temporary(name: &str) -> bool {
    let number = |text: &str| (1..=20).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit());
    let own = name.strip_prefix("launches.").and_then(|name| name.strip_suffix(".tmp")).and_then(|own| own.split_once('-'));
    own.is_some_and(|(process, count)| number(process) && number(count))
}

/// In one step: a cut in the middle leaves the old file. The temporary one has a name of its own, so two instances do not
/// share it, and it is always made here, so a link with its name is never followed.
fn replace(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("{}-{}.tmp", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
    let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let written = file.write_all(bytes);
    drop(file);
    written.and_then(|()| std::fs::rename(&tmp, path)).inspect_err(|_| drop(std::fs::remove_file(&tmp)))
}
