//! Tasks and projects (docs/decisions/0038): which sessions share a linked worktree, which repository it belongs to,
//! and who has the task now. Sessions stay the truth and keep their ids: this is a layer over the deltas of the
//! readers. The folder a transcript names comes from outside, so it is checked as text before touching the disk
//! (a network path would make Windows connect and send credentials) and it never leaves this module: only ids and
//! the names of folders do. A session that an agent launched through Orca is one more agent of the task of that agent,
//! only when a mark proves it (`launch`).
use crate::dismiss::Dismissals;
use crate::launch::{Claim, Mark};
use crate::model::{
    Activity, Delta, LaunchedBy, LegView, PlaceView, ProjectView, SessionStatus, SessionView, Snapshot, ToolTag, WaitReason,
};
use crate::notify::{task_title, WaitEntry};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

const TASK_PREFIX: &str = "task:";
const PROJECT_PREFIX: &str = "proj:";
/// Folders above the session where `.git` is looked for.
const MAX_UP: usize = 32;
const MAX_DEPTH: usize = 128;
const MAX_PATH: usize = 4096;
/// Bytes read of a `.git` file. One of a worktree has less than 100.
const MAX_GIT_FILE: usize = 1024;
const MAX_NAME: usize = 80;
const MAX_BRANCH: usize = 100;
/// Turns kept per session. Past it the oldest ones join, so a long session keeps its legs and loses only detail.
const MAX_TURNS: usize = 256;
/// Without signs for this long, a session does not keep the task from another one that works.
const QUIET_MS: i64 = 10 * 60_000;
pub const MAX_LEGS: usize = 12;
/// Closed sessions of a live task that keep their islands.
pub const MAX_COPIES: usize = 6;
/// Closed sessions of a live task that keep only their legs.
const MAX_TRAIL: usize = 32;
/// Sessions whose place is remembered after they leave the app.
const MAX_SPOTS: usize = 512;
/// Marks whose launcher and session are remembered.
const MAX_PROOFS: usize = 4_096;
/// How far from the launch a session may begin for its mark to be asked for again.
const LAUNCH_NEAR_MS: i64 = 10 * 60_000;
/// How far back the closed sessions of a task are looked for.
pub const PAST_AGE_MS: i64 = 7 * 24 * 60 * 60_000;
/// Bytes read of old files in one cycle of the worker.
pub const CYCLE_BYTES: usize = 1 << 20;
/// Between two cycles of a search, so the worker attends to everything else.
const PAUSE_MS: i64 = 20;
/// A cycle takes no other file after this long or this many, so it holds the worker at most one file more.
const CYCLE_MS: u64 = 30;
const CYCLE_FILES: usize = 64;
/// Old files of one tool that are read, the newest ones.
const MAX_LISTED: usize = 512;
/// Old files remembered so they are not read again.
const MAX_CACHED: usize = 4_096;

// ---- the folder of a session -----------------------------------------------

/// The folder where a session started, as its transcript says. It has no `Debug` nor `Serialize` on purpose.
#[derive(Clone, PartialEq)]
pub struct Folder(String);

impl Folder {
    pub fn new(raw: &str) -> Option<Self> {
        (!raw.trim().is_empty() && raw.len() <= MAX_PATH).then(|| Self(raw.to_owned()))
    }

    /// The name of the folder of `projects/` where Claude keeps the sessions that start here.
    pub(crate) fn slug(&self) -> String {
        crate::discovery::slug_for(&self.0)
    }

    /// Its name, to be shown. Nothing for what is no full path nor for the folder of a user, which has the user's name.
    pub(crate) fn name(&self, home: Option<&Path>) -> Option<String> {
        let route = Route::absolute(&self.0)?;
        let home = home.and_then(Path::to_str).and_then(Route::absolute);
        if route.is_home(home.as_ref()) {
            return None;
        }
        folder_name(route.parts.last()?)
    }

    /// The path, only when it is a plain one on a drive of this computer (on Unix, from the root). Network and
    /// device paths, relative ones and names that Windows reads as something else are nothing.
    fn local(&self) -> Option<Route> {
        let plain = if cfg!(windows) {
            starts_with_drive(&self.0)
        } else {
            self.0.starts_with('/') && !self.0.starts_with("//")
        };
        let route = plain.then(|| Route::absolute(&self.0)).flatten()?;
        let names_ok = !cfg!(windows) || route.parts.iter().all(|part| plain_name(part));
        (route.parts.len() <= MAX_DEPTH && names_ok).then_some(route)
    }
}

/// A file name that Windows opens as it is written: no streams, wildcards nor device names.
fn plain_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let port = |prefix: &str| {
        stem.strip_prefix(prefix).is_some_and(|n| n.chars().count() == 1 && n.chars().all(|c| c.is_numeric()))
    };
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") || port("COM") || port("LPT");
    !device && !name.ends_with(['.', ' ']) && !name.contains([':', '*', '?', '"', '<', '>', '|'])
}

/// An absolute path as text, with `.` and `..` resolved without touching the disk. No `Debug`: it is a path.
#[derive(Clone, PartialEq)]
struct Route {
    /// `C:`, `\\server\share`, or nothing on Unix.
    root: String,
    parts: Vec<String>,
}

impl Route {
    fn absolute(text: &str) -> Option<Self> {
        if text.chars().any(char::is_control) {
            return None;
        }
        let text = text.replace('/', "\\");
        let (mut rest, mut unc) = (text.as_str(), false);
        if let Some(long) = rest.strip_prefix(r"\\?\") {
            (rest, unc) = match long.get(..4) {
                Some(head) if head.eq_ignore_ascii_case(r"UNC\") => (&long[4..], true),
                _ => (long, false),
            };
            if !unc && !starts_with_drive(rest) {
                return None;
            }
        } else if rest.starts_with(r"\\.\") {
            return None;
        } else if let Some(share) = rest.strip_prefix(r"\\") {
            (rest, unc) = (share, true);
        }
        let (root, rest) = if unc {
            let mut parts = rest.splitn(3, '\\');
            let (server, share) = (parts.next()?, parts.next()?);
            if server.is_empty() || share.is_empty() {
                return None;
            }
            (format!(r"\\{server}\{share}"), parts.next().unwrap_or_default())
        } else if starts_with_drive(rest) {
            // `C:folder` is relative to wherever that drive is
            if !rest[2..].starts_with('\\') {
                return None;
            }
            (rest[..2].to_owned(), &rest[2..])
        } else if rest.starts_with('\\') {
            (String::new(), rest)
        } else {
            return None;
        };
        let mut route = Self { root, parts: Vec::new() };
        route.walk(rest);
        Some(route)
    }

    /// `text` from this folder: a relative path, or an absolute one on its own.
    fn resolve(&self, text: &str) -> Option<Self> {
        if text.starts_with(['\\', '/']) || starts_with_drive(text) {
            return Self::absolute(text);
        }
        if text.is_empty() || text.chars().any(char::is_control) {
            return None;
        }
        let mut route = self.clone();
        route.walk(&text.replace('/', "\\"));
        Some(route)
    }

    fn walk(&mut self, text: &str) {
        for part in text.split('\\') {
            match part {
                "" | "." => {}
                ".." => {
                    self.parts.pop();
                }
                _ => self.parts.push(part.to_owned()),
            }
        }
    }

    /// Whether this folder is `above` or one under it, as text.
    fn within(&self, above: &Route) -> bool {
        let (here, above) = (self.key(), above.key());
        here.strip_prefix(&above).is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'))
    }

    /// The folder `depth` levels under the root.
    fn at(&self, depth: usize) -> Self {
        Self { root: self.root.clone(), parts: self.parts[..depth].to_vec() }
    }

    fn path(&self) -> PathBuf {
        let sep = std::path::MAIN_SEPARATOR_STR;
        PathBuf::from(format!("{}{sep}{}", self.root, self.parts.join(sep)))
    }

    /// The form ids are made of: lower case, `\`, no separator at the end. It is kept in `dismissed.json` as a hash,
    /// so it cannot change.
    fn key(&self) -> String {
        std::iter::once(self.root.as_str())
            .chain(self.parts.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join("\\")
            .to_lowercase()
    }

    /// The folder of a user, whose name is never shown nor counts as a project.
    fn is_home(&self, home: Option<&Route>) -> bool {
        let is = |part: &str, name: &str| part.eq_ignore_ascii_case(name);
        let letter = |part: &str| part.len() == 1 && part.as_bytes()[0].is_ascii_alphabetic();
        let on_drive = starts_with_drive(&self.root);
        // a drive of Windows as WSL (`/mnt/c`), Cygwin (`/cygdrive/c`) and Git Bash (`/c`) name it
        let (drive, parts) = match self.parts.as_slice() {
            [mount, drive, rest @ ..] if !on_drive && (is(mount, "mnt") || is(mount, "cygdrive")) && letter(drive) => (true, rest),
            [drive, rest @ ..] if !on_drive && letter(drive) => (true, rest),
            all => (on_drive, all),
        };
        // `home` is only a folder of users where Unix paths come from: in Windows `C:\home` is any folder
        let of_users = |part: &str| is(part, "users") || (!drive && is(part, "home"));
        let shared = self.root.rsplit('\\').next().is_some_and(|share| !on_drive && of_users(share));
        matches!(parts, [users, _] if of_users(users))
            || (shared && self.parts.len() == 1)
            || home.is_some_and(|home| home.key() == self.key())
    }
}

fn starts_with_drive(text: &str) -> bool {
    matches!(text.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic())
}

fn hashed(prefix: &str, route: &Route) -> String {
    let hash = route.key().bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)
    });
    format!("{prefix}{hash:016x}")
}

