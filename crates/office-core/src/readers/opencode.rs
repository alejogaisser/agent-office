//! OpenCode 1 (docs/plan/mas-ias.md). It keeps every session in one SQLite base, next to its credentials and to the
//! text of the talks: only the columns and the JSON fields named here leave it. It does not say when it waits for a
//! permission or for an answer, so then it is seen working. The sessions of OpenCode 2 are in other tables of the same
//! file and are not read yet.
use super::sqlite::{self, Allowed, Base, Files, Row};
use super::{agent, gone_ms, newest, past, role, session, Failure, Found, Reader};
use crate::context::ContextView;
use crate::model::{Activity, AgentView, SessionStatus, SessionView, Tokens, WaitInfo, WaitReason};
use crate::place::{Folder, Past, Trace, Turns, PAST_AGE_MS};
use crate::roles::role_for;
use crate::tool::{clean_model, clean_model_via, Informs, ToolView};
use crate::Config;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Id of the tool, the prefix of its session ids.
pub const TOOL_ID: &str = "opencode";
const LABEL: &str = "OpenCode";

/// How often its files are looked at. The base is read only if they changed.
const LOOK_MS: i64 = 2_000;
/// The base is read after this long even if its files look the same.
const AGAIN_MS: i64 = 15_000;
/// The same when that takes long.
const AGAIN_BIG_MS: i64 = 2 * 60_000;
/// Without a sign for this long, an open turn is one that was cut: OpenCode ended before it could write it down.
const QUIET_MS: i64 = 10 * 60_000;
/// The sessions that are looked at, by their hour, and also all the ones that are read, with their parents.
const MAX_READ: usize = 512;
const MAX_SESSIONS: usize = 64;
/// More than the agents a session can show.
const MAX_CHILDREN: usize = 256;
/// How far up the parents that did nothing lately are looked for.
const MAX_UP: usize = 8;
const MAX_MESSAGES: usize = 256;
const MAX_PARTS: usize = 64;
/// The bytes of a row that is read. The queries say it too.
const MAX_ROW: i64 = 1 << 20;
/// What a small row costs at least, as if it had these bytes: many of them take longer than a big one.
const MIN_ROW: i64 = 4 << 10;
/// The bytes of a session, and of the parts of its last message, without counting the latest row.
const MAX_CHAT: i64 = 4 << 20;
/// The bytes of a whole read: for the latest row of everything, and for the others.
const ROOM: Room = Room { latest: 64 << 20, others: 64 << 20 };
/// The sessions of before that are offered, and the messages of each one that are looked at: only its last answer counts.
const MAX_OLD: usize = 128;
const MAX_OLD_MESSAGES: usize = 16;
/// The bytes and the time that they have in each read, once the others are read. The rest wait for the next one.
const OLD_ROOM: Room = Room { latest: 16 << 20, others: 16 << 20 };
const OLD_TIME: Duration = Duration::from_millis(500);
/// One that fails this many times holds up the others no more, and is left alone until it changes.
const MAX_FAILS: u8 = 3;
/// Unless it was for something that passes: then it is tried again each time this goes by.
const REST_MS: i64 = 5 * 60_000;
/// The bytes of a name that is kept. A longer one is none.
const MAX_NAME: usize = 128;
/// An hour in milliseconds is between these two: 1973 and 5138. In seconds or in microseconds it is not.
const HOURS: std::ops::RangeInclusive<i64> = 100_000_000_000..=100_000_000_000_000;

pub(super) const ALLOWED: Allowed = &[
    ("sqlite_master", &["type", "name"]),
    (
        "session",
        &[
            "id", "parent_id", "directory", "agent", "time_created", "time_updated", "time_archived", "tokens_input",
            "tokens_output", "tokens_reasoning", "tokens_cache_read", "tokens_cache_write",
        ],
    ),
    ("message", &["id", "session_id", "time_created", "time_updated", "data"]),
    ("part", &["id", "message_id", "time_created", "time_updated", "data"]),
];

/// What is too long is nothing, so its row does not stop the query.
macro_rules! of_session {
    ($which:literal) => {
        concat!(
            "select s.id, s.parent_id, case when octet_length(s.directory) <= 4096 then s.directory end,
                case when octet_length(s.agent) <= 128 then s.agent end, s.time_created, s.time_updated, s.time_archived,
                s.tokens_input, s.tokens_output, s.tokens_reasoning, s.tokens_cache_read, s.tokens_cache_write
             from session s where ",
            $which
        )
    };
}

/// The fields of `data` that are named, as a list. A row that is too big or is no JSON gives nothing: it would stop the
/// whole query.
macro_rules! fields {
    ($($path:literal),+) => {
        concat!(
            "case when octet_length(data) <= 1048576 and json_valid(data) then json_extract(data",
            $(", '$.", $path, "'",)+
            ") end"
        )
    };
}

const VERSION_2: &str = "select name from sqlite_master where type = 'table' and name = 'session_v2'";
/// The latest ones, by their own hour. The ones without a right one are at the end.
const LISTED: &str = of_session!(
    "s.time_archived is null and octet_length(s.id) <= 128 and (s.parent_id is null or octet_length(s.parent_id) <= 128)
        order by case when s.time_updated between 100000000000 and 100000000000000 then s.time_updated end desc, s.id limit ?1"
);
/// Whether something happened between two hours in the last message of a session, or in its latest parts: while a tool
/// runs only its part changes.
const SIGN: &str = "select 1 from
    (select case when octet_length(id) <= 128 then id end as id, time_created as at, time_updated as changed from message
        where session_id = ?1 and time_created <= ?3 order by time_created desc, message.id desc limit 1) m
    where m.at between ?2 and ?3 or m.changed between ?2 and ?3
        or exists (select 1 from
            (select time_updated as changed from part where message_id = m.id order by part.id desc limit ?4) p
            where p.changed between ?2 and ?3)";
const BY_ID: &str = of_session!("s.id = ?1 and (s.parent_id is null or octet_length(s.parent_id) <= 128)");
/// The subagents from before. What the ones that are not read consumed is known to be missing.
const OLD_CHILDREN: &str = "select case when octet_length(id) <= 128 then id end from session
    where parent_id = ?1 and time_updated < ?2 limit ?3";
