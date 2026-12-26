//! The desktop app of Antigravity (docs/plan/mas-ias-antigravity.md). It keeps the list of its talks in one SQLite base,
//! that says their folder, who launched them and whether they run; the steps of each talk in a base of its own, that says
//! how each one is; and its lines in a file that only grows, with the hours, the turns, the model, the tokens and the
//! names of the tools. All of them have the text of the talks too: only the columns and the fields named here leave them.
//! They are read one after the other while Antigravity writes, so they may not agree for a moment (`state`).
use super::sqlite::{self, Allowed, Files, Row};
use super::{agent, gone_ms, newest, past, role, session, Failure, Found, Reader};
use crate::line::parse_ts;
use crate::model::{Activity, AgentView, SessionStatus, SessionView, Tokens, WaitInfo, WaitReason};
use crate::place::{elsewhere, Folder, Past, Trace, Turns};
use crate::roles::role_for;
use crate::tool::{clean_model, Informs, ToolView};
use crate::Config;
use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{File, Metadata, OpenOptions};
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

/// Id of the tool, the prefix of its session ids.
pub const TOOL_ID: &str = "antigravity";
const LABEL: &str = "Antigravity";

/// How often its files are looked at. Each one is read only if it changed.
const LOOK_MS: i64 = 2_000;
/// The base is read after this long even if its files look the same.
const AGAIN_MS: i64 = 15_000;
/// The same when that takes long.
const AGAIN_BIG_MS: i64 = 2 * 60_000;
/// What a file of a talk said is kept for this long while it cannot be read.
const HELD_MS: u64 = 60_000;
/// The time that a base of steps has: a few milliseconds are enough for a good one, and the others need the rest.
const SHARE: Duration = Duration::from_secs(1);
/// The time of a read that goes in bases of steps that give nothing. A busy one takes a tenth of a second.
const WASTE: Duration = Duration::from_secs(2);
/// One that was slow is left alone for this long, so it does not hold up the others each time.
const SLOW_MS: u64 = 30_000;
/// A message is written about a second before its talk is said to run. For this long after a sign, one that is said to be
/// at rest and has something to do is beginning.
const BEGINS_MS: i64 = 10_000;
/// Without a sign for this long, one that is said to run was cut: Antigravity ended before it could write it down.
const QUIET_MS: i64 = 10 * 60_000;
/// The talks that are listed, and the latest ones, with their subagents, whose files are read.
const MAX_LISTED: usize = 512;
const MAX_SESSIONS: usize = 64;
/// The steps of a talk that are looked at, the latest ones, and the tools of one answer.
const MAX_LAST: usize = 64;
/// The bytes of a transcript that are read, from its end, and the ones of all of them.
const MAX_FILE: u64 = 4 << 20;
const ROOM: u64 = 64 << 20;
const MAX_LINE: usize = 1 << 20;
/// The bytes that are read between two looks at the clock.
const CHUNK: u64 = 256 << 10;
/// The lines of a transcript that are kept, the newest ones. A real one has some 1.3 KB, so a real talk gets to
/// `MAX_FILE` long before: this is only for tiny lines.
const MAX_STEPS: usize = 8_192;
/// An hour in milliseconds is between these two: 1973 and 5138.
const HOURS: std::ops::RangeInclusive<i64> = 100_000_000_000..=100_000_000_000_000;

const ALLOWED: Allowed = &[(
    "conversation_summaries",
    &[
        "conversation_id", "last_modified_time", "workspace_uris", "status", "killed", "last_user_input_time",
        "parent_conversation_id", "nesting_depth",
    ],
)];
const ALLOWED_STEPS: Allowed = &[("steps", &["idx", "step_type", "status"])];

/// The latest ones, by their own hour. The ones without a right one are at the end, and what is too long is nothing.
const LISTED: &str = "select id, hour, folders, status, killed, asked, child, parent from
    (select case when octet_length(conversation_id) = 36 then conversation_id end as id,
        case when octet_length(last_modified_time) <= 40 then last_modified_time end as hour,
        case when octet_length(workspace_uris) <= 16384 then workspace_uris end as folders,
        case when octet_length(status) <= 64 then status end as status,
        case when octet_length(killed) <= 20 then killed <> 0 end as killed,
        case when octet_length(last_user_input_time) <= 40 then last_user_input_time end as asked,
        not (parent_conversation_id is null or octet_length(parent_conversation_id) = 0)
            and case when octet_length(nesting_depth) <= 20 then nesting_depth > 0 else 0 end as child,
        case when octet_length(parent_conversation_id) = 36 then parent_conversation_id end as parent
        from conversation_summaries)
    order by case when cast(hour as text) between '2000' and '2999' then hour end desc, id limit ?1";
const LAST: &str = "select case when octet_length(idx) <= 20 then idx end,
    case when octet_length(step_type) <= 20 then step_type end, case when octet_length(status) <= 20 then status end
    from steps order by idx desc limit ?1";

/// A row of the list.
enum Seen {
    Known(Talk),
    /// It was just made: for some seconds it has no hour, whatever its status says.
    New,
    /// It is not what this knows.
    Odd,
}

/// A talk of the list. It has no `Debug` on purpose: it has a folder.
struct Talk {
    id: String,
    modified: i64,
    /// When the user wrote for the last time.
    asked: Option<i64>,
    folder: Option<String>,
    /// The one that launched it.
    parent: Option<String>,
    run: Option<Run>,
    killed: bool,
}

/// What the list says that a talk does. Nothing for any other word.
#[derive(Clone, Copy, PartialEq)]
enum Run {
    Idle,
    /// `RUNNING` and `BUSY`.
    Running,
    Canceling,
}

/// The latest steps of a talk.
#[derive(Default)]
struct Steps {
    /// How its base was when it was read. Nothing if it could not be.
    files: Option<Files>,
    /// The latest first. Nothing if they could not be read.
    list: Option<Vec<Mark>>,
    /// Since when they cannot be read again, for a while: `list` is the one of before.
    held: Option<i64>,
    /// How many times in a row its base gave nothing.
    fails: u32,
    /// The last one was because it was slow.
    slow: bool,
    rests: Option<Rest>,
}

/// A base of steps that is left alone.
struct Rest {
    since: i64,
    long: u64,
    /// For its big `-wal`: once it has none, it is over.
    big: bool,
}

/// What the bases of steps with a big `-wal` take from the others.
#[derive(Default)]
struct Bigs {
    /// One took long in this read.
    long: bool,
    /// When a read was lost after that.
    lost: Option<i64>,
}

/// A step of the base. `index` is the same number that its line has in the transcript.
struct Mark {
    index: u32,
    kind: i64,
    status: i64,
}

/// The types of a step that are looked at. Since December every tool has the same one, 132, so none of them is here.
mod kind {
    pub const USER: i64 = 14;
    pub const ANSWER: i64 = 15;
    pub const ERROR: i64 = 17;
    /// The ones that Antigravity adds for itself, also after the end.
    pub const INNER: [i64; 4] = [23, 90, 98, 101];
}

mod status {
    pub const DONE: i64 = 3;
    pub const WAITING: i64 = 9;
    /// Running, generating, waiting.
    pub const NOW: [i64; 3] = [2, 8, WAITING];
    /// These, pending and queued.
    pub const OPEN: [i64; 5] = [1, 2, 8, WAITING, 11];
    /// Canceled, failed, interrupted.
    pub const BROKEN: [i64; 3] = [6, 7, 12];
}

/// What the transcript of a talk says.
#[derive(Default)]
struct Transcript {
    /// In the order they were written.
    steps: Vec<Step>,
    /// Of the latest lines, the ones that are answers. The latest first.
    calls: Vec<Call>,
    /// Something of it was not read.
    cut: bool,
    /// Its last line is still being written: it may have tokens.
    unended: bool,
    /// It has lines that this does not know, and none of a turn.
    odd: bool,
}

/// What is kept of a transcript. It only spares reading the same twice.
struct Kept {
    /// How its file was, or nothing if it has to be tried again.
    stamp: Option<Stamp>,
    transcript: Transcript,
    /// Since when somebody else has its file.
    held: Option<i64>,
}

/// Why there is nothing of a transcript.
#[derive(Debug, PartialEq)]
enum Miss {
    /// It is not there, or it is not a plain file of this computer.
    Gone,
    /// It is there, and somebody else has it or is changing it.
    Held,
    Slow,
}

struct Step {
    at: i64,
    index: Option<u32>,
    kind: Kind,
}

/// What an answer asked for. Its tools are the steps that go after it, in this order.
struct Call {
    index: u32,
    /// When it began, as every hour of a line.
    at: i64,
    /// By their names, and nothing for one that is not in `TOOLS`. Nothing at all if it is not known which ones.
    tools: Option<Vec<Option<&'static str>>>,
}