/// Whether `id` names a linked worktree and not a session.
pub fn is_task_id(id: &str) -> bool {
    id.starts_with(TASK_PREFIX)
}

/// Whether `id` has the shape of the id of a place: `task:` and 16 hexadecimal digits, or the id of a session.
pub fn valid_place_id(id: &str) -> bool {
    match id.strip_prefix(TASK_PREFIX) {
        Some(hash) => hash.len() == 16 && hash.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f')),
        None => crate::tool::valid_session_id(id),
    }
}

/// Draws nothing, or reorders what is around it.
fn hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}'..='\u{1160}' | '\u{17b4}'..='\u{17b5}'
            | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
            | '\u{2800}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}'
            | '\u{e0000}'..='\u{e0fff}')
}

fn folder_name(raw: &str) -> Option<String> {
    let name: String = raw.chars().filter(|c| !hidden(*c)).take(MAX_NAME).collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

/// Up to 100 characters that can be seen, with the rules of git for a branch (`git check-ref-format --branch`), so
/// the path of a disk is none. `HEAD` is no branch.
pub(crate) fn clean_branch(raw: &str) -> Option<String> {
    let ok = !matches!(raw, "HEAD" | "@")
        && raw.chars().count() <= MAX_BRANCH
        && !raw.chars().any(|c| c.is_whitespace() || hidden(c) || "\\:~^?*[".contains(c))
        && !raw.starts_with('-')
        && !raw.ends_with('.')
        && !raw.contains("..")
        && !raw.contains("@{")
        // no empty part: nor `/` at the start, at the end or twice
        && raw.split('/').all(|part| !part.is_empty() && !part.starts_with('.') && !part.ends_with(".lock"));
    ok.then(|| raw.to_owned())
}

// ---- the disk ----------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Look {
    Missing,
    Folder,
    File,
    /// A link, a file that only exists in a cloud, or something that cannot be read: nothing behind it is looked at.
    Other,
}

/// The only access to the disk with a folder that comes from a transcript.
pub trait Disk: Send {
    /// Whether the drive is a disk fixed to this computer. Asked before anything else.
    fn is_fixed(&self, drive: char) -> bool;
    /// What there is at `path`, without following it.
    fn look(&self, path: &Path) -> Look;
    /// The first bytes of a file, up to `max`.
    fn head(&self, path: &Path, max: usize) -> Option<Vec<u8>>;
}

pub struct LocalDisk;

#[cfg(windows)]
pub(crate) fn elsewhere(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const RECALL_ON_OPEN: u32 = 0x0004_0000;
    // reparse point, offline, recall on open, recall on data access
    const FILE: u32 = 0x0000_0400 | 0x0000_1000 | RECALL_ON_OPEN | 0x0040_0000;
    meta.file_attributes() & (if meta.is_dir() { RECALL_ON_OPEN } else { FILE }) != 0
}

#[cfg(not(windows))]
pub(crate) fn elsewhere(_: &std::fs::Metadata) -> bool {
    false
}

impl Disk for LocalDisk {
    #[cfg(windows)]
    fn is_fixed(&self, drive: char) -> bool {
        const DRIVE_FIXED: u32 = 3;
        let root = [drive as u16, u16::from(b':'), u16::from(b'\\'), 0];
        // The text ends in NUL and lives through the call.
        unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(root.as_ptr()) == DRIVE_FIXED }
    }

    #[cfg(not(windows))]
    fn is_fixed(&self, _: char) -> bool {
        true
    }

    fn look(&self, path: &Path) -> Look {
        match std::fs::symlink_metadata(path) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Look::Missing,
            Err(_) => Look::Other,
            Ok(meta) if meta.file_type().is_symlink() || elsewhere(&meta) => Look::Other,
            Ok(meta) if meta.is_dir() => Look::Folder,
            Ok(meta) if meta.is_file() => Look::File,
            Ok(_) => Look::Other,
        }
    }

    fn head(&self, path: &Path, max: usize) -> Option<Vec<u8>> {
        use std::io::Read;
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
            options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        }
        let file = options.open(path).ok()?;
        let meta = file.metadata().ok()?;
        if !meta.is_file() || elsewhere(&meta) {
            return None;
        }
        let mut bytes = Vec::with_capacity(max);
        file.take(max as u64).read_to_end(&mut bytes).ok()?;
        Some(bytes)
    }
}

/// A linked worktree. Its root is only used to look for the sessions of before.
#[derive(Clone, PartialEq)]
struct Tree {
    id: String,
    name: Option<String>,
    root: Route,
}

/// Where a session belongs. Only ids and names of folders leave this module.
#[derive(Clone, Default, PartialEq)]
struct Spot {
    task: Option<Tree>,
    project: Option<ProjectView>,
}

/// Looks for `.git` from the folder of the session up. The path that a `.git` file names is only read as text.
fn locate(folder: &Folder, disk: &dyn Disk, home: Option<&Route>) -> Spot {
    let nowhere = Spot::default();
    let Some(route) = folder.local() else { return nowhere };
    if route.root.chars().next().is_some_and(|drive| !disk.is_fixed(drive)) {
        return nowhere;
    }
    // From the root down, because behind a link there may be another computer.
    let mut depth = 0;
    while depth < route.parts.len() {
        match disk.look(&route.at(depth + 1).path()) {
            Look::Folder => depth += 1,
            Look::Other => return nowhere,
            Look::Missing | Look::File => break,
        }
    }
    for level in (1..=depth).rev().take(MAX_UP) {
        let here = route.at(level);
        if here.is_home(home) {
            return nowhere;
        }
        let git = here.path().join(".git");
        match disk.look(&git) {
            Look::Missing => continue,
            Look::Other => return nowhere,
            Look::Folder => {
                let common = here.resolve(".git");
                return Spot { task: None, project: common.and_then(|common| project_of(&common, home)) };
            }
            Look::File => {
                let Some(target) = disk.head(&git, MAX_GIT_FILE).and_then(|bytes| git_dir(&bytes, &here)) else {
                    return nowhere;
                };
                return match common_of_worktree(&target, &here) {
                    Some(common) => Spot {
                        project: project_of(&common, home),
                        task: Some(Tree {
                            id: hashed(TASK_PREFIX, &here),
                            name: here.parts.last().and_then(|name| folder_name(name)),
                            root: here,
                        }),
                    },
                    // a submodule, or a repository that keeps its data somewhere else
                    None => Spot { task: None, project: project_of(&target, home) },
                };
            }
        }
    }
    nowhere
}

/// The path of a `.git` file (`gitdir: …`). A line that does not fit in what was read is nothing.
fn git_dir(bytes: &[u8], here: &Route) -> Option<Route> {
    let end = bytes.iter().position(|&b| b == b'\n').or((bytes.len() < MAX_GIT_FILE).then_some(bytes.len()))?;
    let target = std::str::from_utf8(&bytes[..end]).ok()?.strip_prefix("gitdir:")?.trim();
    here.resolve(target).filter(|route| (1..=MAX_DEPTH).contains(&route.parts.len()))
}

/// `<common>/worktrees/<name>` is a linked worktree. The data of a submodule, `…/modules/<its path>`, can end the same
/// way when it is in a folder called `worktrees`: then `here` ends in that path too.
fn common_of_worktree(target: &Route, here: &Route) -> Option<Route> {
    let depth = target.parts.len().checked_sub(2).filter(|depth| *depth > 0)?;
    let submodule = target.parts[..depth].iter().rposition(|part| part == "modules").is_some_and(|modules| {
        let path = &target.parts[modules + 1..];
        // with nothing in between there is no repository that `worktrees` could belong to
        path.len() == 2
            || here.parts.len() >= path.len()
                && here.parts[here.parts.len() - path.len()..].iter().zip(path).all(|(a, b)| a.eq_ignore_ascii_case(b))
    });
    (target.parts[depth].eq_ignore_ascii_case("worktrees") && !submodule).then(|| target.at(depth))
}

/// The project of a common git folder: its name is the one of the folder that has `.git`, or of the bare repository.
fn project_of(common: &Route, home: Option<&Route>) -> Option<ProjectView> {
    let last = common.parts.last()?;
    // `.git`, and also `.bare`, are inside the folder that has the name
    let depth = common.parts.len() - usize::from(last.starts_with('.'));
    let owner = common.at(depth);
    let raw = owner.parts.last()?;
    if owner.is_home(home) {
        return None;
    }
    let bare = raw.len().checked_sub(4).filter(|at| *at > 0 && raw.is_char_boundary(*at));
    let name = match bare {
        Some(at) if last == raw && raw[at..].eq_ignore_ascii_case(".git") => &raw[..at],
        _ => raw,
    };
    // what is above a submodule is the repository that has it, not the folders inside its `.git`
    let inside = common.parts.windows(2).position(|pair| pair[0] == ".git" && matches!(pair[1].as_str(), "modules" | "worktrees"));
    let above = common.at(inside.unwrap_or(depth - 1));
    Some(ProjectView {
        id: hashed(PROJECT_PREFIX, common),
        name: folder_name(name)?,
        hint: above.parts.last().filter(|_| !above.is_home(home)).and_then(|name| folder_name(name)),
    })
}