/// The latest first, as they are read. This does not load the data.
const SIZES: &str = "select octet_length(data) from message where session_id = ?1 order by time_created desc, id desc limit ?2";
const MESSAGES: &str = concat!(
    "select case when octet_length(id) <= 128 then id end, time_created, time_updated,
        octet_length(data) <= 1048576 and octet_length(id) <= 128, ",
    fields!(
        "role", "modelID", "providerID", "agent", "finish", "error.name", "time.completed", "tokens.input", "tokens.output",
        "tokens.reasoning", "tokens.cache.read", "tokens.cache.write"
    ),
    " from message where session_id = ?1 order by time_created desc, id desc limit ?2"
);
const PART_SIZES: &str = "select octet_length(data), time_created, time_updated from part
    where message_id = ?1 and octet_length(id) <= 128 order by id desc limit ?2";
/// The latest ones, chosen without their data. Nothing says that an id is not there twice: `limit` is again at the end
/// so that no more rows are read than the ones whose sizes were asked for.
const PARTS: &str = concat!(
    "select p.id, p.time_created, ",
    fields!("type", "tool", "state.status", "state.time.start", "state.time.end"),
    " from (select distinct id from part where message_id = ?1 and octet_length(id) <= 128 order by id desc limit ?2) latest
        cross join part p on p.id = latest.id and p.message_id = ?1 limit ?2"
);

/// What can still be read, in bytes. How much of each session is read goes by the sizes and never by the clock, so the
/// same base always says the same; and what is far too much in one of them is not taken from the others.
struct Room {
    latest: i64,
    others: i64,
}

impl Room {
    /// How many rows are read of the ones with these sizes, latest first.
    fn take(&mut self, sizes: &[i64]) -> usize {
        let mut own = MAX_CHAT;
        let mut first = true;
        for (n, size) in sizes.iter().enumerate() {
            // the query leaves it out without loading it
            if *size > MAX_ROW {
                continue;
            }
            let size = (*size).max(MIN_ROW);
            let room = if first { &mut self.latest } else { &mut self.others };
            if size > *room || !first && size > own {
                return n;
            }
            *room -= size;
            if !first {
                own -= size;
            }
            first = false;
        }
        sizes.len()
    }
}

/// A session of the base. It has no `Debug` on purpose, and neither has what it is made of: it has a folder.
struct Chat {
    id: String,
    parent: Option<String>,
    directory: Option<String>,
    agent: Option<String>,
    created: i64,
    updated: i64,
    archived: bool,
    /// What the session says it consumed.
    totals: Tokens,
    /// Oldest first.
    messages: Vec<Message>,
    /// The latest ones of its last message, if its turn is open. Oldest first.
    parts: Vec<Part>,
    /// The hours of all of these, also of the ones that did not fit.
    changed: Vec<i64>,
    /// Some of its messages were not read.
    cut: bool,
    /// Some subagent of it was not read, as far as it is known.
    fewer: bool,
}

struct Message {
    id: String,
    at: i64,
    updated: i64,
    user: bool,
    agent: Option<String>,
    /// It has the name of a model, also one that is not kept.
    named: bool,
    model: Option<String>,
    via: Option<String>,
    tokens: Tokens,
    completed: Option<i64>,
    end: End,
}

/// How an answer ended.
#[derive(Clone, Copy, PartialEq)]
enum End {
    /// It goes on: it has no end, or it ended to use a tool.
    Open,
    Done,
    /// The user cut it.
    Aborted,
    Failed,
}

/// A session of before.
struct Old {
    /// As the list has it, and its messages once they are read.
    chat: Chat,
    read: bool,
    /// How many times it failed, how many of them for something that does not pass, and when the last one was.
    fails: u8,
    faults: u8,
    failed: i64,
}

/// The sessions of before, the newest first. They are read after the others and apart from them: they take neither their
/// time nor their room, and what fails here is no failure of the read. One that did not change is not read again.
#[derive(Default)]
struct Older {
    list: Vec<Old>,
    /// When the base was opened for them, and whether it failed for all.
    tried: Option<(i64, bool)>,
}

/// A row of `message`.
enum Seen {
    Known(Message),
    /// Too big to look at it.
    Big,
    /// It is not what this knows.
    Odd,
}

struct Part {
    id: String,
    at: i64,
    start: Option<i64>,
    end: Option<i64>,
    /// The tool it runs now.
    running: Option<String>,
}

/// What was given the last time, to know if there is something new.
#[derive(PartialEq)]
struct Given {
    sessions: Vec<SessionView>,
    /// In the order of the sessions.
    more: Vec<(Option<Turns>, Option<String>)>,
    /// `Found::past`.
    past: Option<Vec<Past>>,
}

pub struct OpenCode {
    path: Option<PathBuf>,
    chats: Vec<Chat>,
    older: Older,
    /// How the files were in the last read, and when it was.
    read: Option<(Files, i64)>,
    /// How long it took.
    took: Duration,
    given: Option<Given>,
}

impl OpenCode {
    /// The base of this user. It looks at no disk.
    pub fn local() -> Self {
        let var = |name| std::env::var_os(name);
        Self::at(base_path(var("OPENCODE_DB"), var("XDG_DATA_HOME"), var("USERPROFILE").or_else(|| var("HOME"))))
    }

    /// The one at `path`, or none.
    pub fn at(path: Option<PathBuf>) -> Self {
        Self { path, chats: Vec::new(), older: Older::default(), read: None, took: Duration::ZERO, given: None }
    }