enum Kind {
    User,
    Answer(Answer),
    /// One that Antigravity writes for itself. It may be there before the message of the user.
    Inner,
    /// Any other thing. Only its hour counts.
    Other,
}

struct Answer {
    /// It has the name of a model, also one that is not kept.
    named: bool,
    model: Option<String>,
    /// What went in without the cache, what came out, and what was read from the cache.
    counts: [Option<u64>; 3],
}

/// The fields of a line that are looked at.
#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type")]
    kind: String,
    created_at: String,
    #[serde(default)]
    step_index: Value,
    #[serde(default)]
    model: Value,
    #[serde(default)]
    input_tokens: Value,
    #[serde(default)]
    output_tokens: Value,
    #[serde(default)]
    cache_read_tokens: Value,
}

/// The same line, only for its tools. What they are asked is private: it is not even named here.
#[derive(Deserialize)]
struct Calls {
    #[serde(default)]
    tool_calls: Option<Vec<Called>>,
}

#[derive(Deserialize)]
struct Called {
    #[serde(default)]
    name: Value,
}

/// Size and hour of a file. Two that are the same had no write in between.
type Stamp = (u64, Option<SystemTime>);

/// What was given the last time, to know if there is something new.
#[derive(PartialEq)]
struct Given {
    sessions: Vec<SessionView>,
    /// In the order of the sessions.
    more: Vec<(Option<Turns>, Option<String>)>,
    /// `Found::past`: of the same files, whatever their hours.
    past: Vec<Past>,
    /// `Found::unread`.
    unread: usize,
}

pub struct Antigravity {
    root: Option<PathBuf>,
    talks: Vec<Talk>,
    /// If there may be more talks, the hour of the last one that was listed.
    oldest: Option<i64>,
    /// How the files of the base were in the last read, and when it was.
    read: Option<(Files, i64)>,
    /// By talk.
    steps: HashMap<String, Steps>,
    bigs: Bigs,
    transcripts: HashMap<String, Kept>,
    given: Option<Given>,
}

impl Antigravity {
    /// The folder of this user. It looks at no disk.
    pub fn local() -> Self {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        Self::at(home.map(|home| home.join(".gemini").join("antigravity")).filter(|root| root.is_absolute()))
    }

    /// The one at `root`, or none.
    pub fn at(root: Option<PathBuf>) -> Self {
        Self { root, talks: Vec::new(), oldest: None, read: None, steps: HashMap::new(), bigs: Bigs::default(), transcripts: HashMap::new(), given: None }
    }

    fn advance(&mut self, now: i64, until: Instant, limit: i64, cfg: &Config) -> Result<Option<Found>, Failure> {
        let root = self.root.as_deref().ok_or(Failure::Absent)?;
        let path = root.join("conversation_summaries.db");
        let files = sqlite::look(&path)?;
        let again = if files.has_big_wal() { AGAIN_BIG_MS } else { AGAIN_MS };
        let same = self.read.is_some_and(|(before, at)| before == files && (at..at + again).contains(&now));
        if !same || self.given.is_none() {
            let (rows, files) = sqlite::read(&path, ALLOWED, until, |base| base.scan(LISTED, (MAX_LISTED as i64,), talk))?;
            let known = |row: &Seen| matches!(row, Seen::Known(talk) if talk.run.is_some());
            if !rows.iter().all(|row| matches!(row, Seen::New)) && !rows.iter().any(known) {
                return Err(Failure::Unknown);
            }
            self.oldest = match rows.last() {
                Some(Seen::Known(last)) if rows.len() == MAX_LISTED => Some(last.modified),
                _ => None,
            };
            self.talks = rows.into_iter().filter_map(Seen::known).collect();
            self.read = Some((files, now));
        }
        let by_id: HashMap<&str, &Talk> = self.talks.iter().map(|talk| (talk.id.as_str(), talk)).collect();
        let latest = latest(&self.talks, &by_id, limit);
        // The steps after the list and before the lines: when an answer ends its line is written in that same moment, so a
        // step that is over has its line, and a talk that is said to be at rest has its last step
        read_steps(&mut self.steps, &mut self.bigs, root, &alive(&latest, &by_id, now, limit, cfg), now, until, marks)?;
        read_changed(&mut self.transcripts, root, &latest, now, until)?;

        let mut given = Given { sessions: Vec::new(), more: Vec::new(), past: Vec::new(), unread: 0 };
        let mut groups: BTreeMap<&str, Vec<One>> = BTreeMap::new();
        // the sessions that miss somebody
        let mut fewer: HashSet<&str> = HashSet::new();
        for talk in &latest {
            let native = top(talk, &by_id);
            let group = groups.entry(native).or_default();
            if let Some(Kept { transcript, .. }) = self.transcripts.get(&talk.id) {
                group.extend(One::of(talk, transcript, self.steps.get(&talk.id), limit));
                if transcript.odd {
                    fewer.insert(native);
                }
                continue;
            }
            fewer.insert(native);
            let recent = |at: i64| now.saturating_sub(at) < gone_ms(cfg);
            given.unread += usize::from(newest([talk.modified], limit).is_some_and(recent));
        }
        let here: HashSet<&str> = latest.iter().map(|talk| talk.id.as_str()).collect();
        fewer.extend(self.talks.iter().filter(|talk| !here.contains(talk.id.as_str())).map(|talk| top(talk, &by_id)));
        for (native, group) in groups {
            // it is there and it is not shown: neither are the ones it launched
            if here.contains(native) && group.iter().all(|one| one.talk.id != native) {
                continue;
            }
            given.past.extend(group.iter().find(|one| one.talk.id == native).and_then(|main| main.past(limit)));
            let Some((mut view, turns)) = view(native, &group, now, limit, cfg) else { continue };
            // the ones that were not listed are older than that one, and nobody is older than who launched it
            view.tokens_partial = fewer.contains(native) || self.oldest.is_some_and(|oldest| view.started_at <= oldest);
            let main = group.iter().find(|one| one.talk.id == native).or(group.first());
            given.sessions.push(view);
            given.more.push((turns, main.and_then(|one| one.talk.folder.clone())));
        }
        if self.given.as_ref() == Some(&given) {
            return Ok(None);
        }
        let (sessions, past) = (given.sessions.clone(), Some(given.past.clone()));
        let mut found = Found { sessions, past, unread: given.unread, ..Found::default() };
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

impl Reader for Antigravity {
    fn tool(&self) -> &'static str {
        TOOL_ID
    }

    fn label(&self) -> &'static str {
        LABEL
    }