// ---- turns -------------------------------------------------------------------

/// A request that a model answered.
#[derive(Debug, Clone, PartialEq)]
struct Turn {
    started: i64,
    last: i64,
    model: Option<Arc<str>>,
    /// It arrived before the previous one ended: both are the same work, whatever another session does meanwhile.
    joined: bool,
}

/// The turns of a session, oldest first. The readers feed it as they read; it holds times and models only.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Turns {
    list: Vec<Turn>,
    /// Something arrived at rest and nobody answered it yet. `/model` stays here and never counts.
    unanswered: bool,
    /// When the request that the next answer belongs to arrived.
    asked: Option<i64>,
    /// The last sign of the session, whatever it was.
    seen: i64,
    /// A model answered and the turn did not end.
    open: bool,
    partial: bool,
}

impl Turns {
    /// A request. In the middle of a turn it is part of that work, unless the session was quiet for so long that it
    /// was surely cut: then it begins again, and does not go back to the hour of the turn that was cut.
    pub fn ask(&mut self, at: i64) {
        if self.open && at - self.seen < QUIET_MS {
            self.asked.get_or_insert(at);
        } else {
            self.open = false;
            self.unanswered = true;
            self.asked = Some(at);
        }
        self.seen = self.seen.max(at);
    }

    /// A line the tool adds by itself for the model: it is not a request of its own.
    pub fn note(&mut self, at: i64) {
        self.seen = self.seen.max(at);
        self.unanswered |= !self.open;
    }

    /// The model answered. A name that is no model (`tool::clean_model`) is no data.
    pub fn answer(&mut self, at: i64, model: Option<&str>) {
        let model = model.and_then(crate::tool::clean_model);
        let model = model.as_deref();
        let asked = self.asked.take();
        self.unanswered = false;
        self.seen = self.seen.max(at);
        let joined = std::mem::replace(&mut self.open, true);
        let last = self.list.last_mut();
        let floor = last.as_ref().map_or(i64::MIN, |turn| turn.started);
        match last {
            Some(turn) if joined && asked.is_none() && turn.model.as_deref() == model => turn.last = turn.last.max(at),
            _ => {
                let started = asked.unwrap_or(at).max(floor);
                self.list.push(Turn { started, last: at.max(started), model: model.map(Arc::from), joined });
                self.fit();
            }
        }
    }

    /// Any other sign of the session. At rest it says nothing of the turn that already ended.
    pub fn touch(&mut self, at: i64) {
        if self.open {
            self.work(at);
        }
        self.seen = self.seen.max(at);
    }

    /// Work that belongs to the last turn even after its end: the one of the subagents it left behind.
    pub fn work(&mut self, at: i64) {
        self.seen = self.seen.max(at);
        if let (false, None, Some(turn)) = (self.unanswered, self.asked, self.list.last_mut()) {
            turn.last = turn.last.max(at);
        }
    }

    pub fn end(&mut self) {
        self.asked = None;
        self.unanswered = false;
        self.open = false;
    }

    /// The turn was cut before its end, by a limit or an error. What comes next is another turn.
    pub fn cut(&mut self) {
        self.asked = None;
        self.open = false;
    }

    /// The user cut the turn: the session is at rest until a model answers again.
    pub fn interrupt(&mut self, at: i64) {
        self.touch(at);
        self.end();
        self.unanswered = true;
    }

    /// Changes each of its hours. `hour` has to keep their order.
    pub(crate) fn map_hours(&mut self, mut hour: impl FnMut(i64) -> i64) {
        for turn in &mut self.list {
            turn.started = hour(turn.started);
            turn.last = hour(turn.last);
        }
        self.asked = self.asked.map(&mut hour);
        self.seen = hour(self.seen);
    }

    /// The start of the session was not read.
    pub fn set_partial(&mut self) {
        self.partial = true;
    }

    /// The oldest pair with the same model becomes one turn; without any, the oldest turn goes.
    fn fit(&mut self) {
        if self.list.len() <= MAX_TURNS {
            return;
        }
        match self.list.windows(2).position(|pair| pair[0].model == pair[1].model) {
            Some(at) => {
                let next = self.list.remove(at + 1);
                self.list[at].last = self.list[at].last.max(next.last);
            }
            None => {
                self.list.remove(0);
                self.partial = true;
            }
        }
    }
}

struct Leg {
    who: usize,
    model: Option<Arc<str>>,
    started: i64,
    last: i64,
    partial: bool,
}

/// The way of a task. A turn extends the last leg of its session, unless the model changed or another session began a
/// turn while this one was at rest.
fn legs(all: &[Turns]) -> Vec<Leg> {
    let mut order: Vec<(i64, usize, usize)> = Vec::new();
    for (who, turns) in all.iter().enumerate() {
        order.extend(turns.list.iter().enumerate().map(|(index, turn)| (turn.started, who, index)));
    }
    order.sort_unstable();
    let mut out: Vec<Leg> = Vec::new();
    let mut current: Vec<Option<usize>> = vec![None; all.len()];
    let mut latest = vec![i64::MIN; all.len()];
    for (started, who, index) in order {
        let turn = &all[who].list[index];
        let same = current[who].filter(|&leg| {
            let leg = &out[leg];
            let other_began = || latest.iter().enumerate().any(|(other, at)| other != who && *at > leg.last);
            leg.model == turn.model && (turn.joined || !other_began())
        });
        match same {
            Some(leg) => out[leg].last = out[leg].last.max(turn.last),
            None => {
                current[who] = Some(out.len());
                let partial = index == 0 && all[who].partial;
                out.push(Leg { who, model: turn.model.clone(), started, last: turn.last, partial });
            }
        }
        latest[who] = started;
    }
    out
}

/// When the work a session is doing began: its last turn, or the first of the ones joined to it.
fn work_started(turns: &Turns) -> Option<i64> {
    let list = &turns.list;
    let first = list.iter().rposition(|turn| !turn.joined).unwrap_or(0);
    list.get(first).map(|turn| turn.started)
}

// ---- the sessions of before ----------------------------------------------------

/// What the file of a session that may have left the app says of it. No `Debug` nor `Serialize`: it has its folder.
#[derive(Clone, PartialEq)]
pub struct Past {
    pub id: String,
    pub tool: ToolTag,
    pub folder: Folder,
    pub started_at: i64,
    /// The last work of a model that was read. Without it no model is known to have answered: it is no leg.
    pub worked_at: Option<i64>,
    pub model: Option<String>,
    /// The mark of its first message, once it is known which one is the first.
    pub first_message: Option<Option<Mark>>,
    /// The marks of what it launched through Orca.
    pub launched: Vec<Mark>,
    /// Bytes its shelf read, and where the part that was not read begins.
    pub bytes: usize,
    pub offset: u64,
}

impl Past {
    /// Its only leg: what happened inside is not known. Nothing from before the task or the session was dismissed
    /// comes back.
    fn turns(&self, cut: i64, dismissals: &Dismissals) -> Option<Turns> {
        let since = dismissals.get(&self.id).map_or(cut, |entry| cut.max(entry.at).max(entry.mark));
        let last = self.worked_at.filter(|last| *last > since)?;
        let started = self.started_at.max(since).min(last);
        let turn = Turn { started, last, model: self.model.as_deref().map(Arc::from), joined: false };
        Some(Turns { list: vec![turn], partial: true, ..Turns::default() })
    }
}

/// A file of a tool that may hold an old session.
pub struct OldFile {
    pub path: PathBuf,
    pub len: u64,
    pub modified: i64,
}

/// The files of a shelf, one entry at a time, so listing them is bounded too. Nothing for one that is not of its
/// sessions.
pub type Listing = Box<dyn Iterator<Item = Option<OldFile>>>;

/// Where a tool keeps its old sessions. Each file is read in two parts: the one that says where the session started,
/// and the rest only if that folder is one of a task that is looked for.
pub trait Shelf: Send {
    /// Whether what it has can be looked at. While it cannot, the tasks wait for it: once it can, it is looked at for
    /// each of them.
    fn is_ready(&self) -> bool {
        true
    }
    /// The files touched since `since` that may hold a session of one of these folders.
    fn list(&self, roots: &[Folder], since: i64) -> Listing;
    /// Most bytes that `head` and `rest` read of one file, together.
    fn file_bytes(&self) -> usize;
    /// Nothing for what is not a session of its own. With the bytes it read.
    fn head(&self, file: &Path) -> (Option<Past>, usize);
    /// Returns the bytes it read.
    fn rest(&self, file: &Path, past: &mut Past) -> usize;
}

struct Cached {
    len: u64,
    modified: i64,
    past: Option<Past>,
    whole: bool,
}