    fn advance(&mut self, now: i64, until: Instant, limit: i64, cfg: &Config) -> Result<Option<Found>, Failure> {
        let path = self.path.as_deref().ok_or(Failure::Absent)?;
        let mut files = sqlite::look(path)?;
        let again = if files.has_big_wal() { AGAIN_BIG_MS } else { AGAIN_MS };
        let same = self.read.is_some_and(|(before, at)| before == files && (at..at + again).contains(&now));
        if !same || self.given.is_none() {
            let (start, since) = (Instant::now(), now - gone_ms(cfg));
            let old;
            ((self.chats, old), files) = sqlite::read(path, ALLOWED, until, |base| chats(base, since, limit))?;
            self.older.follow(old, now, limit);
            (self.read, self.took) = (Some((files, now)), start.elapsed());
        }
        // the first time the others do not wait for them
        if self.given.is_some() {
            let read = |base: &mut Base, id: &str, room: &mut Room| messages(base, id, MAX_OLD_MESSAGES, room);
            self.older.read(path, now, until, self.took, files.has_big_wal(), read);
        }
        let mut given = views(&self.chats, now, limit, cfg, files.has_wal());
        given.past = self.older.is_whole().then(|| {
            let all = self.chats.iter().chain(self.older.list.iter().map(|old| &old.chat));
            let mut past: Vec<Past> = all.filter_map(|chat| chat.past(limit)).collect();
            past.sort_by(|one, other| one.id.cmp(&other.id));
            past
        });
        if self.given.as_ref() == Some(&given) {
            return Ok(None);
        }
        let mut found = Found { sessions: given.sessions.clone(), past: given.past.clone(), ..Found::default() };
        for (view, (turns, folder)) in given.sessions.iter().zip(&given.more) {
            found.traces.insert(view.id.clone(), Trace { turns: turns.clone(), ..Trace::default() });
            if let Some(folder) = folder.as_deref().and_then(Folder::new) {
                found.folders.insert(view.id.clone(), folder);
            }
        }
        self.given = Some(given);
        Ok(Some(found))
    }
}

impl Reader for OpenCode {
    fn tool(&self) -> &'static str {
        TOOL_ID
    }

    fn label(&self) -> &'static str {
        LABEL
    }

    fn read(&mut self, now: i64, until: Instant, limit: i64, cfg: &Config) -> Result<Option<Found>, Failure> {
        let found = self.advance(now, until, limit, cfg);
        if found.is_err() {
            // the next one gives everything
            self.given = None;
        }
        found
    }

    fn pause_ms(&self) -> i64 {
        LOOK_MS
    }
}

/// Where OpenCode 1 keeps its base, by the variables that the app sees.
fn base_path(own: Option<OsString>, data: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    let path = |value: Option<OsString>| value.filter(|value| !value.is_empty()).map(PathBuf::from);
    if let Some(own) = path(own).filter(|own| own.is_absolute()) {
        return Some(own);
    }
    let data = path(data).or_else(|| Some(path(home)?.join(".local").join("share")))?;
    Some(data.join("opencode").join("opencode.db")).filter(|path| path.is_absolute())
}

// ---- what is read ----------------------------------------------------------------

/// The sessions that can be shown, and the ones of before without their messages.
fn chats(base: &mut Base, since: i64, limit: i64) -> Result<(Vec<Chat>, Vec<Chat>), Failure> {
    // if it is not the shape this knows, nothing of it is read
    for sql in [VERSION_2, LISTED, SIGN, BY_ID, OLD_CHILDREN, SIZES, MESSAGES, PART_SIZES, PARTS] {
        base.check(sql)?;
    }
    let (mut chats, mut old, fewer) = lately(base, since, limit)?;
    if chats.is_empty() && !base.rows(VERSION_2, (), |_| ())?.is_empty() {
        // only OpenCode 2 is used here
        return Err(Failure::Unknown);
    }
    let mut ids: HashSet<String> = chats.iter().map(|chat| chat.id.clone()).collect();
    let mut new = 0;
    for _ in 0..MAX_UP {
        let parents: Vec<String> = chats[new..].iter().filter_map(|chat| chat.parent.clone()).collect();
        new = chats.len();
        for parent in parents {
            if chats.len() == MAX_READ {
                break;
            }
            // also one that is not there, so it is not asked for twice
            if ids.insert(parent.clone()) {
                chats.extend(base.rows(BY_ID, (parent,), chat)?.into_iter().flatten());
            }
        }
    }
    old.retain(|chat| !ids.contains(&chat.id));
    let (mut known, mut odd, mut room) = (false, false, ROOM);
    for chat in &mut chats {
        let is_odd;
        (chat.messages, chat.cut, is_odd) = messages(base, &chat.id, MAX_MESSAGES, &mut room)?;
        odd |= is_odd;
        known |= !chat.messages.is_empty();
        if let Some(last) = chat.last(limit).filter(|last| last.is_open()) {
            let sizes = |row: Row<'_>| (row.int(0).unwrap_or(0), [row.int(1), row.int(2)]);
            let (sizes, hours): (Vec<_>, Vec<_>) = base.rows(PART_SIZES, (&last.id, MAX_PARTS as i64), sizes)?.into_iter().unzip();
            let parts = base.rows(PARTS, (&last.id, room.take(&sizes) as i64), part)?;
            chat.parts = parts.into_iter().flatten().collect();
            chat.parts.sort_by(|one, other| one.id.cmp(&other.id));
            chat.changed = hours.into_iter().flatten().flatten().collect();
        }
        let old = base.rows(OLD_CHILDREN, (&chat.id, since, MAX_READ as i64), |row| row.text(0).is_some_and(|id| ids.contains(id)))?;
        chat.fewer = fewer || old.contains(&false);
    }
    if odd && !known {
        return Err(Failure::Unknown);
    }
    Ok((chats, old))
}

/// What `messages` gives.
type Messages = (Vec<Message>, bool, bool);

/// The latest messages of a session, up to `most` and to what fits, oldest first. Also whether some were not read, and
/// whether there is one that this does not know.
fn messages(base: &mut Base, id: &str, most: usize, room: &mut Room) -> Result<Messages, Failure> {
    let sizes = base.rows(SIZES, (id, most as i64), |row| row.int(0).unwrap_or(0))?;
    let rows = base.rows(MESSAGES, (id, room.take(&sizes) as i64), message)?;
    let odd = rows.iter().any(|row| matches!(row, Seen::Odd));
    let messages: Vec<Message> = rows.into_iter().rev().filter_map(Seen::known).collect();
    let cut = sizes.len() == most || messages.len() < sizes.len();
    Ok((messages, cut, odd))
}

impl Older {
    /// The ones of before are these from now on. One whose row is the same keeps what was read of it.
    fn follow(&mut self, listed: Vec<Chat>, now: i64, limit: i64) {
        let mut known: HashMap<String, Old> = self.list.drain(..).map(|old| (old.chat.id.clone(), old)).collect();
        let recent = listed.into_iter().filter(|chat| (now - PAST_AGE_MS..=limit).contains(&chat.updated)).take(MAX_OLD);
        self.list = recent
            .map(|chat| match known.remove(&chat.id) {
                Some(old) if old.chat.updated == chat.updated => old,
                _ => Old { chat, read: false, fails: 0, faults: 0, failed: 0 },
            })
            .collect();
    }