    fn read(&mut self, now: i64, until: Instant, limit: i64, cfg: &Config) -> Result<Option<Found>, Failure> {
        let found = self.advance(now, until, limit, cfg);
        self.bigs.end(&found, now);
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

// ---- what is read ----------------------------------------------------------------

impl Seen {
    fn known(self) -> Option<Talk> {
        match self {
            Self::Known(talk) => Some(talk),
            _ => None,
        }
    }
}

fn talk(row: Row<'_>) -> Seen {
    let id = |at| row.text(at).filter(|id| is_uuid(id)).map(str::to_owned);
    let status = row.text(3).unwrap_or_default();
    let parent = id(7);
    // one that another talk launched, and nobody can tell which one
    let lost = row.int(6) == Some(1) && parent.is_none();
    let (Some(own), false) = (id(0), lost) else { return Seen::Odd };
    let Some(modified) = row.text(1).and_then(hour) else {
        let new = row.text(1).is_some_and(|text| text.starts_with("0001-01-01"));
        return if new { Seen::New } else { Seen::Odd };
    };
    Seen::Known(Talk {
        id: own,
        modified,
        asked: row.text(5).and_then(hour),
        folder: row.text(2).and_then(first_folder),
        parent: parent.filter(|_| row.int(6) == Some(1)),
        run: match status.strip_prefix("CASCADE_RUN_STATUS_") {
            Some("IDLE") => Some(Run::Idle),
            Some("RUNNING" | "BUSY") => Some(Run::Running),
            Some("CANCELING") => Some(Run::Canceling),
            _ => None,
        },
        killed: row.int(4) == Some(1),
    })
}

fn mark(row: Row<'_>) -> Option<Mark> {
    Some(Mark { index: u32::try_from(row.int(0)?).ok()?, kind: row.int(1)?, status: row.int(2)? })
}

/// A path is made with it, so it has nothing else. Two that only differ in their case would lead to the same file.
fn is_uuid(id: &str) -> bool {
    let right = |(at, byte): (usize, u8)| match at {
        8 | 13 | 18 | 23 => byte == b'-',
        _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
    };
    id.len() == 36 && id.bytes().enumerate().all(right)
}

/// `2026-08-15 00:37:12.1937618+00:00`, also with `T` and with `Z`. In any other zone it is no data: `parse_ts` does not
/// look at it.
fn hour(text: &str) -> Option<i64> {
    let zoned = text.strip_suffix('Z').or_else(|| text.strip_suffix("+00:00"))?;
    let (whole, fraction) = zoned.split_once('.').unwrap_or((zoned, "0"));
    let shape = whole.bytes().zip(*b"0000-00-00 00:00:00").all(|(byte, like)| match like {
        b'0' => byte.is_ascii_digit(),
        b' ' => matches!(byte, b' ' | b'T'),
        _ => byte == like,
    });
    if whole.len() != 19 || !shape || fraction.is_empty() || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let parts = [(5, "01", "12"), (8, "01", "31"), (11, "00", "23"), (14, "00", "59"), (17, "00", "59")];
    let right = parts.into_iter().all(|(at, least, most)| (least..=most).contains(&&whole[at..at + 2]));
    right.then(|| parse_ts(text)).filter(|at| HOURS.contains(at))
}

/// The first folder of a list of URIs, only when it is on a drive of this computer.
fn first_folder(uris: &str) -> Option<String> {
    let list: Option<Vec<String>> = serde_json::from_str(uris).ok();
    let first = list.as_ref().map_or(Some(uris), |list| list.first().map(String::as_str))?;
    let path = decoded(first.strip_prefix("file:///")?)?;
    let on_drive = matches!(path.as_bytes(), [letter, b':', b'/', ..] if letter.is_ascii_alphabetic());
    let plain = !path.chars().any(char::is_control) && path.split(['/', '\\']).all(|part| part != "..");
    (on_drive && plain).then_some(path)
}

/// Without its `%XX`.
fn decoded(text: &str) -> Option<String> {
    let mut rest = text.bytes();
    let mut bytes = Vec::with_capacity(text.len());
    while let Some(byte) = rest.next() {
        let mut digit = || char::from(rest.next()?).to_digit(16);
        bytes.push(if byte == b'%' { u8::try_from(digit()? * 16 + digit()?).ok()? } else { byte });
    }
    String::from_utf8(bytes).ok()
}

/// The latest talks, each one with the ones above it: what a subagent does is seen in its session. A wrong hour takes the
/// room of nobody.
fn latest<'a>(talks: &'a [Talk], by_id: &HashMap<&str, &'a Talk>, limit: i64) -> Vec<&'a Talk> {
    let mut sorted: Vec<&Talk> = talks.iter().collect();
    sorted.sort_by_key(|talk| Reverse(newest([talk.modified], limit)));
    let (mut ids, mut list) = (HashSet::new(), Vec::new());
    for talk in sorted {
        let mut at = Some(talk);
        while let Some(one) = at.filter(|one| list.len() < MAX_SESSIONS && ids.insert(one.id.as_str())) {
            list.push(one);
            at = above(one, by_id);
        }
    }
    list
}

/// The ones of a session that can be shown, as far as the list says.
fn alive<'a>(talks: &[&'a Talk], by_id: &HashMap<&str, &'a Talk>, now: i64, limit: i64, cfg: &Config) -> Vec<&'a Talk> {
    let recent = |talk: &&&Talk| newest(talk.hours(), limit).is_some_and(|at| now.saturating_sub(at) < gone_ms(cfg));
    let tops: HashSet<&str> = talks.iter().filter(recent).map(|talk| top(talk, by_id)).collect();
    talks.iter().copied().filter(|talk| tops.contains(top(talk, by_id))).collect()
}

fn above<'a>(talk: &Talk, by_id: &HashMap<&str, &'a Talk>) -> Option<&'a Talk> {
    by_id.get(talk.parent.as_deref()?).copied()
}

/// The session a talk belongs to: the first one up that nobody launched. It can also be one that is not in the list, or
/// the first by id of a loop.
fn top<'a>(talk: &'a Talk, by_id: &HashMap<&str, &'a Talk>) -> &'a str {
    let mut seen = HashSet::new();
    let mut at = talk;
    while seen.insert(at.id.as_str()) {
        let Some(parent) = &at.parent else { return &at.id };
        let Some(next) = above(at, by_id) else { return parent };
        at = next;
    }
    let around = std::iter::successors(above(at, by_id), |one| above(one, by_id));
    around.map(|one| one.id.as_str()).take_while(|id| *id != at.id).fold(at.id.as_str(), |least, id| least.min(id))
}

impl Steps {
    /// It cannot be read now: what it said counts for a while.
    fn hold(&mut self, now: i64) {
        if now.abs_diff(*self.held.get_or_insert(now)) >= HELD_MS {
            (self.files, self.list) = (None, None);
        }
    }
}

impl Rest {
    fn goes_on(&self, now: i64, big: bool) -> bool {
        now.abs_diff(self.since) < self.long && (big || !self.big)
    }
}

impl Bigs {
    fn rest(&self, now: i64) -> bool {
        self.lost.is_some_and(|since| now.abs_diff(since) < AGAIN_BIG_MS as u64)
    }

    /// The read ended like this.
    fn end<T>(&mut self, read: &Result<T, Failure>, now: i64) {
        if std::mem::take(&mut self.long) && matches!(read, Err(Failure::Slow)) {
            self.lost = Some(now);
        }
    }
}

/// The latest steps of a base, with how its files were.
fn marks(path: &Path, until: Instant) -> Result<(Vec<Option<Mark>>, Files), Failure> {
    sqlite::read(path, ALLOWED_STEPS, until, |base| base.rows(LAST, (MAX_LAST as i64,), mark))
}

/// Brings the steps of these talks up to date. A base that did not change is not read again: what makes a talk move writes
/// in it. The others follow one policy, so that none of them takes the time of the rest:
/// - The ones that failed the least go first, and the ones with a big `-wal` after the ones that failed once at most.
/// - What is spent in the ones that give nothing, or that take long for that, has a limit in each read. The rest wait for
///   the next one.
/// - One that is slow twice in a row, or takes long for its big `-wal`, rests for half a minute. One that is wrong, for two.
/// - If a read is lost after one with a big `-wal`, all of those rest for two minutes.
/// - Meanwhile what each one said counts for a while.
fn read_steps(
    steps: &mut HashMap<String, Steps>,
    bigs: &mut Bigs,
    root: &Path,
    talks: &[&Talk],
    now: i64,
    until: Instant,
    read: impl Fn(&Path, Instant) -> Result<(Vec<Option<Mark>>, Files), Failure>,
) -> Result<(), Failure> {
    steps.retain(|id, _| talks.iter().any(|talk| talk.id == *id));
    let mut changed = Vec::new();
    for talk in talks {
        if Instant::now() >= until {
            return Err(Failure::Slow);
        }
        let path = root.join("conversations").join(format!("{}.db", talk.id));
        let files = sqlite::look(&path);
        let big = files.is_ok_and(|files| files.has_big_wal());
        let kept = steps.entry(talk.id.clone()).or_default();
        if kept.files.is_some() && kept.files == files.ok() {
            (kept.held, kept.fails, kept.slow) = (None, 0, false);
        } else if kept.rests.as_ref().is_some_and(|rest| rest.goes_on(now, big)) || big && bigs.rest(now) {
            kept.hold(now);
        } else {
            let turn = if big { 1 } else if kept.fails <= 1 { 0 } else { 2 };
            // nobody can hold one that has no `-wal`
            changed.push(((turn, kept.fails, files.is_ok_and(|files| files.has_wal())), big, files, path, *talk));
        }
    }
    changed.sort_by_key(|(order, ..)| *order);
    let mut spent = Duration::ZERO;
    for (_, big, files, path, talk) in changed {
        let start = Instant::now();
        if start >= until {
            return Err(Failure::Slow);
        }
        let kept = steps.entry(talk.id.clone()).or_default();
        if spent >= if big { SHARE } else { WASTE } {
            kept.hold(now);
            continue;
        }
        // going over a big `-wal` cannot be cut
        let got = files.and_then(|_| read(&path, if big { until } else { until.min(start + SHARE) }));
        let got = got.and_then(|(rows, files)| {
            let is_odd = !rows.is_empty() && rows.iter().all(Option::is_none);
            if is_odd { Err(Failure::Unknown) } else { Ok((rows.into_iter().flatten().collect(), files)) }
        });
        let (took, is_over) = (start.elapsed(), Instant::now() >= until);
        let slow = matches!(got, Err(Failure::Slow));
        // the others took the time that it had
        if slow && is_over && !big && until - start < SHARE {
            return Err(Failure::Slow);
        }
        let long = big && (took >= SHARE || is_over);
        if got.is_err() || long {
            spent += took;
        }
        bigs.long |= long;
        let rests = match got {
            Err(Failure::Damaged | Failure::Unknown) => Some(Rest { since: now, long: AGAIN_BIG_MS as u64, big: false }),
            // once can be of the computer, unless it left no time for anybody
            _ if long || slow && (kept.slow || is_over) => Some(Rest { since: now, long: SLOW_MS, big }),
            _ => None,
        };
        let fails = kept.fails + 1;
        match got {
            Ok((list, files)) => *kept = Steps { files: Some(files), list: Some(list), rests, ..Steps::default() },
            Err(Failure::Busy | Failure::Slow | Failure::Io) => {
                (kept.fails, kept.slow, kept.rests) = (fails, slow, rests);
                kept.hold(now);
            }
            Err(_) => *kept = Steps { fails, rests, ..Steps::default() },
        }
    }
    Ok(())
}