struct Search {
    /// The place of each task that is looked for, and its root.
    roots: Vec<(String, Route)>,
    /// What is left to list of each shelf, and what was listed of the first one.
    listing: VecDeque<(usize, Listing)>,
    listed: Vec<OldFile>,
    files: VecDeque<(usize, OldFile)>,
    found: BTreeMap<String, Vec<Past>>,
}

/// Looks on disk for the closed sessions of the tasks that are alive, a part in each cycle of the worker. A file is
/// read once while it does not change.
pub struct History {
    shelves: Vec<Box<dyn Shelf>>,
    read: HashMap<PathBuf, Cached>,
    search: Option<Search>,
    next: i64,
    /// Milliseconds that only go forward, to measure a cycle.
    clock: Box<dyn FnMut() -> u64>,
}

impl Default for History {
    fn default() -> Self {
        let start = Instant::now();
        let clock = Box::new(move || u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX));
        Self { shelves: Vec::new(), read: HashMap::new(), search: None, next: 0, clock }
    }
}

impl History {
    pub fn add(&mut self, shelf: impl Shelf + 'static) {
        self.shelves.push(Box::new(shelf));
    }

    /// How many places it looks in.
    pub fn shelves(&self) -> usize {
        self.shelves.len()
    }

    /// Another clock than the one of the computer.
    pub fn set_clock(&mut self, clock: impl FnMut() -> u64 + 'static) {
        self.clock = Box::new(clock);
    }

    /// When it wants to run again. Nothing while there is nothing to look for.
    pub fn deadline(&self, book: &Book) -> Option<i64> {
        (self.search.is_some() || book.wanted(&self.ready()).next().is_some()).then_some(self.next)
    }

    fn ready(&self) -> Vec<usize> {
        (0..self.shelves.len()).filter(|at| self.shelves[*at].is_ready()).collect()
    }

    /// One cycle: it lists files, or reads up to `CYCLE_BYTES` of them, for up to `CYCLE_MS` and `CYCLE_FILES`. The
    /// delta comes when a search ends.
    pub fn step(&mut self, book: &mut Book, dismissals: &Dismissals, now: i64) -> Option<Delta> {
        self.next = now.saturating_add(PAUSE_MS);
        let since = now.saturating_sub(PAST_AGE_MS);
        let began = (self.clock)();
        if self.search.is_none() {
            let (roots, shelves) = book.take_wanted(&self.ready());
            if roots.is_empty() {
                return None;
            }
            let folders: Vec<Folder> = roots.iter().filter_map(|(_, root)| Folder::new(root.path().to_str()?)).collect();
            let listing = shelves.into_iter().map(|at| (at, self.shelves[at].list(&folders, since))).collect();
            let (listed, files, found) = (Vec::new(), VecDeque::new(), BTreeMap::new());
            self.search = Some(Search { roots, listing, listed, files, found });
        }
        let search = self.search.as_mut()?;
        let clock = &mut self.clock;
        // the first file of a cycle is always taken, so a search always ends
        let mut over = |done: usize| done > 0 && (done >= CYCLE_FILES || clock().saturating_sub(began) >= CYCLE_MS);
        let mut done = 0;
        if !search.listing.is_empty() {
            while let Some((shelf, listing)) = search.listing.front_mut() {
                if over(done) {
                    return None;
                }
                match listing.next() {
                    Some(file) => {
                        search.listed.extend(file);
                        done += 1;
                    }
                    None => {
                        let shelf = *shelf;
                        search.listed.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
                        search.listed.truncate(MAX_LISTED);
                        search.files.extend(search.listed.drain(..).map(|file| (shelf, file)));
                        search.listing.pop_front();
                    }
                }
            }
            forget_old(&mut self.read, since);
            // the reading starts in the next cycle
            return None;
        }
        let mut spent = 0;
        while let Some((shelf, file)) = search.files.front() {
            if over(done) {
                return None;
            }
            done += 1;
            let shelf = &self.shelves[*shelf];
            let known = self.read.remove(&file.path);
            let known = known.filter(|known| known.len == file.len && known.modified == file.modified);
            // the whole of it could be read now, and a cycle never goes over its bytes
            let room = spent + shelf.file_bytes() <= CYCLE_BYTES;
            let mut known = match known {
                Some(known) => known,
                None if room => {
                    let (past, bytes) = shelf.head(&file.path);
                    spent += bytes;
                    Cached { len: file.len, modified: file.modified, past, whole: false }
                }
                None => return None,
            };
            let place = known.past.as_ref().and_then(|past| {
                let route = past.folder.local()?;
                // as text first: the disk is only asked about folders that are inside a task that is looked for
                search.roots.iter().any(|(_, root)| route.within(root)).then_some(())?;
                // and then the disk says whose: a worktree can be inside another one
                let tree = book.tree_of(&past.folder)?;
                search.roots.iter().any(|(place, _)| *place == tree).then_some(tree)
            });
            if let (Some(place), Some(past)) = (place, known.past.as_mut()) {
                if !known.whole {
                    if !room {
                        self.read.insert(file.path.clone(), known);
                        return None;
                    }
                    spent += shelf.rest(&file.path, past);
                    known.whole = true;
                }
                let mut past = past.clone();
                // nothing was written after the last change of its file: a later hour is wrong
                past.worked_at = past.worked_at.map(|at| at.min(file.modified));
                search.found.entry(place).or_default().push(past);
            }
            self.read.insert(file.path.clone(), known);
            search.files.pop_front();
        }
        let found = self.search.take()?.found;
        book.recover(found, dismissals, now)
    }
}

/// What can not be listed again goes, and past `MAX_CACHED` the oldest ones: never everything at once.
fn forget_old(read: &mut HashMap<PathBuf, Cached>, since: i64) {
    read.retain(|_, known| known.modified >= since);
    let extra = read.len().saturating_sub(MAX_CACHED);
    if extra > 0 {
        let mut ages: Vec<(i64, PathBuf)> = read.iter().map(|(path, known)| (known.modified, path.clone())).collect();
        ages.sort();
        for (_, path) in ages.into_iter().take(extra) {
            read.remove(&path);
        }
    }
}

// ---- the book ------------------------------------------------------------------

/// What a reader knows of a session besides its view.
#[derive(Clone, Default)]
pub struct Trace {
    /// Nothing when the tool does not report turns: the session is a single leg.
    pub turns: Option<Turns>,
    /// The last branch reported, as it came.
    pub branch: Option<String>,
    /// Stopped by a usage limit.
    pub blocked: bool,
    /// The last sign as its reader compares it with a dismissal, when it is not the one of the view.
    pub seen: Option<i64>,
    /// The agents it launched through Orca.
    pub launches: Arc<Vec<Claim>>,
    /// The mark of its first message, if Orca sent it.
    pub mark: Option<Mark>,
}

pub trait Readers {
    /// The folder where the session started. Asked until it is known, and then never again.
    fn folder(&self, id: &str) -> Option<Folder>;
    fn trace(&self, id: &str) -> Trace;
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Here {
    Live,
    /// It left the app while its task goes on: shown closed.
    Copy,
    /// Only its legs are left.
    Trail,
}

struct Member {
    /// As it was sent, agents included.
    view: SessionView,
    here: Here,
    place: String,
    spot: Option<Spot>,
    trace: Trace,
    /// When it left each time it came back: its reader cannot tell a turn cut like that from one that goes on.
    breaks: Vec<i64>,
    /// Its process ended while its task goes on: until it leaves the app, it is shown as the copy it will be. `view`
    /// stays as its reader sent it, in case it comes back.
    shut: bool,
}

impl Member {
    fn asks(&self) -> bool {
        matches!(&self.view.wait, Some(wait) if wait.reason != WaitReason::Finished)
    }

    /// It works or waits for the user, on something a model already answered.
    fn busy(&self) -> bool {
        self.here == Here::Live
            && (self.asks() || self.view.status == SessionStatus::Working)
            && self.trace.turns.as_ref().map_or(true, |turns| !turns.unanswered && !turns.list.is_empty())
    }

    /// Whether it can have the task: it is busy, or in the middle of a turn and not quiet for long. Its status says
    /// idle before that, so it is not enough.
    fn at_work(&self, now: i64) -> bool {
        let open = self.trace.turns.as_ref().is_some_and(|turns| turns.open);
        let present = self.here == Here::Live && self.view.status != SessionStatus::Closed;
        self.busy() || (present && open && now - self.view.last_activity_at < QUIET_MS)
    }

    /// The last sign it had when it left. Nothing while it is in the app.
    fn left_at(&self) -> Option<i64> {
        (self.here != Here::Live).then(|| self.view.last_activity_at.max(self.trace.seen.unwrap_or(i64::MIN)))
    }