    /// None is waited for.
    fn is_whole(&self) -> bool {
        self.list.iter().all(|old| old.read || old.fails == MAX_FAILS)
    }

    /// Reads with `read` the ones that are left, as far as there is time. `took` is how long the last read of the others
    /// did: some bases take most of that only to be opened, and that cannot be cut. One with a `big_wal` is not opened
    /// again so soon.
    fn read(
        &mut self,
        path: &Path,
        now: i64,
        until: Instant,
        took: Duration,
        big_wal: bool,
        mut read: impl FnMut(&mut Base, &str, &mut Room) -> Result<Messages, Failure>,
    ) {
        let start = Instant::now();
        let rests = self.tried.is_some_and(|(at, failed)| {
            let pause = if big_wal { AGAIN_BIG_MS } else if failed { AGAIN_MS } else { 0 };
            (at..at + pause).contains(&now)
        });
        let mut left: Vec<usize> = (0..self.list.len()).filter(|at| self.list[*at].is_left(now)).collect();
        if left.is_empty() || rests || start + took * 2 >= until {
            return;
        }
        let term = until.min(start + took + OLD_TIME);
        left.sort_by_key(|at| self.list[*at].fails);
        let got = sqlite::read(path, ALLOWED, term, |base| {
            let (mut got, mut room) = (Vec::new(), OLD_ROOM);
            for &at in &left {
                // each one has room for all it can take, so how much is read of it does not go by the others
                if room.latest < MAX_ROW || room.others < MAX_CHAT || Instant::now() >= term {
                    break;
                }
                let read = read(base, &self.list[at].chat.id, &mut room);
                if read.is_err() && !got.is_empty() && Instant::now() >= term {
                    // the others took its time
                    break;
                }
                got.push((at, read));
            }
            Ok(got)
        });
        self.tried = Some((now, got.is_err()));
        for (at, read) in got.map(|(got, _)| got).unwrap_or_default() {
            let old = &mut self.list[at];
            match read {
                Ok((messages, cut, _)) => (old.chat.messages, old.chat.cut, old.read) = (messages, cut, true),
                Err(failure) => old.fail(failure, now),
            }
        }
    }
}

impl Old {
    /// Whether it has to be read now.
    fn is_left(&self, now: i64) -> bool {
        let rests = self.fails == MAX_FAILS && (self.failed..self.failed + REST_MS).contains(&now);
        !self.read && self.faults < MAX_FAILS && !rests
    }

    fn fail(&mut self, failure: Failure, now: i64) {
        let passes = matches!(failure, Failure::Slow | Failure::Busy | Failure::Io);
        self.fails = MAX_FAILS.min(self.fails + 1);
        self.faults += u8::from(!passes);
        self.failed = now;
    }
}

/// The sessions with something new since `since`, the ones without it that nobody launched, and whether there may be more
/// subagents.
fn lately(base: &mut Base, since: i64, limit: i64) -> Result<(Vec<Chat>, Vec<Chat>, bool), Failure> {
    let listed = base.scan(LISTED, (MAX_READ as i64,), chat)?;
    let (none, all) = (listed.is_empty(), listed.len() < MAX_READ);
    let right = |chat: &Chat| HOURS.contains(&chat.created) && HOURS.contains(&chat.updated);
    let listed: Vec<_> = listed.into_iter().flatten().filter(right).collect();
    if listed.is_empty() && !none {
        // this base writes the hours in another way
        return Err(Failure::Unknown);
    }
    let (inside, outside): (Vec<_>, Vec<_>) = listed.into_iter().partition(|chat| (since..=limit).contains(&chat.updated));
    let (children, mut chats): (Vec<_>, Vec<_>) = inside.into_iter().partition(|chat| chat.parent.is_some());
    // if nothing older was listed, there may be more after the last one
    let fewer = children.len() > MAX_CHILDREN || !all && outside.iter().all(|chat| chat.updated > limit);
    chats.truncate(MAX_SESSIONS);
    chats.extend(children.into_iter().take(MAX_CHILDREN));
    // the ones whose own hour is old, or wrong
    let mut old = Vec::new();
    for (n, chat) in outside.into_iter().enumerate() {
        if n < MAX_SESSIONS && !base.rows(SIGN, (&chat.id, since, limit, MAX_PARTS as i64), |_| ())?.is_empty() {
            chats.push(chat);
        } else if chat.parent.is_none() {
            old.push(chat);
        }
    }
    Ok((chats, old, fewer))
}

fn chat(row: Row<'_>) -> Option<Chat> {
    let count = |at| u64::try_from(row.int(at).unwrap_or(0)).unwrap_or(0);
    let text = |at| row.text(at).map(str::to_owned);
    Some(Chat {
        id: text(0)?,
        parent: text(1),
        directory: text(2),
        agent: text(3),
        created: row.int(4)?,
        updated: row.int(5)?,
        archived: row.int(6).is_some(),
        totals: consumed([7, 8, 9, 10, 11].map(count)),
        messages: Vec::new(),
        parts: Vec::new(),
        changed: Vec::new(),
        cut: false,
        fewer: false,
    })
}

/// What went in, came out, was thought, and was read from and written to the cache. What goes in has none of the cache.
fn consumed([input, output, reasoning, cache_read, cache_write]: [u64; 5]) -> Tokens {
    Tokens { input, output: output.saturating_add(reasoning), cache_read, cache_write, ..Tokens::default() }
}

/// The fields that a query named, in its order.
struct Fields(Vec<Value>);

impl Fields {
    fn of(row: &Row<'_>, at: usize) -> Option<Self> {
        serde_json::from_str(row.text(at)?).ok().map(Self)
    }

    fn text(&self, at: usize) -> Option<&str> {
        self.0.get(at)?.as_str()
    }

    /// A text that is kept, if it is not too long to be a name.
    fn name(&self, at: usize) -> Option<&str> {
        self.text(at).filter(|name| name.len() <= MAX_NAME)
    }