/// Brings the transcripts of these talks up to date. Which ones fit goes by their sizes and never by what was read
/// before, so the same files always say the same. But for one that somebody else has for a moment: it goes on saying what
/// it said, for a while.
fn read_changed(
    transcripts: &mut HashMap<String, Kept>,
    root: &Path,
    talks: &[&Talk],
    now: i64,
    until: Instant,
) -> Result<(), Failure> {
    transcripts.retain(|id, _| talks.iter().any(|talk| talk.id == *id));
    let mut room = ROOM;
    for talk in talks {
        if Instant::now() >= until {
            return Err(Failure::Slow);
        }
        let path = root.join("brain").join(&talk.id).join(".system_generated").join("logs").join("transcript.jsonl");
        let Some(stamp) = stamp(&path) else {
            transcripts.remove(&talk.id);
            continue;
        };
        let Some(left) = room.checked_sub(stamp.0.min(MAX_FILE)) else {
            let transcript = Transcript { cut: true, ..Transcript::default() };
            transcripts.insert(talk.id.clone(), Kept { stamp: None, transcript, held: None });
            continue;
        };
        room = left;
        let mut kept = transcripts.get_mut(&talk.id).filter(|kept| kept.stamp.is_some());
        if let Some(same) = kept.as_deref_mut().filter(|kept| kept.stamp == Some(stamp)) {
            same.held = None;
            continue;
        }
        match transcript(&path, until) {
            Ok((stamp, transcript)) => {
                transcripts.insert(talk.id.clone(), Kept { stamp: Some(stamp), transcript, held: None });
            }
            Err(Miss::Slow) => return Err(Failure::Slow),
            Err(Miss::Held) if kept.is_some_and(|kept| now.abs_diff(*kept.held.get_or_insert(now)) < HELD_MS) => {}
            Err(_) => drop(transcripts.remove(&talk.id)),
        }
    }
    let read = || transcripts.values().map(|kept| &kept.transcript);
    if read().any(|one| one.odd) && !read().any(Transcript::known) {
        return Err(Failure::Unknown);
    }
    Ok(())
}

/// How a file is now. It has to be a plain one on a disk of this computer, with no link on its way.
fn stamp(path: &Path) -> Option<Stamp> {
    sqlite::local(path).ok()?;
    std::fs::symlink_metadata(path).ok().as_ref().map(stamp_of)
}

fn stamp_of(meta: &Metadata) -> Stamp {
    (meta.len(), meta.modified().ok())
}

/// Opens a transcript, and says how it is. What is looked at and what is read is this same file, whatever its path leads
/// to later. Its owner can go on writing it, move it and delete it.
fn open(path: &Path) -> Result<(File, Stamp), Miss> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ_WRITE_DELETE: u32 = 0x7;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.share_mode(FILE_SHARE_READ_WRITE_DELETE).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|err| if err.kind() == ErrorKind::NotFound { Miss::Gone } else { Miss::Held })?;
    let meta = file.metadata().map_err(|_| Miss::Held)?;
    // a folder on its way may have become a link before it was opened
    if !meta.is_file() || elsewhere(&meta) || sqlite::local(path).is_err() {
        return Err(Miss::Gone);
    }
    Ok((file, stamp_of(&meta)))
}

/// The last bytes of a file that had `len` when it was opened, up to `MAX_FILE`.
fn end_of(mut file: File, len: u64, until: Instant) -> Result<Vec<u8>, Miss> {
    let size = len.min(MAX_FILE);
    file.seek(SeekFrom::Start(len - size)).map_err(|_| Miss::Held)?;
    let mut rest = file.take(size);
    let mut bytes = Vec::new();
    while rest.limit() > 0 {
        if Instant::now() >= until {
            return Err(Miss::Slow);
        }
        if rest.by_ref().take(CHUNK).read_to_end(&mut bytes).map_err(|_| Miss::Held)? == 0 {
            // it was made shorter
            return Err(Miss::Held);
        }
    }
    Ok(bytes)
}

/// The whole of it, or its end, with how its file was.
fn transcript(path: &Path, until: Instant) -> Result<(Stamp, Transcript), Miss> {
    let (file, stamp) = open(path)?;
    let bytes = end_of(file, stamp.0, until)?;
    let mut all = Transcript { cut: stamp.0 > MAX_FILE, ..Transcript::default() };
    // the first line of an end is only a part of one
    let from = if all.cut { bytes.iter().position(|byte| *byte == b'\n').map_or(bytes.len(), |at| at + 1) } else { 0 };
    let mut left = MAX_STEPS;
    // from the newest one
    for (at, line) in bytes[from..].rsplit(|byte| *byte == b'\n').enumerate() {
        if line.trim_ascii().is_empty() {
            continue;
        }
        if Instant::now() >= until {
            return Err(Miss::Slow);
        }
        if left == 0 {
            all.cut = true;
            break;
        }
        left -= 1;
        let long = line.len() > MAX_LINE;
        // nothing ends this one yet, so it may be only the beginning of one
        if at == 0 && (long || serde_json::from_slice::<IgnoredAny>(line).is_err()) {
            all.unended = true;
            continue;
        }
        let read = if long { None } else { step(line) };
        all.cut |= read.is_none();
        all.odd |= !long && !matches!(read, Some(Step { kind: Kind::Inner, .. }));
        if let Some(Step { at, index: Some(index), kind: Kind::Answer(_) }) = read {
            if left >= MAX_STEPS - MAX_LAST {
                all.calls.push(Call { index, at, tools: tools(line) });
            }
        }
        all.steps.extend(read);
    }
    all.steps.reverse();
    all.odd &= !all.known();
    Ok((stamp, all))
}

fn step(line: &[u8]) -> Option<Step> {
    let line: Line = serde_json::from_slice(line).ok()?;
    let kind = match line.kind.as_str() {
        "USER_INPUT" => Kind::User,
        "PLANNER_RESPONSE" => Kind::Answer(Answer {
            named: !line.model.is_null(),
            model: line.model.as_str().and_then(clean_model),
            counts: [&line.input_tokens, &line.output_tokens, &line.cache_read_tokens].map(Value::as_u64),
        }),
        "CONVERSATION_HISTORY" | "CHECKPOINT" | "SYSTEM_MESSAGE" | "EPHEMERAL_MESSAGE" => Kind::Inner,
        _ => Kind::Other,
    };
    let index = line.step_index.as_u64().and_then(|index| u32::try_from(index).ok());
    Some(Step { at: hour(&line.created_at)?, index, kind })
}

/// The tools of an answer. Nothing if they are not written as this knows.
fn tools(line: &[u8]) -> Option<Vec<Option<&'static str>>> {
    let calls = serde_json::from_slice::<Calls>(line).ok()?.tool_calls.unwrap_or_default();
    let ours = |call: &Called| TOOLS.into_iter().map(|(name, _)| name).find(|name| call.name.as_str() == Some(*name));
    Some(calls.iter().take(MAX_LAST).map(ours).collect())
}

// ---- what it means ---------------------------------------------------------------

impl Talk {
    fn hours(&self) -> impl Iterator<Item = i64> {
        [self.modified].into_iter().chain(self.asked)
    }
}

impl Step {
    fn of_turn(&self) -> bool {
        matches!(self.kind, Kind::User | Kind::Answer(_))
    }
}

impl Transcript {
    fn known(&self) -> bool {
        self.steps.iter().any(Step::of_turn)
    }

    fn answers(&self) -> impl DoubleEndedIterator<Item = &Answer> {
        self.steps.iter().filter_map(|step| match &step.kind {
            Kind::Answer(answer) => Some(answer),
            _ => None,
        })
    }

    fn tokens(&self) -> Tokens {
        let mut total = Tokens { partial: self.cut || self.unended, ..Tokens::default() };
        for answer in self.answers() {
            let [input, output, cache_read] = answer.counts.map(Option::unwrap_or_default);
            total.input = total.input.saturating_add(input);
            total.output = total.output.saturating_add(output);
            total.cache_read = total.cache_read.saturating_add(cache_read);
            total.partial |= answer.counts.contains(&None);
            let asked = input.saturating_add(cache_read);
            total.context = if asked > 0 { asked } else { total.context };
        }
        // nothing counted is no data and not a whole zero
        total.partial |= total.counted_tenths() == 0;
        total
    }