    /// Its turns, or the whole session as one when the tool does not report them. What was before `cut` does not
    /// count: a turn that went on after it begins there.
    fn turns(&self, cut: i64) -> Turns {
        if let Some(turns) = &self.trace.turns {
            let mut turns = turns.clone();
            for left in &self.breaks {
                if let Some(next) = turns.list.iter_mut().find(|turn| turn.started > *left) {
                    next.joined = false;
                }
            }
            if turns.list.first().is_some_and(|turn| turn.started < cut) {
                turns.list.retain(|turn| turn.started >= cut || turn.last > cut);
                turns.list.iter_mut().for_each(|turn| turn.started = turn.started.max(cut));
                turns.partial = false;
            }
            return turns;
        }
        let last = self.view.last_activity_at;
        let main = self.view.agents.iter().find(|agent| agent.id == "main");
        let model = main.and_then(|agent| agent.model.as_deref()).map(Arc::from);
        let turn = Turn { started: self.view.started_at.max(cut), last, model, joined: false };
        Turns { list: if last >= cut { vec![turn] } else { Vec::new() }, ..Turns::default() }
    }

    /// The view as the window has it.
    fn shown(&self) -> SessionView {
        let mut view = self.view.clone();
        if self.shut {
            close(&mut view);
        }
        view
    }

    /// The view as a delta carries it, without agents.
    fn header(&mut self) -> SessionView {
        let agents = std::mem::take(&mut self.view.agents);
        let header = self.view.clone();
        self.view.agents = agents;
        header
    }
}

/// A session that left, as it stays on screen: nothing to answer and nobody working. An agent is `done` only if its
/// source said so.
fn close(view: &mut SessionView) {
    view.status = SessionStatus::Closed;
    view.wait = None;
    view.wait_detail = None;
    view.wait_tool_use_id = None;
    view.stale = None;
    if let Some(tasks) = &mut view.tasks {
        tasks.closed_at.get_or_insert(view.last_activity_at);
    }
    for agent in &mut view.agents {
        agent.tool_name = None;
        agent.target = None;
        if agent.activity != Activity::Done {
            agent.activity = Activity::Sleeping;
            agent.activity_since = agent.last_activity_at;
        }
    }
}

/// Whether the launches that lead to `id` come back to it, or it names itself.
fn in_circle(links: &Links, id: &str) -> bool {
    let next = |at: &&str| links.get(*at).map(|by| by.session_id.as_str());
    std::iter::successors(links.get(id).map(|by| by.session_id.as_str()), next).take(links.len()).any(|at| at == id)
}

struct Task {
    members: BTreeSet<String>,
    shown: Option<PlaceView>,
    started: i64,
    cut: i64,
    /// Legs of sessions that are not even in the trail.
    lost: u32,
    /// When a session of the task goes quiet.
    due: Option<i64>,
    /// Sessions found on disk. They only add their legs.
    past: Vec<Past>,
    /// The shelves where they were looked for, each one once.
    searched: BTreeSet<usize>,
}

/// By launched session, the agent that launched it. It has no circles.
type Links = BTreeMap<String, LaunchedBy>;

/// The session at the start of the launches that lead to `id`: itself when nobody launched it.
fn root<'a>(links: &'a Links, mut id: &'a str) -> &'a str {
    while let Some(by) = links.get(id) {
        id = &by.session_id;
    }
    id
}

/// Who had something since the app started.
#[derive(Default)]
enum Who<T> {
    #[default]
    Nobody,
    One(T),
    Many,
}

impl<T: PartialEq> Who<T> {
    fn add(&mut self, who: T) {
        match self {
            Who::Nobody => *self = Who::One(who),
            Who::One(known) if *known == who => {}
            _ => *self = Who::Many,
        }
    }
}

/// What is known of a mark: the call that got it, with its session, and the session it began.
#[derive(Default)]
struct Proof {
    call: Who<(String, Claim)>,
    /// The same, but only another run saw it (ADR 0045). What a transcript says goes first, whichever session it is of.
    recalled: Who<(String, Claim)>,
    first: Who<String>,
}

/// The marks that were seen, also of sessions that are gone: one that two ever had proves nothing any more, even if
/// only one of them is left. Past `MAX_PROOFS` the oldest one goes, and it joins nobody: read again it is still the
/// oldest, so it goes again.
#[derive(Default)]
struct Proofs(BTreeMap<Mark, Proof>);

impl Proof {
    fn called(&mut self, session: &str, claim: &Claim) {
        let who = if claim.is_recalled() { &mut self.recalled } else { &mut self.call };
        who.add((session.to_owned(), claim.clone()));
    }

    /// The only call that got the mark.
    fn caller(&self) -> Option<&(String, Claim)> {
        match (&self.call, &self.recalled) {
            (Who::One(call), _) | (Who::Nobody, Who::One(call)) => Some(call),
            _ => None,
        }
    }
}

impl Proofs {
    fn note(&mut self, mark: Mark, add: impl FnOnce(&mut Proof)) {
        add(self.0.entry(mark).or_default());
        if self.0.len() > MAX_PROOFS {
            self.0.pop_first();
        }
    }

    /// Whether a single call of another session got the mark.
    fn claimed(&self, mark: Mark, id: &str) -> bool {
        self.0.get(&mark).and_then(Proof::caller).is_some_and(|(session, _)| session != id)
    }

    /// The only call that got the mark, if it began a single session.
    fn launcher(&self, mark: Mark) -> Option<&(String, Claim)> {
        let proof = self.0.get(&mark)?;
        proof.caller().filter(|_| matches!(proof.first, Who::One(_)))
    }
}

/// Every session of the app and the place where it belongs. It sees each delta on its way to the window.
pub struct Book {
    disk: Box<dyn Disk>,
    home: Option<Route>,
    members: BTreeMap<String, Member>,
    links: Links,
    proofs: Proofs,
    /// Marks that a call got since the last delta.
    claimed_news: HashSet<Mark>,
    tasks: BTreeMap<String, Task>,
    /// What was found for each session, oldest first. A worktree deleted afterwards changes nothing.
    spots: HashMap<String, Spot>,
    spot_order: VecDeque<String>,
}

impl Book {
    pub fn new(disk: Box<dyn Disk>, home: Option<&Path>) -> Self {
        Self {
            disk,
            home: home.and_then(Path::to_str).and_then(Route::absolute),
            members: BTreeMap::new(),
            links: Links::new(),
            proofs: Proofs::default(),
            claimed_news: HashSet::new(),
            tasks: BTreeMap::new(),
            spots: HashMap::new(),
            spot_order: VecDeque::new(),
        }
    }

    /// The real disk and the folder of the user.
    pub fn local() -> Self {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        Self::new(Box::new(LocalDisk), home.as_deref())
    }

    /// Puts the sessions of a delta in their places. A session that leaves a task that goes on becomes a closed copy.
    /// Nothing when there is no news left to send.
    pub fn apply(&mut self, mut delta: Delta, readers: &dyn Readers, dismissals: &Dismissals, now: i64) -> Option<Delta> {
        let mut touched = BTreeSet::new();
        let mut leaving = HashSet::new();
        let arriving: HashSet<String> = delta.sessions_upserted.iter().map(|s| s.id.clone()).collect();
        let mut again = HashSet::new();
        for id in std::mem::take(&mut delta.sessions_removed) {
            if arriving.contains(&id) {
                // it left and came back between two readings: only what changed is news
                again.insert(id);
                continue;
            }
            let Some(member) = self.members.get(&id) else {
                delta.sessions_removed.push(id);
                continue;
            };
            let dismissed = dismissals.get(&id).is_some();
            // its place goes on if it is a worktree with others, or if there are agents that it launched
            let shared = member.place != id || self.tasks.get(&id).is_some_and(|task| task.members.len() > 1);
            match member.here {
                Here::Live if shared && !dismissed => {
                    touched.insert(member.place.clone());
                    leaving.insert(id);
                }
                Here::Copy | Here::Trail if !dismissed => {}
                _ => {
                    if member.here != Here::Trail {
                        delta.sessions_removed.push(id.clone());
                    }
                    let place = member.place.clone();
                    self.forget(&id);
                    self.forget_dismissed(&place, dismissals, &mut delta);
                    touched.insert(place);
                }
            }
        }

        let mut before: Vec<(String, Vec<String>)> = Vec::new();
        for view in &mut delta.sessions_upserted {
            // no path leaves the core, and the window never used this one
            view.cwd.clear();
            let id = view.id.clone();
            match self.members.get_mut(&id) {
                Some(member) if member.here == Here::Live && !again.contains(&id) => {
                    let agents = std::mem::take(&mut member.view.agents);
                    member.view = view.clone();
                    member.view.agents = agents;
                }
                Some(member) => {
                    // back: its reader sends every agent it has, and the ones of the copy it lacks are left over
                    before.push((id, member.view.agents.iter().map(|agent| agent.id.clone()).collect()));
                    if let Some(left) = member.left_at() {
                        member.breaks.push(left);
                        if member.breaks.len() > MAX_LEGS {
                            member.breaks.remove(0);
                        }
                    }
                    member.view = view.clone();
                    member.here = Here::Live;
                }
                None => {
                    let member = Member {
                        view: view.clone(),
                        here: Here::Live,
                        place: String::new(),
                        spot: None,
                        trace: Trace::default(),
                        breaks: Vec::new(),
                        shut: false,
                    };
                    self.members.insert(id, member);
                }
            }
        }
        // what is in the app says more than what was found on disk, also after it leaves again
        for (place, task) in &mut self.tasks {
            let found = task.past.len();
            task.past.retain(|past| !arriving.contains(&past.id));
            if task.past.len() != found {
                touched.insert(place.clone());
            }
        }
        let mut news: BTreeSet<String> = arriving.into_iter().collect();
        for (id, agent) in &delta.agents_upserted {
            let Some(member) = self.members.get_mut(id).filter(|member| member.here == Here::Live) else { continue };
            match member.view.agents.iter_mut().find(|known| known.id == agent.id) {
                Some(known) => known.clone_from(agent),
                None => member.view.agents.push(agent.clone()),
            }
            news.insert(id.clone());
        }
        for (id, agent) in &delta.agents_removed {
            let Some(member) = self.members.get_mut(id).filter(|member| member.here == Here::Live) else { continue };
            member.view.agents.retain(|known| known.id != *agent);
            news.insert(id.clone());
        }
        for (id, agents) in before {
            let member = &self.members[&id];
            let gone = agents.into_iter().filter(|old| member.view.agents.iter().all(|agent| agent.id != *old));
            delta.agents_removed.extend(gone.map(|agent| (id.clone(), agent)));
        }

        for id in &news {
            self.refresh(id, readers);
        }
        self.ask_marks(readers, &news);
        // whoever launched one that was found on disk may show up in another place
        let claimed = std::mem::take(&mut self.claimed_news);
        let launched = |one: &Past| one.first_message.flatten().is_some_and(|mark| claimed.contains(&mark));
        let found = self.tasks.iter().filter(|(_, task)| task.past.iter().any(launched));
        touched.extend(found.map(|(place, _)| place.clone()));
        loop {
            self.settle_links(&news, &mut touched, &mut delta);
            let known = self.members.len();
            for place in &touched {
                self.depart(place, &leaving, dismissals, &mut delta);
            }
            if self.members.len() == known {
                break;
            }
            // one that is gone may have been the second one that said the same
        }
        for place in &touched {
            self.settle(place, dismissals, now, &mut delta);
        }
        // the window takes what is removed first: news of a session that is gone would bring it back
        let gone: HashSet<&String> = delta.sessions_removed.iter().collect();
        delta.sessions_upserted.retain(|view| !gone.contains(&view.id));
        delta.agents_upserted.retain(|(id, _)| !gone.contains(id));
        for view in &mut delta.sessions_upserted {
            view.place_id = self.members.get(&view.id).map(|member| member.place.clone());
            view.launched_by = self.links.get(&view.id).cloned();
        }
        (!delta.is_empty()).then_some(delta)
    }