    /// A number without a sign: an hour or a count.
    fn number(&self, at: usize) -> Option<u64> {
        let value = self.0.get(at)?;
        // a float that does not fit stays at the edge
        value.as_u64().or_else(|| value.as_f64().filter(|value| *value >= 0.0).map(|value| value as u64))
    }

    fn hour(&self, at: usize) -> Option<i64> {
        self.number(at).map(|at| i64::try_from(at).unwrap_or(i64::MAX))
    }
}

impl Seen {
    fn known(self) -> Option<Message> {
        match self {
            Self::Known(message) => Some(message),
            _ => None,
        }
    }
}

fn message(row: Row<'_>) -> Seen {
    if row.int(3) == Some(0) {
        return Seen::Big;
    }
    known_message(&row).map_or(Seen::Odd, Seen::Known)
}

fn known_message(row: &Row<'_>) -> Option<Message> {
    let fields = Fields::of(row, 4)?;
    let user = match fields.text(0)? {
        "user" => true,
        "assistant" => false,
        _ => return None,
    };
    let completed = fields.hour(6);
    let end = match (completed, fields.text(5), fields.text(4)) {
        _ if user => End::Open,
        (None, ..) => End::Open,
        (_, Some("MessageAbortedError"), _) => End::Aborted,
        (_, Some(_), _) => End::Failed,
        (_, None, Some("tool-calls" | "unknown")) => End::Open,
        _ => End::Done,
    };
    Some(Message {
        id: row.text(0)?.to_owned(),
        at: row.int(1)?,
        updated: row.int(2)?,
        user,
        agent: fields.name(3).map(str::to_owned),
        named: fields.0.get(1).is_some_and(|name| !name.is_null()),
        model: fields.text(1).and_then(clean_model),
        via: fields.text(2).and_then(clean_model_via),
        tokens: consumed([7, 8, 9, 10, 11].map(|at| fields.number(at).unwrap_or(0))),
        completed,
        end,
    })
}

fn part(row: Row<'_>) -> Option<Part> {
    let fields = Fields::of(&row, 2)?;
    let running = fields.text(0) == Some("tool") && matches!(fields.text(2), Some("running" | "pending"));
    Some(Part {
        id: row.text(0)?.to_owned(),
        at: row.int(1)?,
        start: fields.hour(3),
        end: fields.hour(4),
        running: running.then(|| fields.name(1).unwrap_or_default().to_owned()),
    })
}

// ---- what it means ---------------------------------------------------------------

impl Message {
    fn is_open(&self) -> bool {
        self.end == End::Open
    }

    /// A model answered. One that failed at once has no answer of anybody.
    fn is_answer(&self) -> bool {
        !self.user && (matches!(self.end, End::Open | End::Done) || self.tokens.output > 0)
    }

    fn hours(&self) -> impl Iterator<Item = i64> {
        [self.at, self.updated].into_iter().chain(self.completed)
    }
}

impl Chat {
    /// It has messages and none could be read: nothing is said of it.
    fn unread(&self) -> bool {
        self.cut && self.messages.is_empty()
    }

    /// A session begins with a message of the user, which may be before the ones that were read.
    fn is_shown(&self) -> bool {
        !self.archived && !self.unread() && (self.cut || self.messages.iter().any(|message| message.user))
    }

    /// As it is offered for the way of its task, if a model answered in it.
    fn past(&self, limit: i64) -> Option<Past> {
        if self.parent.is_some() || !self.is_shown() {
            return None;
        }
        let folder = Folder::new(self.directory.as_deref()?)?;
        let answers = || self.messages.iter().filter(|message| message.is_answer());
        let worked_at = newest(answers().flat_map(|answer| [answer.at].into_iter().chain(answer.completed)), limit)?;
        let model = answers().rfind(|answer| answer.named).and_then(|last| last.model.clone());
        Some(past(tool(), &self.id, folder, self.created, worked_at, model))
    }

    /// Its last message, as far as the hours are right.
    fn last(&self, limit: i64) -> Option<&Message> {
        self.messages.iter().rev().find(|message| message.at <= limit)
    }

    fn sum(&self) -> Tokens {
        self.messages.iter().fold(Tokens::default(), |sum, message| Tokens {
            input: sum.input.saturating_add(message.tokens.input),
            output: sum.output.saturating_add(message.tokens.output),
            cache_read: sum.cache_read.saturating_add(message.tokens.cache_read),
            cache_write: sum.cache_write.saturating_add(message.tokens.cache_write),
            ..sum
        })
    }

    /// Whether its own totals have at least what its messages say. The ones of an older OpenCode are zero.
    fn says_all(&self) -> bool {
        let (says, sum) = (&self.totals, self.sum());
        says.counted_tenths() > 0
            && says.input >= sum.input
            && says.output >= sum.output
            && says.cache_read >= sum.cache_read
            && says.cache_write >= sum.cache_write
    }

    fn tokens(&self) -> Tokens {
        let says = self.says_all();
        let total = if says { self.totals } else { self.sum() };
        let asked = |tokens: Tokens| tokens.input.saturating_add(tokens.cache_read).saturating_add(tokens.cache_write);
        let context = self.messages.iter().rev().map(|message| asked(message.tokens)).find(|asked| *asked > 0);
        // OpenCode writes zeros until it has a count, so nothing counted is no data and not a whole zero
        let partial = self.cut && !says || total.counted_tenths() == 0;
        Tokens { context: context.unwrap_or(0), partial, ..total }
    }

    /// When something of it happened for the last time. Its own hour also changes with its name, so it only counts
    /// without any other.
    fn active(&self, limit: i64) -> i64 {
        let parts = self.parts.iter().flat_map(|part| [part.start, part.end]).flatten().chain(self.changed.iter().copied());
        newest(self.messages.iter().flat_map(Message::hours).chain(parts), limit)
            .or_else(|| newest([self.updated, self.created], limit))
            .unwrap_or(self.created)
    }

    /// Its turn is open and gave a sign not long ago. That it is alive is not known yet.
    fn at_work(&self, now: i64, limit: i64) -> bool {
        let sign = newest([self.active(limit), self.updated], limit);
        self.last(limit).is_some_and(Message::is_open) && sign.is_some_and(|sign| now.saturating_sub(sign) < QUIET_MS)
    }