    /// Each request begins a turn. That the one before goes on is not known.
    fn turns(&self, limit: i64) -> Turns {
        let mut turns = Turns::default();
        if self.cut {
            turns.set_partial();
        }
        let mut before = None;
        for step in self.steps.iter().filter(|step| step.of_turn()) {
            let Some(at) = newest([step.at].into_iter().chain(before), limit) else { continue };
            before = Some(at);
            if let Kind::Answer(answer) = &step.kind {
                turns.answer(at, answer.model.as_deref());
            } else {
                turns.cut();
                turns.ask(at);
            }
        }
        turns
    }

    /// The step of its last request or answer.
    fn last(&self) -> Option<u32> {
        self.steps.iter().rev().filter(|step| step.of_turn()).find_map(|step| step.index)
    }

    /// The tool that a step is, if it is one of `TOOLS`, and the hour of the answer that asked for it. It goes by its
    /// place, so nobody knows if any other thing than a tool is between the two.
    fn tool(&self, index: u32, steps: &[Mark]) -> Option<(&'static str, i64)> {
        let call = self.calls.iter().find(|call| call.index < index)?;
        let place = usize::try_from(index - call.index - 1).ok()?;
        let before = steps.iter().filter(|mark| (call.index + 1..index).contains(&mark.index) && mark.is_tool());
        if before.count() != place {
            return None;
        }
        Some(((*call.tools.as_ref()?.get(place)?)?, call.at))
    }
}

/// A talk with all that is known of it.
struct One<'a> {
    talk: &'a Talk,
    said: &'a Transcript,
    steps: Option<&'a Steps>,
    started: i64,
    /// Its last sign: the newest hour that is written of it.
    active: i64,
}

impl<'a> One<'a> {
    /// Nothing for one that is not shown.
    fn of(talk: &'a Talk, said: &'a Transcript, steps: Option<&'a Steps>, limit: i64) -> Option<Self> {
        // a talk begins with a message of the user, which may be before what was read. One that another talk launched has none
        let begun = said.steps.iter().any(|step| talk.parent.is_some() || matches!(step.kind, Kind::User));
        if said.odd || !begun && !said.cut {
            return None;
        }
        let hours = || said.steps.iter().map(|step| step.at).chain(talk.hours());
        Some(Self { talk, said, steps, started: hours().min()?, active: newest(hours(), limit)? })
    }

    /// As it is offered for the way of its task, if a model answered in it. It ended when its leg did while it was shown:
    /// a line has the hour when its step began, and the list the one when the last step ended.
    fn past(&self, limit: i64) -> Option<Past> {
        if self.talk.parent.is_some() {
            return None;
        }
        let folder = Folder::new(self.talk.folder.as_deref()?)?;
        let answers = self.said.steps.iter().filter(|step| matches!(step.kind, Kind::Answer(_)));
        let answered = newest(answers.map(|step| step.at), limit)?;
        let last = self.said.steps.iter().rfind(|step| step.of_turn())?;
        let worked_at = if matches!(last.kind, Kind::Answer(_)) {
            let lines = self.said.steps.iter().filter(|step| !matches!(step.kind, Kind::Inner)).map(|step| step.at);
            let listed = (self.talk.run == Some(Run::Idle)).then_some(self.talk.modified);
            newest(lines.chain(listed), limit)?
        } else {
            answered
        };
        Some(past(tool(), &self.talk.id, folder, self.started, worked_at, self.model()))
    }

    /// The one of its last answer that has a name.
    fn model(&self) -> Option<String> {
        self.said.answers().rfind(|answer| answer.named).and_then(|last| last.model.clone())
    }

    fn view(&self, main: Option<&str>, state: State, now: i64, cfg: &Config) -> AgentView {
        let is_main = self.talk.parent.is_none();
        let (id, role) = if is_main { ("main", role_for(None, true)) } else { (self.talk.id.as_str(), role(None)) };
        let mut view = agent(id, role, self.started, self.active);
        if let Some(parent) = &self.talk.parent {
            view.parent_id = Some(if main == Some(parent.as_str()) { "main".into() } else { parent.clone() });
        }
        view.tokens = self.said.tokens();
        view.counted_tenths = view.tokens.counted_tenths();
        view.model = self.model();
        (view.activity, view.activity_since) = match state {
            State::Working { tool, since } => (tool.map_or(Activity::Thinking, activity), since),
            State::Asking(since) => (Activity::Waiting, since),
            State::Finished(at) if !is_main => (Activity::Done, at),
            // like the Main of Claude: a while after its turn it only sleeps, and when it ended does not change
            State::Finished(at) if now.saturating_sub(at) < i64::from(cfg.sleep_after_seconds) * 1_000 => (Activity::Waiting, at),
            State::Finished(at) | State::Cut(at) => (Activity::Sleeping, at),
            State::Quiet => (Activity::Sleeping, self.active),
        };
        if let State::Working { tool: Some(name), .. } = state {
            view.tool_name = name.map(str::to_owned);
        }
        if let State::Cut(at) = state {
            view.cut_at = (!is_main).then_some(at);
        }
        view
    }
}

/// A session with its subagents, or nothing if it is not shown. Without its main nobody knows who launched the others: its
/// place stays empty and they say so.
fn view(native: &str, group: &[One], now: i64, limit: i64, cfg: &Config) -> Option<(SessionView, Option<Turns>)> {
    let main = group.iter().find(|one| one.talk.id == native && one.talk.parent.is_none());
    let active = group.iter().map(|one| one.active).max()?;
    if now.saturating_sub(active) >= gone_ms(cfg) {
        return None;
    }
    // whoever waits for one that it launched writes nothing meanwhile: a sign of that one is a sign of its own
    let mut signs: HashMap<&str, i64> = HashMap::new();
    let by_id: HashMap<&str, &One> = group.iter().map(|one| (one.talk.id.as_str(), one)).collect();
    for one in group {
        let mut at = Some(one);
        for _ in 0..group.len() {
            let Some(here) = at else { break };
            let sign = signs.entry(&here.talk.id).or_insert(here.active);
            *sign = one.active.max(*sign);
            at = here.talk.parent.as_deref().and_then(|parent| by_id.get(parent)).copied();
        }
    }
    let states: Vec<State> = group.iter().map(|one| state(one, signs[one.talk.id.as_str()], now, limit, cfg)).collect();
    let agents = group.iter().zip(&states).map(|(one, state)| one.view(main.map(|main| main.talk.id.as_str()), *state, now, cfg));
    let mut view = session(tool(), native, agents.collect());
    let own = main.and_then(|main| group.iter().zip(&states).find(|(one, _)| one.talk.id == main.talk.id)).map(|(_, state)| *state);
    let done = view.agents.iter().filter(|agent| agent.activity == Activity::Done).map(|agent| agent.activity_since);
    view.wait = match own {
        Some(State::Asking(since)) => Some(WaitInfo { reason: WaitReason::Question, since }),
        // one that asks something did not finish, and neither did who launched it
        Some(State::Finished(at)) if view.status != SessionStatus::Working && !states.iter().any(State::asks) => {
            let since = done.fold(at, i64::max);
            (now.saturating_sub(since) < cfg.finished_max_ms()).then_some(WaitInfo { reason: WaitReason::Finished, since })
        }
        _ => None,
    };
    if view.wait.is_some() {
        view.status = SessionStatus::Waiting;
    }
    let turns = main.zip(own).map(|(main, state)| {
        let mut turns = main.said.turns(limit);
        let below = group.iter().zip(&states).filter(|(one, _)| one.talk.parent.is_some());
        if let Some(at) = below.map(|(one, state)| state.ended().unwrap_or(one.active)).max() {
            turns.work(at);
        }
        match state {
            State::Working { .. } | State::Asking(_) => {}
            State::Finished(at) => {
                turns.touch(at);
                turns.end();
            }
            // an open turn would keep the task from whoever works now
            State::Cut(at) => {
                turns.touch(at);
                turns.cut();
            }
            State::Quiet => turns.cut(),
        }
        turns
    });
    Some((view, turns))
}

// ---- what it does now ------------------------------------------------------------

/// It never says that it waits for a permission: nobody saw how Antigravity writes that.
const INFORMS: &[Informs] = &[Informs::Status, Informs::Subagents, Informs::Tokens, Informs::Model, Informs::Waits];

fn tool() -> ToolView {
    ToolView::new(TOOL_ID, LABEL, INFORMS)
}

const ASK: &str = "ask_question";
/// The names of its tools that were seen, and what an agent does with each one. Any other is a tool without a name.
const TOOLS: [(&str, Activity); 13] = [
    (ASK, Activity::Tool),
    ("edit_file", Activity::Writing),
    ("generate_image", Activity::Tool),
    ("list_dir", Activity::Reading),
    ("manage_task", Activity::Tool),
    ("read_file", Activity::Reading),
    ("replace_file_content", Activity::Writing),
    ("run_command", Activity::Running),
    ("search_web", Activity::Browsing),
    ("update_focus", Activity::Tool),
    ("view_file", Activity::Reading),
    ("write_file", Activity::Writing),
    ("write_to_file", Activity::Writing),
];