    /// The same for everything at once: `snapshot` gets the closed copies and the places, and from now on the deltas
    /// start from it. It takes the pending deltas of every reader to be applied before.
    pub fn snapshot(&mut self, snapshot: &mut Snapshot, readers: &dyn Readers, dismissals: &Dismissals, now: i64) {
        let mut delta = Delta::default();
        let listed: HashSet<&str> = snapshot.sessions.iter().map(|s| s.id.as_str()).collect();
        let live = self.members.iter().filter(|(id, member)| member.here == Here::Live && !listed.contains(id.as_str()));
        delta.sessions_removed.extend(live.map(|(id, _)| id.clone()));
        // a full view: listed as removed too, so what it does not bring is left over
        delta.sessions_removed.extend(listed.iter().map(|id| id.to_string()));
        for view in &mut snapshot.sessions {
            let agents = std::mem::take(&mut view.agents);
            delta.agents_upserted.extend(agents.into_iter().map(|agent| (view.id.clone(), agent)));
            delta.sessions_upserted.push(view.clone());
        }
        self.apply(delta, readers, dismissals, now);
        for view in &mut snapshot.sessions {
            *view = self.members[&view.id].shown();
        }
        let copies = self.members.values().filter(|member| member.here == Here::Copy);
        snapshot.sessions.extend(copies.map(|member| member.view.clone()));
        snapshot.places = self.tasks.values().filter_map(|task| task.shown.clone()).collect();
        snapshot.places.sort_by(|a, b| a.started_at.cmp(&b.started_at).then_with(|| a.id.cmp(&b.id)));
    }

    /// When a task may change hands by time alone.
    pub fn deadline(&self) -> Option<i64> {
        self.tasks.values().filter_map(|task| task.due).min()
    }

    pub fn tick(&mut self, dismissals: &Dismissals, now: i64) -> Option<Delta> {
        let due = |task: &Task| task.due.is_some_and(|due| due <= now);
        let places: Vec<String> = self.tasks.iter().filter(|(_, task)| due(task)).map(|(id, _)| id.clone()).collect();
        let mut delta = Delta::default();
        for place in places {
            self.settle(&place, dismissals, now, &mut delta);
        }
        (!delta.is_empty()).then_some(delta)
    }

    /// The linked worktrees with a live session whose sessions of before were not looked for in some of these shelves,
    /// with their roots and which ones.
    fn wanted<'a>(&'a self, shelves: &'a [usize]) -> impl Iterator<Item = (&'a String, &'a Route, Vec<usize>)> {
        self.tasks.iter().filter_map(|(place, task)| {
            let missing: Vec<usize> = shelves.iter().copied().filter(|at| !task.searched.contains(at)).collect();
            if missing.is_empty() {
                return None;
            }
            let members = || task.members.iter().filter_map(|id| self.members.get(id));
            let live = |m: &Member| m.here == Here::Live && m.view.status != SessionStatus::Closed;
            let tree = members().filter_map(|m| m.spot.as_ref()?.task.as_ref()).find(|tree| tree.id == *place)?;
            members().any(live).then_some((place, &tree.root, missing))
        })
    }

    /// What the next search looks for, and in which shelves: the tasks that miss others wait for theirs.
    fn take_wanted(&mut self, shelves: &[usize]) -> (Vec<(String, Route)>, Vec<usize>) {
        let first = self.wanted(shelves).next().map(|(.., missing)| missing).unwrap_or_default();
        let same = self.wanted(shelves).filter(|(.., missing)| *missing == first);
        let wanted: Vec<(String, Route)> = same.map(|(place, root, _)| (place.clone(), root.clone())).collect();
        for (place, _) in &wanted {
            if let Some(task) = self.tasks.get_mut(place) {
                task.searched.extend(&first);
            }
        }
        (wanted, first)
    }

    /// The linked worktree where a folder is.
    fn tree_of(&self, folder: &Folder) -> Option<String> {
        locate(folder, &*self.disk, self.home.as_ref()).task.map(|tree| tree.id)
    }

    /// Adds to each task what was found for it, next to what other shelves had: once per session, the newest first.
    fn recover(&mut self, found: BTreeMap<String, Vec<Past>>, dismissals: &Dismissals, now: i64) -> Option<Delta> {
        let mut delta = Delta::default();
        for (place, mut past) in found {
            let Some(task) = self.tasks.get_mut(&place) else { continue };
            for one in &mut past {
                one.worked_at = one.worked_at.map(|at| at.min(now));
            }
            let since = now.saturating_sub(PAST_AGE_MS);
            // what is in the app says more than its file
            past.retain(|one| !self.members.contains_key(&one.id) && one.worked_at.is_some_and(|at| at >= since));
            past.append(&mut task.past);
            past.sort_by(|a, b| b.worked_at.cmp(&a.worked_at).then_with(|| a.id.cmp(&b.id)));
            let mut seen = HashSet::new();
            past.retain(|one| seen.insert(one.id.clone()));
            task.past = past;
            self.settle(&place, dismissals, now, &mut delta);
        }
        (!delta.is_empty()).then_some(delta)
    }

    /// The sessions of a place, with the last sign each one had if it already left the app. Nothing for a place that
    /// is not there.
    pub fn sessions_of(&self, place: &str) -> Option<Vec<(String, Option<i64>)>> {
        let task = self.tasks.get(place)?;
        Some(task.members.iter().map(|id| (id.clone(), self.members[id].left_at())).collect())
    }

    /// The last sign of a closed copy, which no reader knows. Nothing for any other session.
    pub fn copy_left_at(&self, id: &str) -> Option<i64> {
        self.members.get(id).filter(|member| member.here == Here::Copy)?.left_at()
    }

    /// In a linked worktree a notice says the project and the task. The id stays the one of the session that waits.
    /// Of two projects with the same name, it says the folder above as the window does. An agent launched through Orca
    /// is in the task of whoever launched it, whatever its own folder is: that one is what the notice opens.
    pub fn name_waits(&self, mut waits: Vec<WaitEntry>) -> Vec<WaitEntry> {
        for wait in &mut waits {
            let spot = self.members.get(root(&self.links, &wait.session_id)).and_then(|member| member.spot.as_ref());
            if let Some((spot, name)) = spot.and_then(|spot| Some((spot, spot.task.as_ref()?.name.as_ref()?))) {
                let project = spot.project.as_ref().map(|project| match &project.hint {
                    Some(hint) if self.has_twin(project) => format!("{} · {hint}", project.name),
                    _ => project.name.clone(),
                });
                wait.title = task_title(project.as_deref(), name);
            }
        }
        waits
    }

    fn has_twin(&self, project: &ProjectView) -> bool {
        let mut shown = self.tasks.values().filter_map(|task| task.shown.as_ref()?.project.as_ref());
        shown.any(|other| other.name == project.name && other.id != project.id)
    }