    /// What it does while its turn is open, with which tool, and since when. Of many tools at once, the one that began
    /// last, and of these the last part.
    fn doing(&self, limit: i64) -> (Activity, Option<String>, i64) {
        let running = self.parts.iter().filter_map(|part| Some((part.start.unwrap_or(part.at), part.running.as_ref()?)));
        if let Some((since, tool)) = running.max_by_key(|(since, _)| *since) {
            return (activity(tool), Some(tool.clone()), since);
        }
        let since = self.parts.iter().filter_map(|part| part.end).chain(self.last(limit).map(|last| last.at));
        (Activity::Thinking, None, newest(since, limit).unwrap_or(self.created))
    }

    /// When it finished, if it did.
    fn finished(&self, limit: i64) -> Option<i64> {
        let last = self.last(limit).filter(|last| !last.is_open())?;
        newest([last.at].into_iter().chain(last.completed), limit)
    }

    /// Its last answer was cut or failed: it ended, and it did not finish what it was asked.
    fn broke(&self, limit: i64) -> bool {
        self.last(limit).is_some_and(|last| matches!(last.end, End::Aborted | End::Failed))
    }

    fn view(&self, main: bool, now: i64, limit: i64, cfg: &Config, live: bool) -> AgentView {
        let answers = || self.messages.iter().rev().filter(|message| !message.user);
        let kind = self.agent.as_deref().or_else(|| answers().find_map(|message| message.agent.as_deref())).map(own_name);
        let (id, role) = if main { ("main", role_for(None, true)) } else { (self.id.as_str(), role(kind)) };
        let mut view = agent(id, role, self.created, self.active(limit));
        view.tokens = self.tokens();
        view.counted_tenths = view.tokens.counted_tenths();
        if let Some(last) = answers().find(|message| message.named) {
            view.model.clone_from(&last.model);
            view.model_via.clone_from(&last.via);
        }
        if live {
            (view.activity, view.tool_name, view.activity_since) = self.doing(limit);
        } else if let Some(at) = self.finished(limit) {
            // like the Main of Claude: a while after its turn it only sleeps, and when it ended does not change
            let asleep = now.saturating_sub(at) >= i64::from(cfg.sleep_after_seconds) * 1_000;
            view.activity = match (main, asleep) {
                (false, _) if self.broke(limit) => Activity::Sleeping,
                (false, _) => Activity::Done,
                (true, false) => Activity::Waiting,
                (true, true) => Activity::Sleeping,
            };
            view.activity_since = at;
            view.cut_at = (!main && self.broke(limit)).then_some(at);
        } else {
            // cut before its end: it waits for nobody
            view.activity = Activity::Sleeping;
        }
        view
    }

    fn turns(&self, limit: i64) -> Turns {
        let mut turns = Turns::default();
        if self.cut {
            turns.set_partial();
        }
        let mut before = None;
        for message in &self.messages {
            let Some(at) = newest([message.at].into_iter().chain(before), limit) else { continue };
            before = Some(at);
            if message.user {
                turns.ask(at);
                continue;
            }
            let end = newest([at].into_iter().chain(message.completed), limit).unwrap_or(at);
            before = Some(end);
            if message.is_answer() {
                turns.answer(at, message.model.as_deref());
                turns.touch(end);
            }
            match message.end {
                End::Open => {}
                End::Done => turns.end(),
                End::Aborted => turns.interrupt(end),
                End::Failed => turns.cut(),
            }
        }
        turns
    }
}

/// Its own agent for anything is the one that the catalog calls `general-purpose`. In another tool nothing says that
/// `general` is one of ours, so it is told here.
fn own_name(name: &str) -> &str {
    if name == "general" { "general-purpose" } else { name }
}

/// What an agent does with each tool. One that is not here has no name on screen either.
fn activity(tool: &str) -> Activity {
    match tool {
        "bash" => Activity::Running,
        "edit" | "write" | "patch" | "apply_patch" => Activity::Writing,
        "read" | "glob" | "grep" | "list" | "codesearch" | "lsp" => Activity::Reading,
        "webfetch" | "websearch" => Activity::Browsing,
        "task" => Activity::Delegating,
        "todowrite" | "todoread" => Activity::Planning,
        _ => Activity::Tool,
    }
}

/// The session each one belongs to: the first one up that has no parent. It can also be one that is not in the base,
/// or the first by id of a loop.
fn top<'a>(chat: &'a Chat, by_id: &HashMap<&str, &'a Chat>) -> &'a str {
    let mut seen = HashSet::new();
    let mut at = chat;
    while seen.insert(at.id.as_str()) {
        let Some(parent) = &at.parent else { return &at.id };
        let Some(above) = by_id.get(parent.as_str()) else { return parent };
        at = above;
    }
    let (first, mut least) = (at, at.id.as_str());
    while let Some(above) = at.parent.as_deref().and_then(|parent| by_id.get(parent)) {
        at = above;
        if at.id == first.id {
            break;
        }
        least = least.min(&at.id);
    }
    least
}