fn activity(tool: Option<&'static str>) -> Activity {
    TOOLS.into_iter().find(|(name, _)| tool == Some(*name)).map_or(Activity::Tool, |(_, activity)| activity)
}

#[derive(Clone, Copy)]
enum State {
    /// With a tool, which may have no name, or without any.
    Working { tool: Option<Option<&'static str>>, since: i64 },
    /// It asked the user something.
    Asking(i64),
    Finished(i64),
    /// Antigravity says that it is at rest, and it did not finish what it was asked.
    Cut(i64),
    /// Nobody knows. It is at rest and asks for nobody.
    Quiet,
}

impl State {
    fn asks(&self) -> bool {
        matches!(self, Self::Asking(_))
    }

    fn ended(&self) -> Option<i64> {
        match self {
            Self::Finished(at) | Self::Cut(at) => Some(*at),
            _ => None,
        }
    }
}

/// The only place that says what a talk does, with the table of the plan. `sign` is its last one, or of the ones it
/// launched. Every hour is one that is written, so none goes with the clock. When it ended is the one of the list: a line
/// has the hour when its step began, and the list the one when the last step ended, which stays when the app is opened.
///
/// The sources may not agree while Antigravity writes. Then a talk is not said to have finished nor to be cut: it is
/// beginning or ending for a few seconds, and after that nobody knows.
fn state(one: &One, sign: i64, now: i64, limit: i64, cfg: &Config) -> State {
    let said = one.said;
    // Antigravity goes on writing lines of its own after the end
    let lines = said.steps.iter().filter(|step| !matches!(step.kind, Kind::Inner));
    let last_line = newest(lines.map(|step| step.at), limit).unwrap_or(one.active);
    // of one that is not at rest, the list does not have it yet
    let listed = newest([one.talk.modified], limit).filter(|_| one.talk.run == Some(Run::Idle));
    let ended = listed.map_or(last_line, |at| at.max(last_line));
    if one.talk.killed || one.talk.run == Some(Run::Canceling) {
        return State::Cut(ended);
    }
    let Some(run) = one.talk.run else { return State::Quiet };
    // after this step there was a request or an answer
    let last_turn = said.last();
    let goes_on = move |index: u32| last_turn.is_some_and(|last| last > index);
    let list = one.steps.and_then(|steps| steps.list.as_deref()).unwrap_or_default();
    let steps = || list.iter().filter(|mark| mark.is_real());
    if run == Run::Running {
        // of its last turn, and not of an answer from before
        let open = || steps().take_while(|mark| mark.kind != kind::USER).filter(move |mark| !goes_on(mark.index));
        let asks = open().filter(|mark| mark.status == status::WAITING).filter_map(|mark| said.tool(mark.index, list));
        let asked = asks.filter(|(name, at)| *name == ASK && *at <= limit).map(|(_, at)| at).min();
        if let Some(since) = asked.filter(|since| now.saturating_sub(*since) < cfg.finished_max_ms()) {
            return State::Asking(since);
        }
        if now.saturating_sub(sign) >= QUIET_MS {
            return State::Quiet;
        }
        // of many tools at once, the last one
        let runs = open().find(|mark| status::NOW.contains(&mark.status));
        let Some(mark) = runs.filter(|mark| mark.is_tool()) else { return State::Working { tool: None, since: last_line } };
        let tool = said.tool(mark.index, list);
        let since = tool.and_then(|(_, at)| newest([at], limit)).unwrap_or(last_line);
        return State::Working { tool: Some(tool.map(|(name, _)| name)), since };
    }
    let Some(last) = steps().next() else { return State::Quiet };
    let begins = now.saturating_sub(one.active) < BEGINS_MS;
    // the steps are the ones of before, or it is the transcript that does not have the last message yet
    let unwritten = last.kind == kind::USER && last_turn.is_none_or(|turn| turn < last.index);
    let old = one.steps.is_some_and(|steps| steps.held.is_some()) || goes_on(last.index) || unwritten;
    let line = said.calls.iter().find(|call| call.index == last.index);
    match (last.kind, last.status) {
        (kind::ANSWER, status::DONE) if !goes_on(last.index) => match line {
            Some(Call { at, tools: Some(tools), .. }) if tools.is_empty() && *at <= limit => return State::Finished(ended),
            // the tools it asked for are not there yet
            Some(Call { tools: Some(tools), .. }) if !tools.is_empty() => {}
            _ if begins => {}
            // its line never came
            _ => return State::Quiet,
        },
        (kind::ERROR, _) if !goes_on(last.index) => return State::Cut(ended),
        (_, status) if status::BROKEN.contains(&status) && !goes_on(last.index) => return State::Cut(ended),
        (kind, status) if kind == kind::USER || status::OPEN.contains(&status) || old => {}
        _ => return State::Cut(ended),
    }
    match (begins, old) {
        (true, _) => State::Working { tool: None, since: last_line },
        (false, true) => State::Quiet,
        (false, false) => State::Cut(ended),
    }
}

impl Mark {
    fn is_real(&self) -> bool {
        !kind::INNER.contains(&self.kind)
    }

    fn is_tool(&self) -> bool {
        self.is_real() && ![kind::USER, kind::ANSWER, kind::ERROR].contains(&self.kind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::io::Write;

    /// SQLite refuses by itself what is not listed. The query is right: without the list it works.
    #[test]
    fn ac26_only_what_is_listed_can_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("invented.db");
        let free = rusqlite::Connection::open(&path).unwrap();
        free.execute_batch(
            "create table conversation_summaries (conversation_id text, last_modified_time datetime, workspace_uris text,
                status text, not_fully_idle integer, killed integer, parent_conversation_id text, nesting_depth integer,
                last_user_input_time datetime, title text, preview text, raw_summary blob, agent_name text);
             create table conversation_search (content text);
             insert into conversation_summaries (conversation_id, title) values ('one', 'PRIV_title')",
        )
        .unwrap();
        let ask = |sql: &'static str| {
            let until = Instant::now() + AMPLE;
            sqlite::read(&path, ALLOWED, until, |base| base.rows(sql, (), |row| row.text(0).map(str::to_owned))).map(|(rows, _)| rows)
        };
        // of a base of steps too
        free.execute_batch("create table steps (idx integer, step_type integer, status integer, step_payload blob, error_details blob)").unwrap();
        for (sql, right) in [
            ("select idx from steps", true),
            ("select step_payload from steps", false),
            ("select error_details from steps", false),
            ("select idx from steps where step_payload is null", false),
            ("select * from steps", false),
        ] {
            let until = Instant::now() + AMPLE;
            let read = sqlite::read(&path, ALLOWED_STEPS, until, |base| base.rows(sql, (), |_| ())).map(|(rows, _)| rows.len());
            assert_eq!(read, if right { Ok(0) } else { Err(Failure::Unknown) }, "{sql}");
            assert!(free.prepare(sql).is_ok(), "{sql}");
        }
        for sql in [
            "select step_payload from steps",
            "select title from conversation_summaries",
            "select preview from conversation_summaries",
            "select raw_summary from conversation_summaries",
            "select agent_name from conversation_summaries",
            "select not_fully_idle from conversation_summaries",
            "select conversation_id from conversation_summaries order by title",
            "select * from conversation_summaries",
            "select content from conversation_search",
        ] {
            assert_eq!(ask(sql), Err(Failure::Unknown), "{sql}");
            assert!(free.prepare(sql).is_ok(), "{sql}");
        }
        assert_eq!(ask("select conversation_id from conversation_summaries"), Ok(vec![Some("one".into())]));
    }

    /// Nothing of what a tool is asked is kept, nor a name that is not one of ours.
    #[test]
    fn ac26_of_a_tool_only_its_name_is_taken() {
        let of = |calls: &str| tools(format!("{{\"type\": \"PLANNER_RESPONSE\", \"tool_calls\": {calls}}}").as_bytes());
        let two = r#"[{"name": "run_command", "args": {"command": "PRIV_command"}}, {"args": ["PRIV_x"], "name": "PRIV_name"}, {"args": 1}]"#;
        assert_eq!(of(two), Some(vec![Some("run_command"), None, None]));
        assert_eq!([of("[]"), of("null"), tools(b"{}")], [Some(vec![]), Some(vec![]), Some(vec![])]);
        // written in another way it is not known whether there is any
        assert_eq!([of("7"), of("\"ask_question\""), of("{\"name\": \"ask_question\"}"), of("[\"ask_question\"]")], [const { None }; 4]);
        assert_eq!(of(&format!("[{}]", vec!["{}"; 1_000].join(","))).map(|tools| tools.len()), Some(MAX_LAST));
    }