    fn forget(&mut self, id: &str) {
        if let Some(member) = self.members.remove(id) {
            if let Some(task) = self.tasks.get_mut(&member.place) {
                task.members.remove(id);
            }
        }
    }

    /// The ones that already left go with a task that is dismissed. Without this, one that launched an agent of another
    /// task could still keep it.
    fn forget_dismissed(&mut self, place: &str, dismissals: &Dismissals, delta: &mut Delta) {
        let Some(task) = self.tasks.get(place) else { return };
        let left = |id: &&String| self.members[*id].here != Here::Live && dismissals.get(id).is_some();
        for id in task.members.iter().filter(left).cloned().collect::<Vec<_>>() {
            if self.members[&id].here == Here::Copy {
                delta.sessions_removed.push(id.clone());
            }
            self.forget(&id);
        }
    }

    /// Asks the reader about a session with news.
    fn refresh(&mut self, id: &str, readers: &dyn Readers) {
        let Some(member) = self.members.get_mut(id) else { return };
        let old = std::mem::replace(&mut member.trace, readers.trace(id));
        if !Arc::ptr_eq(&old.launches, &member.trace.launches) {
            for claim in member.trace.launches.iter() {
                self.proofs.note(claim.mark, |proof| proof.called(id, claim));
                self.claimed_news.insert(claim.mark);
            }
        }
        if let Some(mark) = member.trace.mark.filter(|mark| old.mark != Some(*mark)) {
            self.proofs.note(mark, |proof| proof.first.add(id.to_owned()));
        }
        if member.spot.is_none() {
            member.spot = self.spots.get(id).cloned();
        }
        if member.spot.is_none() {
            if let Some(folder) = readers.folder(id) {
                let spot = locate(&folder, &*self.disk, self.home.as_ref());
                member.spot = Some(spot.clone());
                if self.spot_order.len() >= MAX_SPOTS {
                    if let Some(oldest) = self.spot_order.pop_front() {
                        self.spots.remove(&oldest);
                    }
                }
                self.spot_order.push_back(id.to_owned());
                self.spots.insert(id.to_owned(), spot);
            }
        }
    }

    /// The first message of a session is read a moment after the session, and that alone is no news of it. While a
    /// launch has nobody, the sessions of that time without a mark are asked again.
    fn ask_marks(&mut self, readers: &dyn Readers, news: &BTreeSet<String>) {
        let claims = self.members.values().flat_map(|member| member.trace.launches.iter());
        let mut missing: HashSet<Mark> = claims.map(|claim| claim.mark).collect();
        if missing.is_empty() {
            return;
        }
        for mark in self.members.values().filter_map(|member| member.trace.mark) {
            missing.remove(&mark);
        }
        for (id, member) in &mut self.members {
            let near = |mark: &Mark| member.view.started_at.abs_diff(mark.at()) <= LAUNCH_NEAR_MS as u64;
            if member.here == Here::Live && member.trace.mark.is_none() && !news.contains(id) && missing.iter().any(near) {
                member.trace.mark = readers.trace(id).mark;
                if let Some(mark) = member.trace.mark {
                    self.proofs.note(mark, |proof| proof.first.add(id.clone()));
                }
            }
        }
    }

    /// Who launched whom: the mark of the first message of a single session is the one that a single call got. Both the
    /// one that launched and its call have to be here still.
    fn find_links(&self) -> Links {
        let mut links = Links::new();
        for (id, member) in &self.members {
            let Some((session, claim)) = member.trace.mark.and_then(|mark| self.proofs.launcher(mark)) else { continue };
            // one of the trail is not on screen: nothing can hang from it
            let launcher = self.members.get(session).filter(|launcher| launcher.here != Here::Trail);
            if launcher.is_some_and(|launcher| launcher.trace.launches.contains(claim)) {
                links.insert(id.clone(), LaunchedBy { session_id: session.clone(), agent_id: claim.agent.clone() });
            }
        }
        let circles: Vec<String> = links.keys().filter(|id| in_circle(&links, id)).cloned().collect();
        links.retain(|id, _| !circles.contains(id));
        links
    }

    /// Puts each session with news in its place, and the ones whose launch was proven or is not any more. A launched
    /// one goes with whoever launched it, and from there with the first of all.
    fn settle_links(&mut self, news: &BTreeSet<String>, touched: &mut BTreeSet<String>, delta: &mut Delta) {
        let links = self.find_links();
        let before = std::mem::replace(&mut self.links, links);
        // One that left and was here only as an agent goes when its launcher does. One of the trail has no island to
        // hang, and its leg was not one. Others may hang from the ones that go, so it is looked at again without them.
        loop {
            let over = |(id, member): &(&String, &Member)| match member.here {
                Here::Live => false,
                Here::Copy => before.contains_key(*id) && !self.links.contains_key(*id),
                Here::Trail => self.links.contains_key(*id),
            };
            let gone: Vec<String> = self.members.iter().filter(over).map(|(id, _)| id.clone()).collect();
            if gone.is_empty() {
                break;
            }
            for id in gone {
                if self.members[&id].here == Here::Copy {
                    delta.sessions_removed.push(id.clone());
                }
                touched.insert(self.members[&id].place.clone());
                self.forget(&id);
            }
            self.links = self.find_links();
        }
        let mut ids: BTreeSet<String> = news.clone();
        ids.extend(before.keys().chain(self.links.keys()).cloned());
        for id in ids {
            let Some(member) = self.members.get(&id) else { continue };
            let link = self.links.get(&id);
            let first = root(&self.links, &id);
            let task = self.members[first].spot.as_ref().and_then(|spot| spot.task.as_ref());
            let place = task.map_or_else(|| first.to_owned(), |tree| tree.id.clone());
            let moved = member.place != place || before.get(&id) != link;
            if !moved && !news.contains(&id) {
                continue;
            }
            let (link, Some(member)) = (link.cloned(), self.members.get_mut(&id)) else { continue };
            let old = std::mem::replace(&mut member.place, place.clone());
            member.view.place_id = Some(place.clone());
            member.view.launched_by = link;
            if moved {
                if member.here != Here::Trail && delta.sessions_upserted.iter().all(|view| view.id != id) {
                    delta.sessions_upserted.push(member.header());
                }
                if let Some(task) = self.tasks.get_mut(&old) {
                    task.members.remove(&id);
                    // it may have been the first one
                    task.started = i64::MAX;
                    touched.insert(old);
                }
            }
            let new = || Task {
                members: BTreeSet::new(),
                shown: None,
                started: i64::MAX,
                cut: 0,
                lost: 0,
                due: None,
                past: Vec::new(),
                searched: BTreeSet::new(),
            };
            self.tasks.entry(place.clone()).or_insert_with(new).members.insert(id);
            touched.insert(place);
        }
    }

    /// The task's own dismissal says where its way starts. A session that is its own task has none: its entry goes away
    /// as soon as it works again.
    fn cut_of(place: &str, dismissals: &Dismissals) -> i64 {
        if is_task_id(place) { dismissals.get(place).map_or(0, |entry| entry.at) } else { 0 }
    }

    /// The sessions of a place that leave stay as closed copies, and everything goes when none is left alive.
    fn depart(&mut self, place: &str, leaving: &HashSet<String>, dismissals: &Dismissals, delta: &mut Delta) {
        let Some(task) = self.tasks.get_mut(place) else { return };
        let ids: Vec<String> = task.members.iter().cloned().collect();
        if !ids.iter().any(|id| self.members[id].here == Here::Live && !leaving.contains(id)) {
            for id in ids {
                if self.members.remove(&id).is_some_and(|member| member.here != Here::Trail) {
                    delta.sessions_removed.push(id);
                }
            }
            if self.tasks.remove(place).is_some_and(|task| task.shown.is_some()) {
                delta.places_removed.push(place.to_owned());
            }
            return;
        }
        for id in ids.iter().filter(|id| leaving.contains(*id)) {
            let Some(member) = self.members.get_mut(id).filter(|member| member.here == Here::Live) else { continue };
            let agents = member.shown().agents;
            close(&mut member.view);
            member.here = Here::Copy;
            member.shut = false;
            delta.sessions_upserted.push(member.header());
            let changed = member.view.agents.iter().zip(&agents).filter(|(now, before)| now != before);
            delta.agents_upserted.extend(changed.map(|(agent, _)| (id.clone(), agent.clone())));
        }
        self.trim(place, Self::cut_of(place, dismissals), delta);
    }