fn views(chats: &[Chat], now: i64, limit: i64, cfg: &Config, has_wal: bool) -> Given {
    let by_id: HashMap<&str, &Chat> = chats.iter().map(|chat| (chat.id.as_str(), chat)).collect();
    // Who works. Whoever waits for one that works is not quiet: its own rows do not change until that one ends.
    let mut live = HashSet::new();
    for chat in chats.iter().filter(|chat| has_wal && chat.at_work(now, limit)) {
        let mut at = Some(chat);
        while let Some(one) = at.filter(|one| one.last(limit).is_some_and(Message::is_open) && live.insert(one.id.as_str())) {
            at = one.parent.as_deref().and_then(|parent| by_id.get(parent)).copied();
        }
    }
    let mut groups: BTreeMap<&str, Vec<&Chat>> = BTreeMap::new();
    for chat in chats {
        groups.entry(top(chat, &by_id)).or_default().push(chat);
    }
    let mut given = Given { sessions: Vec::new(), more: Vec::new(), past: None };
    for (native, group) in groups {
        // without it nobody knows who launched the others: its place stays empty and they say so
        let main = by_id.get(native).copied().filter(|chat| chat.parent.is_none());
        let shown = match main {
            Some(main) => main.is_shown(),
            None => group.iter().any(|chat| !chat.messages.is_empty()),
        };
        if !shown {
            continue;
        }
        let agents = group.iter().filter(|chat| !chat.unread()).map(|chat| {
            let is_main = chat.parent.is_none();
            let mut view = chat.view(is_main, now, limit, cfg, live.contains(chat.id.as_str()));
            if let Some(parent) = &chat.parent {
                view.parent_id = Some(if main.is_some_and(|main| main.id == *parent) { "main".into() } else { parent.clone() });
            }
            view
        });
        let mut view = session(tool(), native, agents.collect());
        view.tokens_partial = group.iter().any(|chat| chat.fewer || chat.unread());
        // it does not say how much fits, so it is a number alone, as in Codex
        view.context = main.map(|main| main.tokens().context).filter(|used| *used > 0).map(|used_tokens| ContextView {
            used_tokens,
            limit_tokens: None,
            percent: None,
            level: None,
        });
        let done = view.agents.iter().filter(|agent| agent.activity == Activity::Done).map(|agent| agent.activity_since);
        let since = main.and_then(|main| main.finished(limit)).map(|at| done.fold(at, i64::max));
        if let Some(since) = since.filter(|since| {
            view.status != SessionStatus::Working && now.saturating_sub(*since) < cfg.finished_max_ms()
        }) {
            view.status = SessionStatus::Waiting;
            view.wait = Some(WaitInfo { reason: WaitReason::Finished, since });
        }
        let turns = main.map(|main| {
            let mut turns = main.turns(limit);
            let children = group.iter().filter(|chat| chat.parent.is_some() && !chat.unread());
            if let Some(at) = newest(children.map(|chat| chat.active(limit)), limit) {
                turns.work(at);
            }
            // nobody has it, or it was cut: an open turn would keep the task from whoever works now
            if !live.contains(main.id.as_str()) {
                turns.cut();
            }
            turns
        });
        let folder = main.or(group.first().copied()).and_then(|chat| chat.directory.clone());
        given.sessions.push(view);
        given.more.push((turns, folder));
    }
    given
}