    /// Talks of these numbers, and a file in the place of the base of each one.
    fn with_bases(numbers: std::ops::RangeInclusive<u32>) -> (tempfile::TempDir, Vec<Talk>) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("conversations")).unwrap();
        let talk = |n: u32| {
            let id = format!("{n:08x}-1111-4111-8111-111111111111");
            Talk { id, modified: 0, asked: None, folder: None, parent: None, run: Some(Run::Idle), killed: false }
        };
        let talks: Vec<Talk> = numbers.map(talk).collect();
        for talk in &talks {
            std::fs::write(dir.path().join("conversations").join(format!("{}.db", talk.id)), "x").unwrap();
        }
        (dir, talks)
    }

    fn good(path: &Path) -> Result<(Vec<Option<Mark>>, Files), Failure> {
        Ok((vec![Some(Mark { index: 1, kind: kind::ANSWER, status: status::DONE })], sqlite::look(path)?))
    }

    /// The bases of some talks, that are read as in the app but for what `read` gives.
    struct Bench {
        dir: tempfile::TempDir,
        talks: Vec<Talk>,
        steps: HashMap<String, Steps>,
        bigs: Bigs,
    }

    /// Far more than what any of these needs, also in a computer that is busy.
    const AMPLE: Duration = Duration::from_secs(60);

    impl Bench {
        fn new(count: u32) -> Self {
            let (dir, talks) = with_bases(1..=count);
            Self { dir, talks, steps: HashMap::new(), bigs: Bigs::default() }
        }

        fn wal(&self, which: usize) -> PathBuf {
            self.dir.path().join("conversations").join(format!("{}.db-wal", self.talks[which].id))
        }

        /// It has a length, and nothing is written in it.
        fn make_big(&self, which: usize) {
            File::create(self.wal(which)).unwrap().set_len(17 << 20).unwrap();
        }

        /// All of them have something new, and `read` is told which one it is and its term. It returns which ones were
        /// read, in order.
        fn round(
            &mut self,
            now: i64,
            term: Duration,
            read: impl Fn(usize, Instant) -> Result<(), Failure>,
        ) -> (Result<(), Failure>, Vec<usize>) {
            for talk in &self.talks {
                let base = self.dir.path().join("conversations").join(format!("{}.db", talk.id));
                OpenOptions::new().append(true).open(base).unwrap().write_all(b"x").unwrap();
            }
            let calls = RefCell::new(Vec::new());
            let ids: Vec<String> = self.talks.iter().map(|talk| format!("{}.db", talk.id)).collect();
            let of = |path: &Path, until: Instant| {
                let which = ids.iter().position(|id| path.ends_with(id)).unwrap();
                calls.borrow_mut().push(which);
                read(which, until).and_then(|()| good(path))
            };
            let all: Vec<&Talk> = self.talks.iter().collect();
            let got = read_steps(&mut self.steps, &mut self.bigs, self.dir.path(), &all, now, Instant::now() + term, of);
            self.bigs.end(&got, now);
            (got, calls.into_inner())
        }

        /// Which ones say something, whether it is of now or not.
        fn said(&self) -> Vec<bool> {
            self.talks.iter().map(|talk| self.steps[&talk.id].list.is_some()).collect()
        }
    }

    fn wait(until: Instant) -> Result<(), Failure> {
        std::thread::sleep(until.saturating_duration_since(Instant::now()));
        Err(Failure::Slow)
    }

    /// What may be read later is kept for a minute, and tried again. What is wrong is not kept, and it is left alone also
    /// if it changes.
    #[test]
    fn a_base_of_steps_that_fails_for_a_moment_keeps_what_it_said() {
        for (why, passing) in [
            (Failure::Busy, true), (Failure::Slow, true), (Failure::Io, true), (Failure::Damaged, false), (Failure::Unknown, false),
        ] {
            let mut bench = Bench::new(1);
            let mut at = |now: i64, fails: bool| {
                let (got, calls) = bench.round(now, AMPLE, |_, _| if fails { Err(why) } else { Ok(()) });
                assert_eq!(got, Ok(()));
                (bench.said()[0], !calls.is_empty())
            };
            assert_eq!(at(0, false), (true, true), "{why:?}");
            assert_eq!(at(2_000, true), (passing, true), "{why:?}");
            // once does not count, also of one that is slow
            assert_eq!(at(4_000, true), (passing, passing), "{why:?}");
            assert_eq!(at(6_000, true), (passing, passing && why != Failure::Slow), "{why:?}");
            assert_eq!(at(61_000, true).0, passing, "{why:?}");
            assert_eq!(at(63_000, true).0, false, "{why:?}");
            // it is right again
            assert_eq!(at(95_000, false), (passing, passing), "{why:?}");
            assert_eq!(at(123_000, false), (true, true), "{why:?}");
        }
    }

    /// The computer was busy for a moment: what is new is known in the next read.
    #[test]
    fn a_base_of_steps_that_was_slow_once_is_read_the_next_time() {
        let mut bench = Bench::new(1);
        // each time that it is slow is the first one
        for now in [0, 4_000, 8_000] {
            assert_eq!(bench.round(now, AMPLE, |_, _| Err(Failure::Slow)), (Ok(()), vec![0]));
            assert_eq!(bench.round(now + 2_000, AMPLE, |_, _| Ok(())), (Ok(()), vec![0]), "{now}");
            assert!(bench.steps[&bench.talks[0].id].held.is_none());
        }
    }

    /// One that takes all the time it is given does not take the one of the others, and after twice not even its own.
    #[test]
    fn a_slow_base_of_steps_does_not_hold_up_the_others() {
        let mut bench = Bench::new(3);
        for (now, calls) in [(0, vec![0, 1, 2]), (2_000, vec![0, 2, 1]), (4_000, vec![0, 2]), (31_000, vec![0, 2])] {
            assert_eq!(bench.round(now, AMPLE, |which, until| if which == 1 { wait(until) } else { Ok(()) }), (Ok(()), calls));
            assert_eq!(bench.said(), [true, false, true]);
        }
        assert_eq!(bench.round(33_000, AMPLE, |_, _| Ok(())), (Ok(()), vec![0, 2, 1]));
        assert_eq!(bench.said(), [true; 3]);
    }

    /// The others spent the time of the read: it is not left alone for that.
    #[test]
    fn the_last_base_of_steps_does_not_pay_for_the_others() {
        let mut bench = Bench::new(2);
        let late = |which, until| if which == 1 { wait(until) } else { Ok(()) };
        assert_eq!(bench.round(0, Duration::from_millis(300), late).0, Err(Failure::Slow));
        assert_eq!(bench.round(2_000, AMPLE, |_, _| Ok(())).0, Ok(()));
        assert_eq!(bench.said(), [true; 2]);
    }

    /// Each one takes a while, and all of them would take more than there is for that. None is always left out.
    #[test]
    fn many_bases_of_steps_that_fail_do_not_take_all_the_time() {
        let of = |why: Failure| {
            let mut bench = Bench::new(4);
            let mut tried = Vec::new();
            for round in 0..4 {
                let (got, calls) = bench.round(round * 2_000, AMPLE, |_, _| {
                    std::thread::sleep(Duration::from_millis(700));
                    Err(why)
                });
                assert!(got.is_ok() && calls.len() < 4, "{why:?} {calls:?}");
                tried.extend(calls);
                if tried.len() >= 4 {
                    break;
                }
            }
            tried.truncate(4);
            assert_eq!(tried, [0, 1, 2, 3], "{why:?}");
        };
        std::thread::scope(|scope| {
            for why in [Failure::Busy, Failure::Slow, Failure::Damaged, Failure::Unknown] {
                scope.spawn(move || of(why));
            }
        });
    }

    /// Good ones are read whatever they take: in a computer that is busy all of them are slow.
    #[test]
    fn good_bases_of_steps_do_not_wait_for_each_other() {
        let mut bench = Bench::new(3);
        let read = bench.round(0, AMPLE, |_, _| {
            std::thread::sleep(SHARE);
            Ok(())
        });
        assert_eq!(read, (Ok(()), vec![0, 1, 2]));
    }

    /// The term of the read goes before what they can spend.
    #[test]
    fn no_base_of_steps_is_begun_after_the_term() {
        let (got, calls) = Bench::new(10).round(0, Duration::from_secs(1), |_, _| {
            std::thread::sleep(Duration::from_millis(250));
            Err(Failure::Busy)
        });
        assert_eq!(got, Err(Failure::Slow));
        assert!(calls.len() <= 4, "{calls:?}");
    }

    /// A good one that somebody had for a moment does not go behind the ones that always fail.
    #[test]
    fn a_base_of_steps_that_failed_once_goes_before_the_ones_that_always_fail() {
        let mut bench = Bench::new(4);
        for (now, fails) in [(0, 3), (2_000, 3), (4_000, 4)] {
            assert!(bench.round(now, AMPLE, |which, _| if which < fails { Err(Failure::Busy) } else { Ok(()) }).0.is_ok());
        }
        assert_eq!(bench.round(6_000, AMPLE, |which, _| if which < 3 { Err(Failure::Busy) } else { Ok(()) }).1, [3, 0, 1, 2]);
    }

    /// Going over a big `-wal` cannot be cut, so it has all the time there is. One that needs a lot gives what it says, and
    /// leaves its turn to the others of its kind until it rests. Without that `-wal` it has nothing to rest from.
    #[test]
    fn a_base_of_steps_with_a_big_wal_has_all_the_time() {
        let mut bench = Bench::new(3);
        (1..3).for_each(|which| bench.make_big(which));
        let given = RefCell::new(Duration::ZERO);
        let long = |which, until: Instant| {
            if which > 0 {
                *given.borrow_mut() = until - Instant::now();
                std::thread::sleep(SHARE);
            }
            Ok(())
        };
        assert_eq!(bench.round(0, AMPLE, long), (Ok(()), vec![0, 1]));
        assert!(*given.borrow() > AMPLE / 2, "{given:?}");
        assert_eq!(bench.round(2_000, AMPLE, long), (Ok(()), vec![0, 2]));
        assert_eq!(bench.round(4_000, AMPLE, long), (Ok(()), vec![0]));
        assert_eq!(bench.said(), [true; 3]);
        assert_eq!(bench.round(31_000, AMPLE, long), (Ok(()), vec![0, 1]));
        std::fs::remove_file(bench.wal(1)).unwrap();
        assert_eq!(bench.round(33_000, AMPLE, |_, _| Ok(())), (Ok(()), vec![0, 1, 2]));
    }

    /// However many they are, what they take from the others is one read every two minutes.
    #[test]
    fn many_bases_of_steps_with_a_big_wal_lose_a_single_read() {
        let mut bench = Bench::new(7);
        (1..7).for_each(|which| bench.make_big(which));
        let ever = |which, until| if which > 0 { wait(until) } else { Ok(()) };
        let term = Duration::from_secs(2);
        assert_eq!(bench.round(0, term, ever), (Err(Failure::Slow), vec![0, 1]));
        for now in [2_000, 31_000, 119_000] {
            assert_eq!(bench.round(now, AMPLE, ever), (Ok(()), vec![0]), "{now}");
        }
        // and it is the turn of another
        assert_eq!(bench.round(121_000, term, ever), (Err(Failure::Slow), vec![0, 2]));
        assert_eq!(bench.round(123_000, AMPLE, ever), (Ok(()), vec![0]));
    }

    /// It counts whatever was being read when the time was over: what is left for the rest is what the big one left.
    #[test]
    fn a_read_that_is_lost_after_a_big_wal_is_known() {
        let dir = tempfile::tempdir().unwrap();
        rusqlite::Connection::open(dir.path().join("conversation_summaries.db")).unwrap().execute_batch("create table other (a)").unwrap();
        let mut reader = Antigravity::at(Some(dir.path().to_owned()));
        let mut lost = |long: bool, now: i64, term: Duration| {
            reader.bigs.long = long;
            assert!(reader.read(now, Instant::now() + term, now, &Config::default()).is_err());
            reader.bigs.lost
        };
        // it was lost for another thing, and it was not lost for its time
        assert_eq!([lost(false, 1, Duration::ZERO), lost(true, 2, AMPLE)], [None, None]);
        assert_eq!([lost(true, 3, Duration::ZERO), lost(false, 4, Duration::ZERO)], [Some(3), Some(3)]);
    }

    /// What is kept of the biggest transcripts.
    #[test]
    fn a_step_is_small() {
        assert!(std::mem::size_of::<Step>() <= 96, "{}", std::mem::size_of::<Step>());
    }

    #[test]
    fn an_hour_is_in_utc_or_it_is_none() {
        let at = parse_ts("2026-08-15T00:37:12.193Z");
        for text in ["2026-08-15 00:37:12.1937618+00:00", "2026-08-15 00:37:12.193761+00:00", "2026-08-15T00:37:12.193Z"] {
            assert_eq!(hour(text), Some(at), "{text}");
        }
        assert_eq!(hour("2026-08-15 00:37:12+00:00"), Some(at - 193));
        for text in [
            "", "Z", "2026-08-15", "2026-08-15 00:37:12.1937618", "2026-08-15 00:37:12.1937618-03:00", "2026-08-15 00:37:12.1937618+02:00",
            "2026-08-15 00:37:12.+00:00", "2026-08-15 00:37:12.19x+00:00", "2026-08-15 00:37+00:00", "2026-13-15 00:37:12Z",
            "2026-08-00 00:37:12Z", "2026-08-15 24:37:12Z", "2026/08/15 00:37:12Z", "0000-08-15 00:37:12Z", "2026-08-15 00:37:1ñZ", "1797978753000",
        ] {
            assert_eq!(hour(text), None, "{text}");
        }
    }

    /// What happens to the path once it is open changes neither which file is read nor how much of it.
    #[test]
    fn a_transcript_is_opened_only_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("invented.jsonl");
        let opened = |bytes: &[u8]| {
            std::fs::write(&path, bytes).unwrap();
            open(&path).unwrap()
        };
        let resize = |len: u64| OpenOptions::new().write(true).open(&path).unwrap().set_len(len).unwrap();
        let read = |(file, (len, _)): (File, Stamp)| end_of(file, len, Instant::now() + AMPLE);
        // it grows: that is for the next time
        let file = opened(b"first");
        resize(3 * MAX_FILE);
        assert_eq!(read(file), Ok(b"first".to_vec()));
        // another one takes its place
        let file = opened(b"first");
        std::fs::rename(&path, dir.path().join("moved.jsonl")).unwrap();
        std::fs::write(&path, "second").unwrap();
        assert_eq!(read(file), Ok(b"first".to_vec()));
        // a long one is made shorter: it is not read from its beginning
        let long = [vec![b'x'; 5 << 20], b"end".to_vec()].concat();
        assert!(read(opened(&long)).unwrap() == long[long.len() - (4 << 20)..]);
        let file = opened(&long);
        resize(4 << 20);
        assert_eq!(read(file), Err(Miss::Held));
        // it looks at the clock before it has read all of it
        let (file, (len, _)) = opened(&long);
        assert_eq!(end_of(file, len, Instant::now()), Err(Miss::Slow));
    }

    /// The path was right before, and a folder on its way is a link when it is opened.
    #[cfg(windows)]
    #[test]
    fn a_transcript_behind_a_link_is_not_read_even_once_open() {
        let dir = tempfile::tempdir().unwrap();
        let (real, link) = (dir.path().join("real"), dir.path().join("link"));
        std::fs::create_dir(&real).unwrap();
        std::fs::write(real.join("invented.jsonl"), "first").unwrap();
        let done = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/j"]).arg(&link).arg(&real).output().unwrap();
        assert!(done.status.success());
        assert!(open(&real.join("invented.jsonl")).is_ok());
        assert_eq!(open(&link.join("invented.jsonl")).err(), Some(Miss::Gone));
    }

    #[test]
    fn a_folder_is_one_of_a_drive() {
        let of = |uri: &str| first_folder(&serde_json::json!([uri, "file:///D:/otra"]).to_string());
        for (uri, folder) in [
            ("file:///C:/inventado/demo", "C:/inventado/demo"),
            ("file:///c%3A/inventado/mi%20demo", "c:/inventado/mi demo"),
            ("file:///C:/a%C3%B1o/100%25", "C:/año/100%"),
        ] {
            assert_eq!(of(uri).as_deref(), Some(folder), "{uri}");
            assert_eq!(first_folder(uri).as_deref(), Some(folder), "{uri} without a list");
        }
        for uri in [
            "", "C:/demo", "file://server/share/demo", "file:////server/share/demo", "file:///%2Fserver/demo", "file:///home/demo",
            "file:///C:demo", "file:///C:/demo/../otra", "file:///C:/demo/%2e%2e/otra", "file:///C:/demo%5C%2E.%5Cotra", "file:///C:/a%00b",
            "file:///C:/a%0Ab", "file:///C:/a\u{85}b", "file:///C:/%ff", "file:///C:/%zz", "file:///C:/%+1", "file:///C:/a%2", "vscode-remote://C:/demo",
        ] {
            assert_eq!(of(uri), None, "{uri}");
        }
        for uris in ["[]", "[7]", "{}", "null", "file:///C:/uno\nfile:///C:/dos"] {
            assert_eq!(first_folder(uris), None, "{uris}");
        }
    }
}