    /// Brings a place up to date after its sessions changed.
    fn settle(&mut self, place: &str, dismissals: &Dismissals, now: i64, delta: &mut Delta) {
        self.shut(place, delta);
        let cut = Self::cut_of(place, dismissals);
        let Some(task) = self.tasks.get_mut(place) else { return };
        let mut members: Vec<&Member> = task.members.iter().map(|id| &self.members[id]).collect();
        members.sort_by(|a, b| (a.view.started_at, &a.view.id).cmp(&(b.view.started_at, &b.view.id)));
        // a launched one has no leg and never has the task: whoever launched it is always among the others
        let (launched, members): (Vec<_>, Vec<_>) = members.into_iter().partition(|m| self.links.contains_key(&m.view.id));
        let mut turns: Vec<Turns> = members.iter().map(|member| member.turns(cut)).collect();
        if cut > 0 && turns.iter().all(|turns| turns.list.is_empty()) {
            // it worked just before the dismissal and that was read after it: only its last sign counts
            for (member, turns) in members.iter().zip(&mut turns).filter(|(m, t)| m.here == Here::Live && !t.unanswered) {
                let (last, at) = (member.turns(i64::MIN).list.pop(), member.view.last_activity_at);
                turns.list.extend(last.map(|turn| Turn { started: at, last: at, joined: false, ..turn }));
            }
        }

        let started = members.iter().zip(&turns).map(|(member, turns)| {
            let first = turns.list.first().map(|turn| turn.started);
            let view = &member.view;
            if view.started_at >= cut { view.started_at } else { first.unwrap_or(view.last_activity_at.max(cut)) }
        });
        let started = started.min().unwrap_or(now);
        task.started = if task.cut == cut { task.started.min(started) } else { started };
        task.cut = cut;

        // A session found on disk only adds its leg: not if another one launched it. Those and the dismissed ones
        // take no room among the ones that are kept.
        let mut launchers: HashMap<Mark, Vec<&str>> = HashMap::new();
        for one in &task.past {
            for mark in &one.launched {
                launchers.entry(*mark).or_default().push(&one.id);
            }
        }
        let by_another = |one: &Past| {
            one.first_message.flatten().is_some_and(|mark| {
                self.proofs.claimed(mark, &one.id)
                    || launchers.get(&mark).is_some_and(|by| by.iter().any(|id| *id != one.id))
            })
        };
        let found = task.past.iter().filter(|one| !by_another(one));
        let mut found: Vec<(&Past, Turns)> = found.filter_map(|one| Some((one, one.turns(cut, dismissals)?))).collect();
        // not kept in `task.started`: one that goes takes its hour with it
        let began = found.iter().filter_map(|(_, turns)| Some(turns.list.first()?.started)).min();
        let started_at = began.map_or(task.started, |began| began.min(task.started));
        // they come the newest first
        let unseen = found.len().saturating_sub(MAX_TRAIL);
        found.truncate(MAX_TRAIL);
        let (found, old): (Vec<&Past>, Vec<Turns>) = found.into_iter().unzip();

        let holder = holder(&members, &turns, now);
        let quiet_at = members.iter().filter(|member| member.at_work(now)).map(|m| m.view.last_activity_at + QUIET_MS);
        task.due = if members.len() > 1 { quiet_at.filter(|at| *at > now).min() } else { None };

        turns.extend(old);
        let all = legs(&turns);
        let skipped = all.len().saturating_sub(MAX_LEGS);
        let shown = all.iter().enumerate().skip(skipped).map(|(index, leg)| {
            let (session_id, tool, on) = match members.get(leg.who) {
                Some(member) => {
                    let on = member.busy() && all[index + 1..].iter().all(|later| later.who != leg.who);
                    let tool = ToolTag { id: member.view.tool.id.clone(), label: member.view.tool.label.clone() };
                    (member.view.id.clone(), tool, on)
                }
                None => {
                    let one = found[leg.who - members.len()];
                    (one.id.clone(), one.tool.clone(), false)
                }
            };
            LegView {
                session_id,
                tool,
                model: leg.model.as_deref().map(str::to_owned),
                started_at: leg.started,
                ended_at: (!on).then_some(leg.last),
                partial: leg.partial,
            }
        });
        let spot = members[holder].spot.as_ref();
        let view = PlaceView {
            id: place.to_owned(),
            name: spot.and_then(|spot| spot.task.as_ref()).and_then(|tree| tree.name.clone()),
            branch: members[holder].trace.branch.as_deref().and_then(clean_branch),
            project: spot.and_then(|spot| spot.project.clone()),
            started_at,
            holder_id: members[holder].view.id.clone(),
            session_ids: members.iter().filter(|m| m.here != Here::Trail).chain(&launched).map(|m| m.view.id.clone()).collect(),
            legs: shown.collect(),
            more_legs: task.lost.saturating_add(u32::try_from(skipped + unseen).unwrap_or(u32::MAX)),
        };
        if task.shown.as_ref() != Some(&view) {
            delta.places_upserted.push(view.clone());
            task.shown = Some(view);
        }
    }

    /// Closes the agents of a session as soon as it says it is closed, if its task goes on without it. Its reader
    /// only does it when the session leaves the app. If it comes back before that, they return as they were.
    fn shut(&mut self, place: &str, delta: &mut Delta) {
        let Some(task) = self.tasks.get(place) else { return };
        let closed = |member: &Member| member.view.status == SessionStatus::Closed;
        let goes_on = task.members.iter().any(|id| self.members[id].here == Here::Live && !closed(&self.members[id]));
        for id in &task.members {
            let Some(member) = self.members.get_mut(id).filter(|member| member.here == Here::Live) else { continue };
            let before = member.shut;
            member.shut = closed(member) && (before || goes_on);
            let news = delta.sessions_upserted.iter().any(|view| view.id == *id)
                || delta.agents_upserted.iter().any(|(session, _)| session == id);
            if before == member.shut && !(news && member.shut) {
                continue;
            }
            delta.sessions_upserted.retain(|view| view.id != *id);
            delta.agents_upserted.retain(|(session, _)| session != id);
            let mut view = member.shown();
            let agents = std::mem::take(&mut view.agents);
            delta.sessions_upserted.push(view);
            delta.agents_upserted.extend(agents.into_iter().map(|agent| (id.clone(), agent)));
        }
    }

    /// Keeps the closed sessions of a task within bounds: the first session never goes, the launched ones go before
    /// the ones of the task, and the oldest go first. One with agents that it launched on screen stays while they do, and
    /// a launched one leaves no trail.
    fn trim(&mut self, place: &str, cut: i64, delta: &mut Delta) {
        let Some(task) = self.tasks.get_mut(place) else { return };
        loop {
            let of = |here: Here| task.members.iter().map(|id| &self.members[id]).filter(move |m| m.here == here);
            let own = task.members.iter().filter(|id| !self.links.contains_key(*id));
            let first = own.min_by_key(|id| (self.members[*id].view.started_at, *id));
            let holds = |id: &str| task.members.iter().any(|other| self.links.get(other).is_some_and(|by| by.session_id == id));
            let oldest = |here: Here| {
                let others = of(here).filter(|member| Some(&member.view.id) != first && !holds(&member.view.id));
                let order = |member: &&Member| {
                    let own = !self.links.contains_key(&member.view.id);
                    (own, member.view.last_activity_at, member.view.id.clone())
                };
                others.min_by_key(order).map(|member| member.view.id.clone())
            };
            let extra = (of(Here::Copy).count() > MAX_COPIES).then(|| oldest(Here::Copy)).flatten();
            if let Some(id) = extra {
                delta.sessions_removed.push(id.clone());
                delta.sessions_upserted.retain(|view| view.id != id);
                delta.agents_upserted.retain(|(session, _)| *session != id);
                if self.links.remove(&id).is_some() {
                    task.members.remove(&id);
                    self.members.remove(&id);
                    continue;
                }
                let Some(member) = self.members.get_mut(&id) else { return };
                member.here = Here::Trail;
                // the model of a tool without turns is read from its main agent
                member.view.agents.retain(|agent| agent.id == "main");
                member.view.tasks = None;
                member.view.role_totals = Vec::new();
            } else if of(Here::Trail).count() > MAX_TRAIL {
                let Some(id) = oldest(Here::Trail) else { return };
                let turns: Vec<Turns> = task.members.iter().map(|id| self.members[id].turns(cut)).collect();
                let who = task.members.iter().position(|member| *member == id);
                let gone = legs(&turns).iter().filter(|leg| Some(leg.who) == who).count();
                task.lost = task.lost.saturating_add(u32::try_from(gone).unwrap_or(u32::MAX));
                task.members.remove(&id);
                self.members.remove(&id);
            } else {
                return;
            }
        }
    }
}

/// Who has the task: of the sessions at work, the one that began first, so another that starts meanwhile does not take
/// it. One stopped by a limit or without signs for a while counts only if nobody else works. Without any at work, the
/// one with the latest turn, even closed.
fn holder(members: &[&Member], turns: &[Turns], now: i64) -> usize {
    let present = || members.iter().enumerate().filter(|(_, member)| member.here != Here::Trail);
    let at_work = present().filter(|(_, member)| member.at_work(now)).min_by_key(|(who, member)| {
        let stuck = member.trace.blocked || now - member.view.last_activity_at >= QUIET_MS;
        (stuck, work_started(&turns[*who]).unwrap_or(member.view.started_at), *who)
    });
    let latest = || {
        let last = |who: usize| turns[who].list.last().map(|turn| turn.started);
        present().filter_map(|(who, _)| last(who).map(|at| (at, who))).max().map(|(_, who)| who)
    };
    let newest = || present().filter(|(_, m)| m.here == Here::Live).max_by_key(|(_, m)| m.view.last_activity_at);
    at_work.map(|(who, _)| who).or_else(latest).or_else(|| newest().map(|(who, _)| who)).unwrap_or(0)
}