/// Permits and questions that wait are only in its memory, so it does not inform them.
fn tool() -> ToolView {
    use Informs::*;
    ToolView::new(TOOL_ID, LABEL, &[Status, Subagents, Tokens, Model, ModelVia])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// By the sizes alone. The latest one has its own room, so what others took does not hide it.
    #[test]
    fn what_is_read_goes_by_its_size() {
        const KB: i64 = 1 << 10;
        let mut room = Room { latest: 3_000 * KB, others: 6_000 * KB };
        assert_eq!(room.take(&[]), 0);
        // 4 MB and the latest one; one that is over the limit of a row costs nothing
        assert_eq!(room.take(&[1_000 * KB; 9]), 5);
        assert_eq!(room.take(&[9_000 * KB, 1_000 * KB, 9_000 * KB, 1_000 * KB, 9_000 * KB]), 5);
        // the others have 1000 KB left between all of them, and a small one costs 4 KB
        assert_eq!(room.take(&[10; 1_500]), 251);
        assert_eq!(room.take(&[10, 10]), 1);
        assert_eq!(room.take(&[1_000 * KB]), 0);
        assert_eq!(room.take(&[900 * KB, 10]), 1);
        // the biggest rows of the most sessions: 128 MB in all
        let mut room = ROOM;
        assert_eq!((0..MAX_READ).map(|_| room.take(&[MAX_ROW; MAX_PARTS])).sum::<usize>(), 128);
    }

    /// A base with nothing but this in its tables, in a folder of its own.
    fn invented(rows: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("invented.db");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("pragma synchronous = off").unwrap();
        for (table, columns) in ALLOWED.iter().filter(|(table, _)| *table != "sqlite_master") {
            conn.execute_batch(&format!("create table {table} ({})", columns.join(", "))).unwrap();
        }
        conn.execute_batch(rows).unwrap();
        conn.close().unwrap();
        (dir, path)
    }

    /// Asks an invented base that has the tables and nothing that says that an id is only once. The term begins once the
    /// base is there, however long the disk takes to make it, and `work` is told which one it is.
    fn ask<T>(rows: &str, mut work: impl FnMut(&mut Base, Instant) -> Result<T, Failure>) -> T {
        let (_dir, path) = invented(rows);
        let until = Instant::now() + std::time::Duration::from_secs(60);
        sqlite::read(&path, ALLOWED, until, |base| work(base, until)).unwrap().0
    }

    /// It goes over the whole table, which can have thousands of them.
    #[test]
    fn the_list_of_sessions_has_all_the_time_of_the_read() {
        let (given, until) = ask("", |base, until| {
            lately(base, 0, 1)?;
            Ok((base.given.last().copied(), until))
        });
        assert_eq!(given, Some(until));
    }

    #[test]
    fn parts_with_the_same_id_are_no_more_than_the_ones_that_fit() {
        let rows = "insert into part (id, message_id, time_created, data) values
            ('prt_1', 'msg_1', 1, '{}'), ('prt_2', 'msg_1', 2, '{}'), ('prt_2', 'msg_1', 3, '{}'), ('prt_2', 'msg_1', 4, '{}'),
            ('prt_1', 'msg_2', 5, '{}'), ('prt_2', 'msg_2', 6, '{}')";
        for most in 0..=6 {
            let parts = ask(rows, |base, _| base.rows(PARTS, ("msg_1", most), part));
            let mut hours: Vec<_> = parts.into_iter().map(|part| part.unwrap().at).collect();
            hours.sort_unstable();
            assert_eq!(hours.len() as i64, most.min(4), "{hours:?}");
            // none is of the other message, and the last ones go first
            assert!(if most > 3 { hours == [1, 2, 3, 4] } else { hours.iter().all(|at| (2..=4).contains(at)) }, "{hours:?}");
        }
    }

    fn listed(id: &str, updated: i64) -> Chat {
        let (parent, directory, agent) = (None, None, None);
        Chat {
            id: id.into(), parent, directory, agent, created: updated, updated, archived: false, totals: Tokens::default(),
            messages: Vec::new(), parts: Vec::new(), changed: Vec::new(), cut: false, fewer: false,
        }
    }

    /// They only have what the others left, and nothing that happens to them is a failure of the read.
    #[test]
    fn the_ones_of_before_wait_for_their_time() {
        const NOW: i64 = 1_797_978_753_000;
        const AMPLE: Duration = Duration::from_secs(60);
        let (_dir, path) = invented("insert into message (id, session_id, time_created, time_updated, data) values
            ('msg_1', 'ses_1', 1, 1, '{\"role\":\"user\"}')");
        let mut older = Older::default();
        older.follow(vec![listed("ses_1", NOW), listed("ses_ahead", NOW + 1), listed("ses_late", NOW - PAST_AGE_MS - 1)], NOW, NOW);
        assert_eq!(older.list.len(), 1);
        let count = |older: &Older| older.list[0].chat.messages.len();
        let read = |older: &mut Older, path: &Path, now, until, took| older.read(path, now, until, took, false, latest);
        // the time is over, or opening the base again could take what is left
        read(&mut older, &path, NOW, Instant::now(), Duration::ZERO);
        read(&mut older, &path, NOW, Instant::now() + AMPLE, AMPLE / 2);
        assert_eq!((older.is_whole(), count(&older), older.tried), (false, 0, None));
        // a base that cannot be read is not asked each time
        let other = path.with_file_name("other.db");
        read(&mut older, &other, NOW, Instant::now() + AMPLE, Duration::ZERO);
        assert_eq!((older.is_whole(), older.tried), (false, Some((NOW, true))));
        read(&mut older, &path, NOW + AGAIN_MS - 1, Instant::now() + AMPLE, Duration::ZERO);
        assert!(!older.is_whole());
        read(&mut older, &path, NOW + AGAIN_MS, Instant::now() + AMPLE, Duration::ZERO);
        assert_eq!((older.is_whole(), count(&older), older.tried), (true, 1, Some((NOW + AGAIN_MS, false))));
        // the same row again, and one that changed
        older.follow(vec![listed("ses_1", NOW)], NOW, NOW);
        assert_eq!((older.is_whole(), count(&older)), (true, 1));
        older.follow(vec![listed("ses_1", NOW - 1)], NOW, NOW);
        assert_eq!((older.is_whole(), count(&older)), (false, 0));
    }

    /// As the reader does it.
    fn latest(base: &mut Base, id: &str, room: &mut Room) -> Result<Messages, Failure> {
        messages(base, id, MAX_OLD_MESSAGES, room)
    }

    /// `ses_1` fails and `ses_2` does not. What passes is tried again later, and what does not, never.
    #[test]
    fn one_that_failed_for_something_that_passes_is_tried_again() {
        const NOW: i64 = 1_797_978_753_000;
        let (_dir, path) = invented("");
        for failure in [Failure::Slow, Failure::Busy, Failure::Io, Failure::Damaged, Failure::Unknown] {
            let mut older = Older::default();
            older.follow(vec![listed("ses_1", NOW), listed("ses_2", NOW)], NOW, NOW);
            // which ones were asked for at that hour, and whether they are waited for
            let mut turn = |now: i64, well: bool| {
                let mut asked = Vec::new();
                older.read(&path, now, Instant::now() + Duration::from_secs(60), Duration::ZERO, false, |_, id, _| {
                    asked.push(id.to_owned());
                    if id == "ses_1" && !well { Err(failure) } else { Ok((Vec::new(), false, false)) }
                });
                (asked.join(" "), older.is_whole(), older.list[0].read)
            };
            assert_eq!(turn(NOW, false), ("ses_1 ses_2".into(), false, false));
            assert_eq!(turn(NOW + 1, false), ("ses_1".into(), false, false));
            assert_eq!(turn(NOW + 2, false), ("ses_1".into(), true, false));
            let nobody = || (String::new(), true, false);
            assert_eq!(turn(NOW + 2 + REST_MS - 1, true), nobody());
            let passes = !matches!(failure, Failure::Damaged | Failure::Unknown);
            // it fails again, and nobody waits for it
            let again = if passes { ("ses_1".into(), true, false) } else { nobody() };
            assert_eq!(turn(NOW + 2 + REST_MS, false), again);
            assert_eq!(turn(NOW + 2 + 2 * REST_MS - 1, true), nobody());
            let well = if passes { ("ses_1".into(), true, true) } else { nobody() };
            assert_eq!(turn(NOW + 2 + 2 * REST_MS, true), well);
            assert_eq!(turn(NOW + 2 + 9 * REST_MS, true), (String::new(), true, passes));
        }
    }

    /// Each time it is opened SQLite goes over all of it.
    #[test]
    fn a_base_with_a_big_wal_is_not_opened_again_so_soon() {
        const NOW: i64 = 1_797_978_753_000;
        let (_dir, path) = invented("");
        for big_wal in [true, false] {
            let mut older = Older::default();
            older.follow(vec![listed("ses_1", NOW)], NOW, NOW);
            let mut asks = |now: i64| {
                let mut asked = false;
                older.read(&path, now, Instant::now() + Duration::from_secs(60), Duration::ZERO, big_wal, |_, _, _| {
                    asked = true;
                    Err(Failure::Slow)
                });
                asked
            };
            assert_eq!([NOW, NOW + AGAIN_BIG_MS - 1, NOW + AGAIN_BIG_MS].map(&mut asks), [true, !big_wal, true]);
        }
    }

    /// The variables are given: the ones of this computer are not looked at.
    #[test]
    fn its_base_is_where_the_variables_say() {
        let root = if cfg!(windows) { r"C:\inventado" } else { "/inventado" };
        let at = |name: &str| Some(PathBuf::from(root).join(name).into_os_string());
        let under = |name: &str| Some(PathBuf::from(root).join(name).join("opencode").join("opencode.db"));
        assert_eq!(base_path(at("own.db"), at("data"), at("home")), at("own.db").map(PathBuf::from));
        assert_eq!(base_path(None, at("data"), at("home")), under("data"));
        let home = PathBuf::from("home").join(".local").join("share");
        assert_eq!(base_path(None, None, at("home")), under(home.to_str().unwrap()));
        // one that is not a full path, or is empty, says nothing
        for own in ["", ":memory:", "own.db"] {
            assert_eq!(base_path(Some(own.into()), Some("".into()), at("home")), under(home.to_str().unwrap()), "{own}");
        }
        assert_eq!(base_path(None, Some("data".into()), at("home")), None);
        assert_eq!(base_path(None, None, None), None);
    }
}
