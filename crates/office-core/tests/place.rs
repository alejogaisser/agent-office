//! Tasks and projects (docs/plan/tarea-unica.md, slice 5). Every folder, name and id here is invented.
use office_core::codex::{IncrementalReader, UPDATE_BYTES};
use office_core::notify::WaitEntry;
use office_core::place::{valid_place_id, Book, Disk, Folder, LocalDisk, Look, Readers, Trace, Turns, MAX_COPIES, MAX_LEGS};
use office_core::{
    Activity, Config, Delta, Dismissals, Informs, Office, PlaceView, ProcessProbe, ProjectView, SessionStatus, SessionView,
    Snapshot, ToolView, WaitReason,
};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const NOW: i64 = 1_797_978_753_000;
const MIN: i64 = 60_000;
const CODEX: &str = "codex:01a29fe2-1111-4111-8111-111111111111";
const CLAUDE: &str = "207bc342-2222-4222-8222-222222222222";
const CLAUDE2: &str = "307bc342-3333-4333-8333-333333333333";

// ---- a disk that is not there, and counts ------------------------------------

#[derive(Clone, Default)]
struct FakeDisk {
    entries: Arc<Mutex<HashMap<String, (bool, Vec<u8>)>>>,
    links: Arc<Mutex<HashSet<String>>>,
    calls: Arc<Mutex<Vec<String>>>,
    asked: Arc<Mutex<Vec<usize>>>,
}

fn key(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\").to_lowercase()
}

impl FakeDisk {
    fn folder(&self, path: &str) {
        let path = PathBuf::from(path);
        for dir in path.ancestors() {
            self.entries.lock().unwrap().entry(key(dir)).or_insert((true, Vec::new()));
        }
    }

    fn file(&self, path: &str, text: impl Into<Vec<u8>>) {
        let path = PathBuf::from(path);
        self.folder(path.parent().unwrap().to_str().unwrap());
        self.entries.lock().unwrap().insert(key(&path), (false, text.into()));
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

impl Disk for FakeDisk {
    fn is_fixed(&self, drive: char) -> bool {
        drive.eq_ignore_ascii_case(&'c')
    }

    fn look(&self, path: &Path) -> Look {
        let key = key(path);
        self.calls.lock().unwrap().push(key.clone());
        if self.links.lock().unwrap().contains(&key) {
            return Look::Other;
        }
        match self.entries.lock().unwrap().get(&key) {
            None => Look::Missing,
            Some((true, _)) => Look::Folder,
            Some((false, _)) => Look::File,
        }
    }

    fn head(&self, path: &Path, max: usize) -> Option<Vec<u8>> {
        let key = key(path);
        self.calls.lock().unwrap().push(key.clone());
        self.asked.lock().unwrap().push(max);
        self.entries.lock().unwrap().get(&key).map(|(_, bytes)| bytes[..bytes.len().min(max)].to_vec())
    }
}

/// An invented path in the shape of this system.
fn at(path: &str) -> String {
    if cfg!(windows) {
        format!("C:\\{}", path.replace('/', "\\"))
    } else {
        format!("/{path}")
    }
}

// ---- readers and sessions ------------------------------------------------------

#[derive(Default)]
struct Reads {
    folders: HashMap<String, String>,
    traces: HashMap<String, Trace>,
}

impl Readers for Reads {
    fn folder(&self, id: &str) -> Option<Folder> {
        Folder::new(self.folders.get(id)?)
    }

    fn trace(&self, id: &str) -> Trace {
        self.traces.get(id).cloned().unwrap_or_default()
    }
}

fn agent(id: &str, activity: &str, last: i64) -> serde_json::Value {
    json!({
        "id": id, "parentId": if id == "main" { None } else { Some("main") },
        "role": {"key": "boss", "label": "Main", "color": "#000000", "room": "boss"},
        "activity": activity, "toolName": "Bash", "target": "PRIV-COMANDO",
        "activitySince": last, "startedAt": NOW, "lastActivityAt": last, "spawnDepth": 0, "model": "qwen3:8b",
        "tokens": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "context": 0, "partial": true},
    })
}

fn session(id: &str, started: i64, last: i64, status: &str) -> SessionView {
    let codex = id.starts_with("codex:");
    let tool = if codex { ToolView::new("codex", "Codex", &[Informs::Status]) } else { ToolView::new("claude", "Claude", &[]) };
    let main = if status == "working" { "running" } else { "waiting" };
    serde_json::from_value(json!({
        "id": id, "tool": tool, "title": "x", "project": "x", "cwd": "", "status": status, "source": "mtime",
        "startedAt": started, "lastActivityAt": last, "agents": [agent("main", main, last)], "archivedDone": 0,
    }))
    .unwrap()
}

/// A turn of a model: asked, answered and, with `end`, closed at the second time.
fn turn(turns: &mut Turns, from: i64, to: i64, model: &str, end: bool) {
    turns.ask(from);
    turns.answer(from + 1, Some(model));
    turns.touch(to);
    if end {
        turns.end();
    }
}

fn whole(sessions: Vec<SessionView>) -> Delta {
    let mut delta = Delta::default();
    for mut s in sessions {
        let agents = std::mem::take(&mut s.agents);
        delta.agents_upserted.extend(agents.into_iter().map(|a| (s.id.clone(), a)));
        delta.sessions_upserted.push(s);
    }
    delta
}

/// What the window does with a delta (`store.ts`).
#[derive(Default, Debug, PartialEq)]
struct Seen {
    sessions: BTreeMap<String, SessionView>,
    places: BTreeMap<String, PlaceView>,
}

impl Seen {
    fn apply(&mut self, delta: &Delta) {
        for id in &delta.sessions_removed {
            self.sessions.remove(id);
        }
        for head in &delta.sessions_upserted {
            let agents = self.sessions.get(&head.id).map(|s| s.agents.clone()).unwrap_or_default();
            self.sessions.insert(head.id.clone(), SessionView { agents, ..head.clone() });
        }
        for (id, a) in &delta.agents_upserted {
            let s = self.sessions.get_mut(id).expect("agent of an unknown session");
            match s.agents.iter_mut().find(|known| known.id == a.id) {
                Some(known) => *known = a.clone(),
                None => s.agents.push(a.clone()),
            }
        }
        for (id, a) in &delta.agents_removed {
            if let Some(s) = self.sessions.get_mut(id) {
                s.agents.retain(|known| known.id != *a);
            }
        }
        for id in &delta.places_removed {
            assert!(self.places.remove(id).is_some(), "a place that was never sent");
        }
        for place in &delta.places_upserted {
            self.places.insert(place.id.clone(), place.clone());
        }
    }

    fn of(snapshot: &Snapshot) -> Seen {
        let mut seen = Seen::default();
        for s in &snapshot.sessions {
            assert!(seen.sessions.insert(s.id.clone(), s.clone()).is_none(), "repeated session");
        }
        for p in &snapshot.places {
            assert!(seen.places.insert(p.id.clone(), p.clone()).is_none(), "repeated place");
        }
        seen
    }

    fn sorted(mut self) -> Seen {
        self.sessions.values_mut().for_each(|s| s.agents.sort_by(|a, b| a.id.cmp(&b.id)));
        self
    }
}

/// A book over an invented worktree, with whoever follows its deltas.
struct Bench {
    book: Book,
    reads: Reads,
    dismissals: Dismissals,
    seen: Seen,
    disk: FakeDisk,
}

impl Bench {
    fn new() -> Bench {
        let disk = FakeDisk::default();
        disk.folder(&at("dev/agent-office/.git"));
        disk.file(&at("wt/relevo/.git"), format!("gitdir: {}\n", at("dev/agent-office/.git/worktrees/relevo")));
        let book = Book::new(Box::new(disk.clone()), None);
        Bench { book, reads: Reads::default(), dismissals: Dismissals::default(), seen: Seen::default(), disk }
    }

    fn relay(&mut self, id: &str) -> &mut Turns {
        self.reads.folders.insert(id.into(), at("wt/relevo"));
        self.reads.traces.entry(id.into()).or_default().turns.get_or_insert_with(Turns::default)
    }

    fn send(&mut self, delta: Delta, now: i64) -> Option<Delta> {
        let out = self.book.apply(delta, &self.reads, &self.dismissals, now);
        if let Some(delta) = &out {
            self.seen.apply(delta);
        }
        out
    }

    fn show(&mut self, sessions: Vec<SessionView>, now: i64) -> Option<Delta> {
        self.send(whole(sessions), now)
    }

    fn gone(&mut self, id: &str, now: i64) -> Option<Delta> {
        self.send(Delta { sessions_removed: vec![id.into()], ..Delta::default() }, now)
    }

    fn task(&self) -> &PlaceView {
        let mut tasks = self.seen.places.values().filter(|p| p.id.starts_with("task:"));
        let task = tasks.next().expect("a task");
        assert!(tasks.next().is_none());
        task
    }

    fn way(&self) -> String {
        let leg = |leg: &office_core::LegView| format!("{} {}", leg.tool.label, leg.model.as_deref().unwrap_or("-"));
        self.task().legs.iter().map(leg).collect::<Vec<_>>().join(" → ")
    }
}

/// Where a folder leads: the id of the task, its name and the project.
fn spot(disk: impl Disk + 'static, home: Option<&Path>, folder: &str) -> PlaceView {
    let mut book = Book::new(Box::new(disk), home);
    let reads = Reads { folders: HashMap::from([(CLAUDE.into(), folder.into())]), ..Reads::default() };
    let delta = book.apply(whole(vec![session(CLAUDE, NOW, NOW, "idle")]), &reads, &Dismissals::default(), NOW).unwrap();
    assert_eq!(delta.sessions_upserted[0].place_id.as_ref(), Some(&delta.places_upserted[0].id));
    delta.places_upserted[0].clone()
}

// ---- AC9, AC46, AC48, AC49: worktrees and projects on a real disk ---------------

struct Repos {
    _tmp: tempfile::TempDir,
    root: PathBuf,
}

impl Repos {
    /// `PRIV-CASA/dev/app` with the worktrees `una` and `dos`, a second clone, a bare one and a submodule.
    fn new() -> Repos {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("PRIV-CASA");
        let repos = Repos { _tmp: tmp, root };
        for dir in ["dev/app/.git", "dev/app/src/ui", "orca/app/.git", "sin-git/algo", "app/.git"] {
            repos.dir(dir);
        }
        repos.link("wt/una", &repos.path("dev/app/.git/worktrees/una"));
        repos.dir("wt/una/src/ui");
        repos.link("wt/dos", &repos.path("dev/app/.git/worktrees/dos").replace('\\', "/"));
        repos.dir("bares/motor.git");
        repos.link("wt/motor-a", &repos.path("bares/motor.git/worktrees/motor-a"));
        repos.link("wt/motor-b", &repos.path("bares/motor.git/worktrees/motor-b"));
        repos.link("dev/app/libs/sub", "../../.git/modules/libs/sub");
        repos
    }

    fn path(&self, dir: &str) -> String {
        self.root.join(dir).to_str().unwrap().to_owned()
    }

    fn dir(&self, dir: &str) {
        std::fs::create_dir_all(self.root.join(dir)).unwrap();
    }

    fn link(&self, dir: &str, target: &str) {
        self.dir(dir);
        std::fs::write(self.root.join(dir).join(".git"), format!("gitdir: {target}\n")).unwrap();
    }

    fn spot(&self, dir: &str) -> PlaceView {
        spot(LocalDisk, Some(&self.root), &self.path(dir))
    }
}

fn names(place: &PlaceView) -> (&str, Option<&str>) {
    let project = place.project.as_ref().expect("a project");
    (&project.name, project.hint.as_deref())
}

#[test]
fn ac9_a_linked_worktree_is_a_task_from_any_folder_in_it() {
    let repos = Repos::new();
    let root = repos.spot("wt/una");
    assert!(root.id.starts_with("task:") && valid_place_id(&root.id), "{}", root.id);
    assert_eq!(root.name.as_deref(), Some("una"));
    assert_eq!(repos.spot("wt/una/src/ui").id, root.id);
    // the same folder written another way
    let folder = repos.path("wt/una");
    let mut others = vec![format!("{folder}/"), format!("{folder}/src/..")];
    if cfg!(windows) {
        others.extend([folder.replace('\\', "/"), folder.to_uppercase()]);
    }
    for other in others {
        assert_eq!(spot(LocalDisk, None, &other).id, root.id, "{other}");
    }
    assert_ne!(repos.spot("wt/dos").id, root.id);

    // Codex and Claude together, one of them from a folder inside
    let mut book = Book::new(Box::new(LocalDisk), Some(&repos.root));
    let mut reads = Reads::default();
    reads.folders.insert(CODEX.into(), repos.path("wt/una/src/ui"));
    reads.folders.insert(CLAUDE.into(), folder);
    let both = whole(vec![session(CODEX, NOW, NOW, "idle"), session(CLAUDE, NOW + 1, NOW + 1, "idle")]);
    let delta = book.apply(both, &reads, &Dismissals::default(), NOW).unwrap();
    assert_eq!(delta.places_upserted.len(), 1);
    assert_eq!(delta.places_upserted[0].session_ids, [CODEX, CLAUDE]);
}

#[test]
fn ac9_anywhere_else_a_session_is_its_own_task() {
    let repos = Repos::new();
    for dir in ["dev/app", "dev/app/src/ui", "sin-git/algo", "dev/app/libs/sub", "no-existe/nada", ""] {
        let place = repos.spot(dir);
        assert_eq!((place.id.as_str(), place.name), (CLAUDE, None), "{dir}");
    }
    // no folder at all
    let mut book = Book::new(Box::new(LocalDisk), None);
    let delta = book.apply(whole(vec![session(CLAUDE, NOW, NOW, "idle")]), &Reads::default(), &Dismissals::default(), NOW);
    let place = &delta.unwrap().places_upserted[0];
    assert_eq!((place.id.as_str(), &place.project), (CLAUDE, &None));
}

#[test]
fn ac46_a_project_is_the_repository() {
    let repos = Repos::new();
    let project = |dir: &str| repos.spot(dir).project.map(|p| p.id);
    let app = project("dev/app").unwrap();
    assert!(app.starts_with("proj:") && app.len() == 21);
    for dir in ["wt/una", "wt/dos", "dev/app/src/ui"] {
        assert_eq!(project(dir).as_ref(), Some(&app), "{dir}");
    }
    assert_ne!(project("orca/app").unwrap(), app);
    assert_eq!(names(&repos.spot("dev/app")), ("app", Some("dev")));
    assert_eq!(names(&repos.spot("orca/app")), ("app", Some("orca")));

    assert_eq!(project("wt/motor-a"), project("wt/motor-b"));
    assert_eq!(names(&repos.spot("wt/motor-a")), ("motor", Some("bares")));

    let sub = repos.spot("dev/app/libs/sub");
    assert_ne!(sub.project.as_ref().unwrap().id, app);
    assert_eq!(names(&sub), ("sub", Some("app")));
    assert_eq!(project("sin-git/algo"), None);

    // the layout of a repository with its data in `.bare`, and a submodule in a folder called `worktrees`
    repos.link("todo/rama", &repos.path("todo/.bare/worktrees/rama"));
    assert_eq!(names(&repos.spot("todo/rama")).0, "todo");
    repos.link("dev/app/worktrees/x", "../../.git/modules/worktrees/x");
    assert_eq!(repos.spot("dev/app/worktrees/x").id, CLAUDE);
    // deeper, inside another submodule, and checked out in a worktree of the repository
    for (dir, target) in [
        ("dev/app/libs/worktrees/x", "dev/app/.git/modules/libs/worktrees/x"),
        ("dev/app/libs/sub/worktrees/x", "dev/app/.git/modules/libs/sub/modules/worktrees/x"),
        ("wt/una/libs/worktrees/x", "dev/app/.git/worktrees/una/modules/libs/worktrees/x"),
    ] {
        repos.link(dir, &repos.path(target));
        let place = repos.spot(dir);
        assert_eq!((place.id.as_str(), names(&place).0), (CLAUDE, "x"), "{dir}");
    }
    // while a worktree of a submodule is a task
    repos.link("wt/rama-de-sub", &repos.path("dev/app/.git/modules/libs/sub/worktrees/rama-de-sub"));
    let task = repos.spot("wt/rama-de-sub");
    assert!(task.id.starts_with("task:"));
    assert_eq!(task.project, sub.project);
}

#[test]
fn ac48_the_folder_of_the_user_is_never_a_name() {
    let repos = Repos::new();
    // right under the folder of the user: no hint
    assert_eq!(names(&repos.spot("app")), ("app", None));
    // the folder of the user as a repository is no project, nor is anything loose in it
    repos.dir(".git");
    for dir in ["", "sin-git/algo"] {
        assert_eq!(repos.spot(dir).project, None, "{dir}");
    }
    repos.link("wt/casa", &repos.path(".git/worktrees/casa"));
    let place = repos.spot("wt/casa");
    assert_eq!((place.name.as_deref(), place.project), (Some("casa"), None));

    let disk = FakeDisk::default();
    for (repo, hint) in [("Users/PRIV-OTRO/app", None), ("app", None), ("x/app", Some("x"))] {
        disk.folder(&at(&format!("{repo}/.git")));
        assert_eq!(names(&spot(disk.clone(), None, &at(repo))), ("app", hint), "{repo}");
    }
    // the root of a disk has no name
    disk.folder(&at(".git"));
    assert_eq!(spot(disk, None, &at("suelta")).project, None);
}

#[test]
fn ac48_a_user_is_hidden_however_its_folder_is_written() {
    let project = |common: &str| {
        let disk = FakeDisk::default();
        disk.file(&at("wt/y/.git"), format!("gitdir: {common}/.git/worktrees/y"));
        let place = spot(disk, None, &at("wt/y"));
        assert_eq!(place.name.as_deref(), Some("y"), "{common}: the task stays");
        place.project.map(|project| (project.name, project.hint))
    };
    for user in [
        "/home/PRIV-U",
        "/Users/PRIV-U",
        "C:/Users/PRIV-U",
        "/mnt/c/Users/PRIV-U",
        "/mnt/D/users/PRIV-U",
        "/cygdrive/c/Users/PRIV-U",
        "/c/Users/PRIV-U",
        "//servidor/Users/PRIV-U",
        "//servidor/home/PRIV-U",
        "//servidor/C$/Users/PRIV-U",
        "//wsl.localhost/Ubuntu/home/PRIV-U",
        "//wsl$/Ubuntu/mnt/c/Users/PRIV-U",
    ] {
        assert_eq!(project(user), None, "{user}");
        assert_eq!(project(&format!("{user}/app")), Some(("app".into(), None)), "{user}");
        assert_eq!(project(&format!("{user}/dev/app")), Some(("app".into(), Some("dev".into()))), "{user}");
    }
    // `home` in a drive of Windows is any folder
    for home in ["C:/home/proj", "/mnt/c/home/proj"] {
        assert_eq!(project(home), Some(("proj".into(), Some("home".into()))), "{home}");
    }
}

#[cfg(windows)]
#[test]
fn ac48_a_folder_called_home_in_a_drive_is_like_any_other() {
    let disk = FakeDisk::default();
    disk.folder(r"C:\home\proj\.git");
    disk.file(r"C:\home\rama\.git", r"gitdir: C:\home\proj\.git\worktrees\rama");
    assert_eq!(names(&spot(disk.clone(), None, r"C:\home\proj")), ("proj", Some("home")));
    let task = spot(disk, None, r"C:\home\rama");
    assert!(task.id.starts_with("task:"));
    assert_eq!((task.name.as_deref(), names(&task).0), (Some("rama"), "proj"));
}

#[test]
fn ac49_a_deleted_worktree_keeps_its_place_until_a_restart() {
    let repos = Repos::new();
    let mut reads = Reads::default();
    for id in [CODEX, CLAUDE] {
        reads.folders.insert(id.into(), repos.path("wt/una"));
    }
    let none = Dismissals::default();
    let mut book = Book::new(Box::new(LocalDisk), Some(&repos.root));
    let first = whole(vec![session(CODEX, NOW, NOW, "idle"), session(CLAUDE, NOW, NOW, "idle")]);
    let before = book.apply(first, &reads, &none, NOW).unwrap().places_upserted.remove(0);
    std::fs::remove_dir_all(repos.root.join("wt/una")).unwrap();
    let later = book.apply(whole(vec![session(CODEX, NOW, NOW + MIN, "idle")]), &reads, &none, NOW + MIN).unwrap();
    assert_eq!(later.sessions_upserted[0].place_id.as_ref(), Some(&before.id));
    // also for a session that leaves the app and comes back
    for id in [CODEX, CLAUDE] {
        book.apply(Delta { sessions_removed: vec![id.into()], ..Delta::default() }, &reads, &none, NOW + MIN);
    }
    let back = book.apply(whole(vec![session(CLAUDE, NOW, NOW + MIN, "idle")]), &reads, &none, NOW + MIN).unwrap();
    assert_eq!((&back.places_upserted[0].id, &back.places_upserted[0].project), (&before.id, &before.project));

    // after a restart each one is on its own, with the project only if a folder above is a repository
    assert_eq!((repos.spot("wt/una").id.as_str(), repos.spot("wt/una").project), (CLAUDE, None));
    let inside = repos.spot("dev/app/borrada/adentro");
    assert_eq!((inside.id.as_str(), names(&inside).0), (CLAUDE, "app"));
}

// ---- AC10, AC47: what is never looked at ------------------------------------------

#[test]
fn ac10_a_path_that_is_not_of_a_local_disk_is_not_looked_at() {
    let mut folders = vec!["//servidor/recurso/x", "relativa/x", "./x", "x"];
    if cfg!(windows) {
        folders.extend([
            r"\\servidor\recurso\x",
            r"\\?\UNC\servidor\recurso\x",
            r"\\?\C:\wt\relevo",
            r"\\.\C:\wt\relevo",
            r"\\.\pipe\x",
            r"\/servidor\recurso\x",
            r"/\servidor/recurso/x",
            r"\??\C:\wt\relevo",
            r"Z:\wt\relevo",
            r"C:wt\relevo",
            r"\wt\relevo",
            "/wt/relevo",
            r"C:\wt\NUL\x",
            r"C:\wt\com1.txt\x",
            r"C:\wt\relevo:oculto\x",
            r"C:\wt\relevo. \x",
            "C:\\wt\\rel\nevo",
            "file://servidor/x",
        ]);
    }
    for folder in folders {
        let bench = Bench::new();
        assert_eq!(spot(bench.disk.clone(), None, folder).id, CLAUDE, "{folder:?}");
        assert_eq!(bench.disk.calls(), Vec::<String>::new(), "{folder:?}");
    }
    // the same disk does answer for a good one
    assert!(spot(Bench::new().disk, None, &at("wt/relevo")).id.starts_with("task:"));
}

#[test]
fn ac47_only_the_folder_of_the_session_and_the_ones_above_are_looked_at() {
    for (target, project) in [
        // the root of a share has no name, like the one of a disk
        (r"\\servidor\x\.git\worktrees\y", None),
        (r"\\servidor\recurso\x\.git\worktrees\y", Some("x")),
        ("//servidor/recurso/x/.git/worktrees/y", Some("x")),
        (r"\\?\UNC\servidor\recurso\x\.git\worktrees\y", Some("x")),
        ("../../../../x/.git/worktrees/y", Some("x")),
    ] {
        let disk = FakeDisk::default();
        disk.file(&at("wt/y/.git"), format!("gitdir: {target}"));
        disk.folder(&at("wt/y/src"));
        let place = spot(disk.clone(), None, &at("wt/y/src"));
        assert_eq!(place.name.as_deref(), Some("y"), "{target}");
        assert_eq!(place.project.map(|p| (p.name, p.hint)), project.map(|name| (name.to_owned(), None)), "{target}");
        let folder = at("wt/y/src").to_lowercase().replace('/', "\\");
        let calls = disk.calls();
        assert!(!calls.is_empty());
        for call in calls {
            let looked = call.strip_suffix("\\.git").unwrap_or(&call);
            assert!(folder == looked || folder.starts_with(&format!("{looked}\\")), "{target}: {call}");
        }
        assert_eq!(*disk.asked.lock().unwrap(), [1024]);
    }
}

#[test]
fn nothing_behind_a_link_is_looked_at() {
    let bench = Bench::new();
    bench.disk.links.lock().unwrap().insert(at("wt").replace('/', "\\").to_lowercase());
    assert_eq!(spot(bench.disk.clone(), None, &at("wt/relevo")).id, CLAUDE);
    assert_eq!(bench.disk.calls().len(), 1);

    let bench = Bench::new();
    bench.disk.links.lock().unwrap().insert(at("wt/relevo/.git").replace('/', "\\").to_lowercase());
    assert_eq!(spot(bench.disk.clone(), None, &at("wt/relevo")).project, None);
    assert!(bench.disk.asked.lock().unwrap().is_empty());
}

#[cfg(windows)]
#[test]
fn a_real_junction_is_not_followed() {
    let repos = Repos::new();
    let (link, target) = (repos.path("puente"), repos.path("wt"));
    let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J", &link, &target]).output().unwrap();
    assert!(made.status.success());
    assert_eq!(LocalDisk.look(Path::new(&link)), Look::Other);
    assert_eq!(repos.spot("puente/una").id, CLAUDE);
}

#[test]
fn a_broken_or_endless_git_file_is_no_worktree() {
    let good = at("dev/agent-office/.git/worktrees/relevo");
    let long = format!("gitdir: {}{good}", " ".repeat(1100));
    let deep = format!("gitdir: {}", at(&"a/".repeat(400)));
    for text in ["", "gitdir:", "gitdir: ", "otra cosa", long.as_str(), deep.as_str(), "gitdir: C:x", "gitdir: \u{1}"] {
        let disk = FakeDisk::default();
        disk.file(&at("wt/relevo/.git"), text);
        let place = spot(disk, None, &at("wt/relevo"));
        assert_eq!((place.id.as_str(), place.project), (CLAUDE, None), "{:?}", text.get(..20.min(text.len())));
    }
    let disk = FakeDisk::default();
    disk.file(&at("wt/relevo/.git"), vec![0xff; 40]);
    assert_eq!(spot(disk, None, &at("wt/relevo")).id, CLAUDE);
    // a long tail after the first line does not matter
    let disk = FakeDisk::default();
    disk.file(&at("wt/relevo/.git"), format!("gitdir: {good}\r\n{}", "x".repeat(5000)));
    assert!(spot(disk, None, &at("wt/relevo")).id.starts_with("task:"));
}

#[test]
fn git_is_looked_for_up_to_32_folders() {
    for (depth, found) in [(31, true), (32, false)] {
        let bench = Bench::new();
        let folder = at(&format!("wt/relevo{}", "/a".repeat(depth)));
        bench.disk.folder(&folder);
        assert_eq!(spot(bench.disk.clone(), None, &folder).id.starts_with("task:"), found, "{depth}");
    }
    let bench = Bench::new();
    assert_eq!(spot(bench.disk.clone(), None, &at(&"a/".repeat(1000))).id, CLAUDE);
    assert!(bench.disk.calls().is_empty());
}

#[test]
fn the_folder_is_looked_at_once_per_session() {
    let mut bench = Bench::new();
    turn(bench.relay(CLAUDE), NOW, NOW, "claude-opus-5-5", false);
    bench.show(vec![session(CLAUDE, NOW, NOW, "working")], NOW);
    let calls = bench.disk.calls().len();
    assert!(calls > 0);
    for n in 1..50 {
        bench.show(vec![session(CLAUDE, NOW, NOW + n, "working")], NOW + n);
    }
    assert_eq!(bench.disk.calls().len(), calls);
}

#[cfg(windows)]
#[test]
fn the_ids_kept_on_disk_do_not_change() {
    let place = spot(Bench::new().disk, None, r"C:\WT\Relevo\");
    // FNV-1a 64 of `c:\wt\relevo` and of `c:\dev\agent-office\.git`
    let fnv = |text: &str| text.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100000001b3));
    assert_eq!(format!("{:016x}", fnv("a")), "af63dc4c8601ec8c", "the published test vector");
    assert_eq!(place.id, format!("task:{:016x}", fnv(r"c:\wt\relevo")));
    assert_eq!(place.project.unwrap().id, format!("proj:{:016x}", fnv(r"c:\dev\agent-office\.git")));
}

#[test]
fn only_the_shape_of_a_place_is_a_place_id() {
    for id in ["task:0123456789abcdef", CLAUDE, CODEX] {
        assert!(valid_place_id(id), "{id}");
    }
    for id in ["task:", "task:0123456789ABCDEF", "task:0123456789abcde", "task:0123456789abcdef0", "task:../../../../etc", "task:0123456789abcde\n", "", "../x", "a b"] {
        assert!(!valid_place_id(id), "{id:?}");
    }
}

// ---- AC11, AC12: the way of a task and who has it -----------------------------------

#[test]
fn ac11_the_six_ways() {
    const OPUS: &str = "claude-opus-5-5";
    const SONNET: &str = "claude-sonnet-5-5";
    const GPT: &str = "gpt-6.2-sol";
    type Rows<'a> = &'a [(&'a str, i64, i64, &'a str)];
    let cases: [(&str, Rows, &str); 6] = [
        ("relay", &[(CODEX, 0, 5, GPT), (CLAUDE, 6, 9, OPUS)], "Codex gpt-6.2-sol → Claude claude-opus-5-5"),
        (
            "back to the first",
            &[(CODEX, 0, 5, GPT), (CLAUDE, 6, 9, OPUS), (CODEX, 10, 12, GPT)],
            "Codex gpt-6.2-sol → Claude claude-opus-5-5 → Codex gpt-6.2-sol",
        ),
        // Codex goes on without a pause around the turns of Claude
        (
            "at the same time",
            &[(CODEX, 0, 10, GPT), (CLAUDE, 3, 6, OPUS), (CODEX, 11, 20, GPT), (CLAUDE, 7, 9, OPUS)],
            "Codex gpt-6.2-sol → Claude claude-opus-5-5",
        ),
        ("another model", &[(CLAUDE, 0, 5, OPUS), (CLAUDE, 6, 9, SONNET)], "Claude claude-opus-5-5 → Claude claude-sonnet-5-5"),
        ("turns in a row", &[(CLAUDE, 0, 5, OPUS), (CLAUDE, 6, 9, OPUS), (CLAUDE, 30, 31, OPUS)], "Claude claude-opus-5-5"),
        ("two of Claude", &[(CLAUDE, 0, 5, OPUS), (CLAUDE2, 6, 9, OPUS)], "Claude claude-opus-5-5 → Claude claude-opus-5-5"),
    ];
    for (name, rows, way) in cases {
        let mut bench = Bench::new();
        let mut ends: BTreeMap<&str, (i64, i64)> = BTreeMap::new();
        for (id, from, to, model) in rows {
            turn(bench.relay(id), NOW + from * MIN, NOW + to * MIN, model, true);
            let span = ends.entry(id).or_insert((*from, *to));
            span.1 = *to;
        }
        let sessions = ends.iter().map(|(id, (from, to))| session(id, NOW + from * MIN, NOW + to * MIN, "idle"));
        bench.show(sessions.collect(), NOW + 60 * MIN);
        assert_eq!(bench.way(), way, "{name}");
        let task = bench.task();
        assert_eq!((task.started_at, task.more_legs), (NOW, 0), "{name}");
        assert!(task.legs.iter().all(|leg| leg.ended_at.is_some() && !leg.partial), "{name}");
        assert!(task.legs.windows(2).all(|pair| pair[0].started_at <= pair[1].started_at), "{name}");
    }
}

#[test]
fn a_long_way_shows_the_newest_legs_and_counts_the_rest() {
    let mut bench = Bench::new();
    for n in 0..20 {
        let id = if n % 2 == 0 { CODEX } else { CLAUDE };
        turn(bench.relay(id), NOW + n * MIN, NOW + n * MIN + 5, "m", true);
    }
    bench.show(vec![session(CODEX, NOW, NOW, "idle"), session(CLAUDE, NOW, NOW, "idle")], NOW + 30 * MIN);
    assert_eq!((bench.task().legs.len(), bench.task().more_legs), (MAX_LEGS, 8));
    assert_eq!(bench.task().legs[0].started_at, NOW + 8 * MIN);
}

#[test]
fn a_tool_without_turns_is_a_single_leg() {
    let mut bench = Bench::new();
    bench.reads.folders.insert(CODEX.into(), at("wt/relevo"));
    bench.show(vec![session(CODEX, NOW, NOW + MIN, "idle")], NOW + MIN);
    let task = bench.task();
    assert_eq!((task.legs.len(), task.legs[0].started_at, task.legs[0].ended_at), (1, NOW, Some(NOW + MIN)));
    assert_eq!((task.legs[0].model.as_deref(), task.holder_id.as_str()), (Some("qwen3:8b"), CODEX));
}

/// `who` works since `from`, with its last sign at `last`.
fn working(bench: &mut Bench, who: &str, from: i64, last: i64) -> SessionView {
    turn(bench.relay(who), from, last, "m", false);
    session(who, from, last, "working")
}

#[test]
fn ac12_who_starts_meanwhile_does_not_take_the_task() {
    let mut bench = Bench::new();
    let first = working(&mut bench, CLAUDE, NOW, NOW + 3 * MIN);
    let second = working(&mut bench, CODEX, NOW + 2 * MIN, NOW + 3 * MIN);
    bench.show(vec![first.clone(), second.clone()], NOW + 3 * MIN);
    assert_eq!(bench.task().holder_id, CLAUDE);
    assert!(bench.task().legs.iter().all(|leg| leg.ended_at.is_none()));

    // a message of the user in the middle of the work does not make it newer
    turn(bench.relay(CLAUDE), NOW + 3 * MIN + 10, NOW + 4 * MIN, "m", false);
    bench.show(vec![first.clone()], NOW + 4 * MIN);
    assert_eq!(bench.task().holder_id, CLAUDE);
    assert_eq!(bench.task().legs.len(), 2);

    // stopped by a limit
    bench.reads.traces.get_mut(CLAUDE).unwrap().blocked = true;
    bench.show(vec![first.clone()], NOW + 4 * MIN);
    assert_eq!(bench.task().holder_id, CODEX);
    // ... but if nobody else works it still has it
    bench.relay(CODEX).end();
    bench.show(vec![SessionView { status: SessionStatus::Idle, ..second }], NOW + 5 * MIN);
    assert_eq!(bench.task().holder_id, CLAUDE);
}

#[test]
fn ac12_ten_quiet_minutes_give_the_task_away_by_time_alone() {
    let mut bench = Bench::new();
    let first = working(&mut bench, CLAUDE, NOW, NOW);
    bench.show(vec![first], NOW);
    assert_eq!(bench.book.deadline(), None, "alone there is nobody to give it to");
    let second = working(&mut bench, CODEX, NOW + 5 * MIN, NOW + 9 * MIN);
    bench.show(vec![second], NOW + 9 * MIN);
    assert_eq!(bench.task().holder_id, CLAUDE);
    assert_eq!(bench.book.deadline(), Some(NOW + 10 * MIN));
    assert!(bench.book.tick(&bench.dismissals, NOW + 10 * MIN - 1).is_none());
    let delta = bench.book.tick(&bench.dismissals, NOW + 10 * MIN).unwrap();
    assert_eq!((delta.places_upserted.len(), delta.places_upserted[0].holder_id.as_str()), (1, CODEX));
    assert_eq!(bench.book.deadline(), Some(NOW + 19 * MIN));
    assert!(bench.book.tick(&bench.dismissals, NOW + 19 * MIN).is_some(), "both quiet: back to the first");
    assert_eq!(bench.book.deadline(), None);
}

#[test]
fn ac12_a_line_without_an_answer_changes_nothing() {
    let mut bench = Bench::new();
    turn(bench.relay(CODEX), NOW, NOW + MIN, "gpt-6.2-sol", true);
    turn(bench.relay(CLAUDE), NOW + 2 * MIN, NOW + 3 * MIN, "claude-opus-5-5", true);
    bench.show(vec![session(CODEX, NOW, NOW + MIN, "idle"), session(CLAUDE, NOW, NOW + 3 * MIN, "idle")], NOW + 3 * MIN);
    let before = bench.task().clone();
    assert_eq!(before.holder_id, CLAUDE);
    // `/model`: the session looks busy and nobody answered
    bench.relay(CODEX).ask(NOW + 5 * MIN);
    bench.show(vec![session(CODEX, NOW, NOW + 5 * MIN, "working")], NOW + 5 * MIN);
    assert_eq!(bench.task(), &before);
    bench.relay(CODEX).answer(NOW + 6 * MIN, Some("gpt-6.2-sol"));
    bench.show(vec![session(CODEX, NOW, NOW + 6 * MIN, "working")], NOW + 6 * MIN);
    assert_eq!((bench.task().holder_id.as_str(), bench.task().legs.len()), (CODEX, 3));
}

/// Codex begins between the last sign of Claude and what arrives next, in the middle of its turn.
#[test]
fn ac12_what_arrives_in_the_middle_of_a_turn_is_part_of_it() {
    for (what, arrives) in [("a request", Turns::ask as fn(&mut Turns, i64)), ("a line of the tool", Turns::note)] {
        for together in [false, true] {
            let mut bench = Bench::new();
            let first = working(&mut bench, CLAUDE, NOW, NOW + MIN);
            bench.show(vec![first], NOW + MIN);
            if together {
                let second = working(&mut bench, CODEX, NOW + 2 * MIN, NOW + 3 * MIN);
                bench.show(vec![second], NOW + 3 * MIN);
            }
            let before = bench.task().clone();
            assert_eq!(before.legs.len(), 1 + usize::from(together));
            arrives(bench.relay(CLAUDE), NOW + 4 * MIN);
            bench.show(vec![session(CLAUDE, NOW, NOW + 4 * MIN, "working")], NOW + 4 * MIN);
            assert_eq!(bench.task(), &before, "{what}, together {together}");
            assert_eq!((before.holder_id.as_str(), before.legs[0].ended_at), (CLAUDE, None));
            bench.relay(CLAUDE).answer(NOW + 5 * MIN, Some("m"));
            bench.show(vec![session(CLAUDE, NOW, NOW + 5 * MIN, "working")], NOW + 5 * MIN);
            assert_eq!(bench.task(), &before, "answered: {what}, together {together}");
        }
    }
}

#[test]
fn ac12_a_turn_that_was_cut_does_not_take_the_task_back_with_its_old_hour() {
    type Cut = fn(&mut Turns, i64);
    // the last one leaves no trace: only the quiet time says it
    let cuts: [(&str, Cut, i64); 3] =
        [("limit", |turns, _| turns.cut(), 5), ("user", |turns, at| turns.interrupt(at), 5), ("silence", |_, _| {}, 11)];
    for (name, cut, back) in cuts {
        let mut bench = Bench::new();
        let first = working(&mut bench, CLAUDE, NOW, NOW + MIN);
        cut(bench.relay(CLAUDE), NOW + MIN);
        bench.reads.traces.get_mut(CLAUDE).unwrap().blocked = name == "limit";
        let second = working(&mut bench, CODEX, NOW + 2 * MIN, NOW + back * MIN);
        bench.show(vec![first, second], NOW + 11 * MIN);
        assert_eq!(bench.task().holder_id, CODEX, "{name}");
        let at = NOW + back * MIN + 10;
        bench.reads.traces.get_mut(CLAUDE).unwrap().blocked = false;
        bench.relay(CLAUDE).ask(at);
        bench.show(vec![session(CLAUDE, NOW, at, "working")], at);
        assert_eq!(bench.task().holder_id, CODEX, "{name}, asked");
        bench.relay(CLAUDE).answer(at + 10, Some("m"));
        bench.show(vec![session(CLAUDE, NOW, at + 10, "working")], at + 10);
        assert_eq!(bench.task().holder_id, CODEX, "{name}, answered");
        assert_eq!(bench.way(), "Claude m → Codex m → Claude m", "{name}");
        // and when Codex ends, it has it
        bench.relay(CODEX).end();
        bench.show(vec![session(CODEX, NOW, at + 20, "idle")], at + 20);
        assert_eq!(bench.task().holder_id, CLAUDE, "{name}");
    }
}

#[test]
fn ac12_an_idle_status_before_ten_quiet_minutes_keeps_the_task() {
    let mut bench = Bench::new();
    let first = working(&mut bench, CLAUDE, NOW, NOW);
    let second = working(&mut bench, CODEX, NOW + MIN, NOW + 6 * MIN);
    bench.show(vec![SessionView { status: SessionStatus::Idle, ..first }, second], NOW + 6 * MIN);
    assert_eq!(bench.task().holder_id, CLAUDE);
    assert_eq!(bench.task().legs[0].ended_at, Some(NOW + 1), "the leg still says what the session shows");
    assert_eq!(bench.book.deadline(), Some(NOW + 10 * MIN));
    let delta = bench.book.tick(&bench.dismissals, NOW + 10 * MIN).unwrap();
    assert_eq!(delta.places_upserted[0].holder_id, CODEX);

    // one that ended its turn does not wait for that
    let mut bench = Bench::new();
    let first = working(&mut bench, CLAUDE, NOW, NOW);
    bench.relay(CLAUDE).end();
    let second = working(&mut bench, CODEX, NOW + MIN, NOW + 6 * MIN);
    bench.show(vec![SessionView { status: SessionStatus::Idle, ..first }, second], NOW + 6 * MIN);
    assert_eq!(bench.task().holder_id, CODEX);
}

#[test]
fn a_live_leg_sends_nothing_on_every_line() {
    let mut bench = Bench::new();
    let view = working(&mut bench, CLAUDE, NOW, NOW);
    bench.show(vec![view], NOW);
    for n in 1..5 {
        bench.relay(CLAUDE).touch(NOW + n);
        let delta = bench.show(vec![session(CLAUDE, NOW, NOW + n, "working")], NOW + n).unwrap();
        assert!(delta.places_upserted.is_empty());
    }
}

// ---- AC13: a session that leaves while its task goes on -------------------------------

fn with_agents(mut view: SessionView, agents: &[(&str, &str)]) -> SessionView {
    let last = view.last_activity_at;
    view.agents.extend(agents.iter().map(|(id, activity)| serde_json::from_value(agent(id, activity, last)).unwrap()));
    view
}

fn relayed() -> Bench {
    let mut bench = Bench::new();
    let mut first = working(&mut bench, CODEX, NOW, NOW + MIN);
    first.wait = serde_json::from_value(json!({"reason": "permission", "since": NOW})).unwrap();
    first.wait_detail = serde_json::from_value(
        json!({"kind": "tool", "tool": "Bash", "command": "PRIV-COMANDO", "target": null, "truncated": false}),
    )
    .unwrap();
    first.wait_tool_use_id = Some("toolu_1".into());
    let second = working(&mut bench, CLAUDE, NOW + 2 * MIN, NOW + 3 * MIN);
    bench.show(vec![with_agents(first, &[("a", "done"), ("b", "running")]), second], NOW + 3 * MIN);
    bench
}

#[test]
fn ac13_the_one_that_leaves_stays_as_a_closed_copy() {
    let mut bench = relayed();
    let delta = bench.gone(CODEX, NOW + 4 * MIN).unwrap();
    assert!(delta.sessions_removed.is_empty() && delta.agents_removed.is_empty());
    let copy = &bench.seen.sessions[CODEX];
    assert_eq!((copy.status, copy.wait, &copy.wait_detail, &copy.wait_tool_use_id), (SessionStatus::Closed, None, &None, &None));
    let agents: Vec<_> = copy.agents.iter().map(|a| (a.id.as_str(), a.activity, &a.target, &a.tool_name)).collect();
    assert_eq!(
        agents,
        [("main", Activity::Sleeping, &None, &None), ("a", Activity::Done, &None, &None), ("b", Activity::Sleeping, &None, &None)]
    );
    assert!(!serde_json::to_string(copy).unwrap().contains("PRIV-COMANDO"));
    let task = bench.task();
    assert_eq!(task.session_ids, [CODEX, CLAUDE]);
    assert_eq!((task.holder_id.as_str(), task.legs[0].ended_at, task.legs[1].ended_at), (CLAUDE, Some(NOW + MIN), None));
    assert_eq!(bench.book.sessions_of(&task.id).unwrap(), [(CLAUDE.to_string(), None), (CODEX.to_string(), Some(NOW + MIN))]);
    // the same news twice is no news
    assert!(bench.gone(CODEX, NOW + 5 * MIN).is_none());
}

#[test]
fn ac13_coming_back_leaves_no_agent_over_nor_twice() {
    let mut bench = relayed();
    bench.gone(CODEX, NOW + 4 * MIN);
    turn(bench.relay(CODEX), NOW + 6 * MIN, NOW + 7 * MIN, "m", false);
    let back = with_agents(session(CODEX, NOW, NOW + 7 * MIN, "working"), &[("b", "done"), ("c", "running")]);
    let delta = bench.show(vec![back.clone()], NOW + 7 * MIN).unwrap();
    assert_eq!(delta.agents_removed, [(CODEX.to_string(), "a".to_string())]);
    let ids: Vec<&str> = bench.seen.sessions[CODEX].agents.iter().map(|a| a.id.as_str()).collect();
    assert_eq!(ids, ["main", "b", "c"]);
    assert_eq!(bench.seen.sessions[CODEX].agents, back.agents);
    assert_eq!(bench.seen.sessions[CODEX].status, SessionStatus::Working);
    assert_eq!(bench.task().legs.len(), 3, "it went on after the other one began");
    assert_eq!(bench.task().holder_id, CLAUDE, "and does not take the task with its old hour");

    // out and in within one delta, as `Office` does when it finds a closed session again
    let mut both = whole(vec![with_agents(session(CODEX, NOW, NOW + 8 * MIN, "idle"), &[("c", "done")])]);
    both.sessions_removed.push(CODEX.into());
    let delta = bench.send(both, NOW + 8 * MIN).unwrap();
    assert!(delta.sessions_removed.is_empty());
    let ids: Vec<&str> = bench.seen.sessions[CODEX].agents.iter().map(|a| a.id.as_str()).collect();
    assert_eq!(ids, ["main", "c"]);
}

/// Its process ended and it is still in the app for a while.
#[test]
fn ac13_a_session_that_says_it_is_closed_has_its_agents_closed() {
    let mut bench = relayed();
    let raw = bench.seen.sessions[CODEX].clone();
    let shut = |bench: &Bench| {
        let seen = &bench.seen.sessions[CODEX];
        assert_eq!((seen.status, seen.wait, &seen.wait_detail), (SessionStatus::Closed, None, &None));
        let agents: Vec<_> = seen.agents.iter().map(|a| (a.activity, a.target.is_none() && a.tool_name.is_none())).collect();
        agents == [(Activity::Sleeping, true), (Activity::Done, true), (Activity::Sleeping, true)]
    };
    let header = |status: SessionStatus| SessionView { status, wait: None, wait_detail: None, agents: vec![], ..raw.clone() };
    bench.show(vec![header(SessionStatus::Closed)], NOW + 4 * MIN);
    assert!(shut(&bench));
    // news of an agent meanwhile, and a snapshot, say the same
    let late = Delta { agents_upserted: vec![(CODEX.into(), raw.agents[2].clone())], ..Delta::default() };
    bench.send(late, NOW + 4 * MIN + 1);
    assert!(shut(&bench));
    let closed = SessionView { agents: raw.agents.clone(), ..header(SessionStatus::Closed) };
    let claude = bench.seen.sessions[CLAUDE].clone();
    let mut all = Snapshot { sessions: vec![closed, claude], ..Snapshot::default() };
    bench.book.snapshot(&mut all, &bench.reads, &bench.dismissals, NOW + 4 * MIN + 2);
    assert_eq!(Seen::of(&all).sessions[CODEX], bench.seen.sessions[CODEX]);

    // it comes back: every agent as its reader has it, even if none of them is news
    bench.show(vec![header(SessionStatus::Working)], NOW + 4 * MIN + 3);
    assert_eq!(bench.seen.sessions[CODEX].agents, raw.agents);
    assert_eq!(bench.seen.sessions[CODEX].status, SessionStatus::Working);

    // closed again, it stays so when the other one closes too, and when it leaves
    bench.show(vec![header(SessionStatus::Closed)], NOW + 5 * MIN);
    let other = SessionView { status: SessionStatus::Closed, agents: vec![], ..bench.seen.sessions[CLAUDE].clone() };
    bench.show(vec![other.clone()], NOW + 5 * MIN);
    assert!(shut(&bench));
    bench.show(vec![SessionView { status: SessionStatus::Working, ..other }], NOW + 5 * MIN);
    bench.gone(CODEX, NOW + 6 * MIN);
    assert!(shut(&bench));
    assert!(bench.book.copy_left_at(CODEX).is_some());
}

#[test]
fn a_closed_session_on_its_own_is_shown_as_its_reader_says() {
    let mut bench = Bench::new();
    let first = working(&mut bench, CLAUDE, NOW, NOW);
    let agents = first.agents.clone();
    bench.show(vec![SessionView { status: SessionStatus::Closed, ..first }], NOW + MIN);
    assert_eq!(bench.seen.sessions[CLAUDE].agents, agents);
}

#[test]
fn the_task_goes_with_its_last_live_session_and_frees_everything() {
    let mut bench = relayed();
    bench.gone(CODEX, NOW + 4 * MIN);
    let task = bench.task().id.clone();
    let delta = bench.gone(CLAUDE, NOW + 5 * MIN).unwrap();
    assert_eq!(delta.places_removed, std::slice::from_ref(&task));
    assert_eq!(delta.sessions_removed.iter().collect::<HashSet<_>>().len(), 2);
    assert!(delta.sessions_upserted.is_empty(), "no copy is made of the last one");
    assert_eq!(bench.seen, Seen::default());
    assert_eq!(bench.book.sessions_of(&task), None);
    assert_eq!(bench.book.copy_left_at(CODEX), None);
}

#[test]
fn copies_are_capped_and_the_first_session_stays() {
    let mut bench = Bench::new();
    let id = |n: i64| format!("{n:08}-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    let total = 60;
    for n in 0..total {
        let view = working(&mut bench, &id(n), NOW + n * MIN, NOW + n * MIN + 1);
        bench.show(vec![view], NOW + n * MIN + 1);
        if n > 0 {
            bench.gone(&id(n - 1), NOW + n * MIN + 2);
        }
        let task = bench.task();
        assert!(task.session_ids.len() <= MAX_COPIES + 1);
        assert_eq!(task.session_ids[0], id(0), "the first one is the centre");
        assert!(task.session_ids.contains(&task.holder_id));
        assert_eq!(task.legs.len() + task.more_legs as usize, n as usize + 1, "no leg is lost from the count");
        let listed: Vec<&String> = bench.seen.sessions.keys().collect();
        assert_eq!(listed, task.session_ids.iter().collect::<Vec<_>>());
    }
    // the ones of the trail are bounded too
    assert!(bench.book.sessions_of(&bench.task().id.clone()).unwrap().len() <= MAX_COPIES + 1 + 32);
    // one that only had its leg left can come back
    let back = working(&mut bench, &id(50), NOW + 90 * MIN, NOW + 90 * MIN);
    bench.show(vec![back], NOW + 90 * MIN);
    assert!(bench.task().session_ids.contains(&id(50)));
}

#[test]
fn a_session_that_learns_its_folder_late_moves_to_its_task() {
    let mut bench = Bench::new();
    let view = working(&mut bench, CLAUDE, NOW, NOW);
    let folder = bench.reads.folders.remove(CLAUDE).unwrap();
    bench.show(vec![view.clone()], NOW);
    assert_eq!(bench.seen.sessions[CLAUDE].place_id.as_deref(), Some(CLAUDE));
    bench.reads.folders.insert(CLAUDE.into(), folder);
    // only an agent changed: the header goes along because its place did
    let news = Delta { agents_upserted: vec![(CLAUDE.into(), view.agents[0].clone())], ..Delta::default() };
    let delta = bench.send(news, NOW + 1).unwrap();
    assert_eq!(delta.places_removed, [CLAUDE]);
    assert_eq!(bench.seen.sessions[CLAUDE].place_id.as_ref(), Some(&bench.task().id));
}

/// Whoever only follows the deltas ends with what a snapshot says, whatever happens.
#[test]
fn following_the_deltas_is_the_same_as_asking_for_everything() {
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut roll = move |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed >> 8) % n
    };
    let ids: Vec<String> = (0..10).map(|n| if n % 2 == 0 { format!("codex:s{n}") } else { format!("s{n}") }).collect();
    let mut bench = Bench::new();
    let mut live: BTreeMap<String, SessionView> = BTreeMap::new();
    let mut now = NOW;
    for (n, id) in ids.iter().enumerate() {
        turn(bench.relay(id), NOW, NOW, "m", true);
        if n >= 8 {
            bench.reads.folders.insert(id.clone(), at("dev/agent-office"));
        }
    }
    let (mut copies, mut returns) = (0, 0);
    for step in 0..1_500 {
        now += roll(90_000) as i64;
        let id = &ids[roll(10) as usize];
        match roll(8) {
            0..=2 => {
                live.remove(id);
                bench.gone(id, now);
                copies += usize::from(bench.book.copy_left_at(id).is_some());
            }
            3 => {
                if let Some(delta) = bench.book.tick(&bench.dismissals, now) {
                    bench.seen.apply(&delta);
                }
            }
            _ => {
                turn(bench.relay(id), now, now, ["m", "n"][roll(2) as usize], roll(2) == 0);
                let mut view = session(id, NOW, now, ["idle", "working", "closed"][roll(3) as usize]);
                for n in 0..3 {
                    if roll(2) == 0 {
                        view = with_agents(view, &[(["a", "b", "c"][n], ["done", "running"][roll(2) as usize])]);
                    }
                }
                returns += usize::from(bench.book.copy_left_at(id).is_some());
                // a reader sends everything the first time and only what changed after that
                let mut delta = whole(vec![view.clone()]);
                if let Some(old) = live.insert(id.clone(), view.clone()) {
                    delta.agents_upserted.retain(|(_, a)| !old.agents.contains(a));
                    let gone = old.agents.iter().filter(|a| view.agents.iter().all(|b| b.id != a.id));
                    delta.agents_removed = gone.map(|a| (id.clone(), a.id.clone())).collect();
                }
                bench.send(delta, now);
            }
        }
        let places: HashSet<_> = bench.seen.sessions.values().filter_map(|s| s.place_id.clone()).collect();
        assert_eq!(places, bench.seen.places.keys().cloned().collect(), "step {step}");
        if step % 5 == 0 {
            let mut all = Snapshot { sessions: live.values().cloned().collect(), ..Snapshot::default() };
            // time alone may give the task to another one: that news travels with `tick`
            if let Some(delta) = bench.book.tick(&bench.dismissals, now) {
                bench.seen.apply(&delta);
            }
            bench.book.snapshot(&mut all, &bench.reads, &bench.dismissals, now);
            let seen = Seen { sessions: bench.seen.sessions.clone(), places: bench.seen.places.clone() };
            assert_eq!(seen.sorted(), Seen::of(&all).sorted(), "step {step}");
        }
    }
    assert!(copies > 60 && returns > 30, "{copies} {returns}");
}

// ---- AC14: «Dar por terminada» ----------------------------------------------------------

#[test]
fn ac14_what_starts_later_begins_a_clean_way_also_after_a_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("dismissed.json");
    let old = json!({"v": 1, "sessions": {"ajena": {"at": NOW - 5, "mark": 7}}});
    std::fs::write(&file, old.to_string()).unwrap();

    let mut bench = relayed();
    bench.dismissals = Dismissals::load(&file, NOW, true);
    assert_eq!(bench.dismissals.ids(), ["ajena"], "a file of before reads the same");
    let task = bench.task().id.clone();
    let cut = NOW + 10 * MIN;
    for id in [CODEX, CLAUDE, task.as_str()] {
        bench.dismissals.insert(id, cut, cut);
    }
    bench.send(Delta { sessions_removed: vec![CODEX.into(), CLAUDE.into()], ..Delta::default() }, cut);
    assert_eq!(bench.seen, Seen::default(), "a dismissed session leaves no copy");
    let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    assert_eq!(saved["v"], 1);
    assert_eq!(saved["sessions"][&task], json!({"at": cut, "mark": cut}));
    assert_eq!(saved["sessions"]["ajena"], old["sessions"]["ajena"]);

    for restart in [false, true] {
        let mut bench = if restart { Bench::new() } else { std::mem::replace(&mut bench, Bench::new()) };
        bench.dismissals = Dismissals::load(&file, cut, false);
        let new = working(&mut bench, CLAUDE2, cut + MIN, cut + MIN);
        bench.show(vec![new], cut + MIN);
        // an old one that works again brings only its new turn
        turn(bench.relay(CODEX), NOW, NOW + MIN, "viejo", true);
        turn(bench.relay(CODEX), cut + 2 * MIN, cut + 3 * MIN, "nuevo", false);
        bench.show(vec![session(CODEX, NOW, cut + 3 * MIN, "working")], cut + 3 * MIN);
        assert_eq!(bench.task().id, task);
        assert_eq!(bench.way(), "Claude m → Codex nuevo", "restart {restart}");
        assert_eq!(bench.task().started_at, cut + MIN);
    }
}

#[test]
fn ac14_a_dismissed_task_that_works_again_by_itself_has_a_way_from_there() {
    let cut = NOW + 10 * MIN;
    type Works = fn(&mut Turns, i64);
    let cases: [(&str, Works, i64, i64); 4] = [
        ("an answer nobody asked for", |turns, at| turns.answer(at, Some("m")), cut + MIN, cut + MIN),
        // the work of a subagent says nothing of when it began
        ("work of a subagent", |turns, at| turns.work(at), cut + MIN, cut),
        ("another sign", |turns, at| turns.touch(at), cut + MIN, cut + MIN),
        // it worked before the dismissal, and that was read after it
        ("a late reading", |turns, at| turns.answer(at, Some("m")), cut - MIN, cut - MIN),
    ];
    for (name, works, at, starts) in cases {
        let mut bench = Bench::new();
        turn(bench.relay(CLAUDE), NOW, NOW + MIN, "m", true);
        bench.show(vec![session(CLAUDE, NOW, NOW + MIN, "idle")], NOW + MIN);
        let task = bench.task().id.clone();
        bench.dismissals.insert(CLAUDE, cut, NOW + MIN);
        bench.dismissals.insert(&task, cut, cut);
        bench.gone(CLAUDE, cut);
        bench.dismissals.remove(CLAUDE);
        works(bench.relay(CLAUDE), at);
        bench.show(vec![session(CLAUDE, NOW, at, "idle")], cut + MIN);
        let legs: Vec<_> = bench.task().legs.iter().map(|leg| (leg.started_at, leg.ended_at, leg.partial)).collect();
        assert_eq!(legs, [(starts, Some(at), false)], "{name}");
    }
}

#[test]
fn a_copy_is_dismissed_up_to_its_last_sign() {
    let mut bench = relayed();
    // the reader compares with a later hour than the one of the view
    bench.reads.traces.get_mut(CODEX).unwrap().seen = Some(NOW + MIN + 7);
    bench.show(vec![session(CODEX, NOW, NOW + MIN, "working")], NOW + 3 * MIN);
    assert_eq!(bench.book.copy_left_at(CODEX), None);
    bench.gone(CODEX, NOW + 4 * MIN);
    assert_eq!(bench.book.copy_left_at(CODEX), Some(NOW + MIN + 7));
}

#[test]
fn dismissals_on_hold_are_written_once() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("dismissed.json");
    let mut all = Dismissals::load(&file, NOW, true);
    all.release();
    assert!(!file.exists(), "nothing to write");
    all.hold();
    all.insert(CODEX, NOW, NOW);
    all.insert(CLAUDE, NOW, NOW);
    all.remove(CODEX);
    assert!(!file.exists());
    all.release();
    assert_eq!(Dismissals::load(&file, NOW, false).ids(), [CLAUDE]);
    all.insert(CODEX, NOW, NOW);
    assert_eq!(Dismissals::load(&file, NOW, false).len(), 2, "and then as always");
}

// ---- AC50, AC51: branch and notices --------------------------------------------------------

#[test]
fn ac50_the_branch_is_the_one_of_whoever_has_the_task() {
    let mut bench = Bench::new();
    let first = working(&mut bench, CODEX, NOW, NOW);
    bench.reads.traces.get_mut(CODEX).unwrap().branch = Some("alejo/quota".into());
    bench.show(vec![first], NOW);
    assert_eq!(bench.task().branch.as_deref(), Some("alejo/quota"));
    bench.relay(CODEX).end();
    let second = working(&mut bench, CLAUDE, NOW + MIN, NOW + MIN);
    bench.show(vec![session(CODEX, NOW, NOW, "idle"), second.clone()], NOW + MIN);
    assert_eq!(bench.task().branch, None, "whoever has it did not say");

    let (long, longest) = ("a".repeat(101), "ñ".repeat(100));
    for (raw, shown) in [
        ("feat/x", true),
        (longest.as_str(), true),
        (long.as_str(), false),
        ("HEAD", false),
        ("", false),
        ("a b", false),
        ("a\nb", false),
        ("a\u{202e}b", false),
        ("a\u{200b}b", false),
        ("a\u{7}b", false),
        ("alejogaisser/Conexión-con-Orca", true),
        ("alejogaisser/Conexio\u{301}n-con-Orca", true),
        ("dependabot/npm_and_yarn/@types/node-24.1.0", true),
        ("a@b.c+d=e,f#1", true),
        (r"C:\Users\PRIV-x\proyecto", false),
        ("C:/Users/PRIV-x/proyecto", false),
        (r"\\servidor\PRIV-x", false),
        ("/home/PRIV-x/proyecto", false),
        ("../PRIV-x", false),
        ("~/PRIV-x", false),
        ("file://PRIV-x", false),
        ("a/", false),
        ("a//b", false),
        ("a/.b", false),
        ("a.lock/b", false),
        ("a.", false),
        ("-a", false),
        ("@", false),
        ("a@{1}", false),
        ("a?b", false),
        ("a*", false),
        ("a[b", false),
        ("a^", false),
    ] {
        bench.reads.traces.get_mut(CLAUDE).unwrap().branch = Some(raw.into());
        bench.show(vec![second.clone()], NOW + MIN);
        assert_eq!(bench.task().branch.as_deref(), shown.then_some(raw), "{raw:?}");
    }
}

#[test]
fn ac51_a_notice_names_the_task_only_in_a_linked_worktree() {
    let mut bench = Bench::new();
    let task = working(&mut bench, CLAUDE, NOW, NOW);
    bench.reads.folders.insert(CLAUDE2.into(), at("dev/agent-office"));
    bench.show(vec![task, session(CLAUDE2, NOW, NOW, "idle")], NOW);
    let wait = |id: &str| WaitEntry { session_id: id.into(), title: "de hoy".into(), reason: WaitReason::Permission, since: NOW, calls: Vec::new(), of_agents: Vec::new() };
    let named = bench.book.name_waits(vec![wait(CLAUDE), wait(CLAUDE2), wait("otra")]);
    let titles: Vec<_> = named.iter().map(|w| (w.session_id.as_str(), w.title.as_str())).collect();
    assert_eq!(titles, [(CLAUDE, "agent-office · relevo"), (CLAUDE2, "de hoy"), ("otra", "de hoy")]);

    // with another clone of the same name on screen, the folder above tells them apart
    bench.disk.folder(&at("orca/agent-office/.git"));
    bench.reads.folders.insert(CODEX.into(), at("orca/agent-office"));
    bench.show(vec![session(CODEX, NOW, NOW, "idle")], NOW);
    assert_eq!(bench.book.name_waits(vec![wait(CLAUDE)])[0].title, "agent-office · dev · relevo");
}

// ---- the real readers: AC15 and a relay from end to end ----------------------------------------

struct Dead;

impl ProcessProbe for Dead {
    fn is_alive(&self, _: u32, _: Option<u64>) -> bool {
        false
    }
}

struct Pair<'a>(&'a Office, &'a IncrementalReader);

impl Readers for Pair<'_> {
    fn folder(&self, id: &str) -> Option<Folder> {
        if id.starts_with("codex:") { self.1.folder(id) } else { self.0.folder(id) }
    }

    fn trace(&self, id: &str) -> Trace {
        if id.starts_with("codex:") { self.1.trace(id) } else { self.0.trace(id) }
    }
}

fn lines(path: &Path, rows: &[serde_json::Value], modified: i64) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let text: String = rows.iter().map(|row| format!("{row}\n")).collect();
    std::fs::write(path, text).unwrap();
    filetime::set_file_mtime(path, filetime::FileTime::from_unix_time(modified / 1000, 0)).unwrap();
}

fn answer(ts: &str, model: &str, stop: &str) -> serde_json::Value {
    json!({"type": "assistant", "timestamp": ts, "message": {"id": ts, "model": model, "stop_reason": stop, "content": []}})
}

/// Codex and then Claude in the worktree of `repos`, as their transcripts have it.
fn relay(repos: &Repos, now: i64, claude: &[serde_json::Value]) -> (Office, IncrementalReader, Config) {
    relay_with(repos, now, "alejo/una", &[], claude)
}

fn codex_event(ts: &str, turn: &str, mut payload: serde_json::Value) -> serde_json::Value {
    payload["turn_id"] = json!(turn);
    json!({"timestamp": ts, "type": "event_msg", "payload": payload})
}

fn relay_with(
    repos: &Repos,
    now: i64,
    branch: &str,
    more_codex: &[serde_json::Value],
    claude: &[serde_json::Value],
) -> (Office, IncrementalReader, Config) {
    let folder = repos.path("wt/una");
    let codex = repos.root.join("codex");
    let id = CODEX.strip_prefix("codex:").unwrap();
    let mut codex_rows = vec![
        json!({"timestamp": "2026-12-01T11:00:00Z", "type": "session_meta", "payload": {
            "id": id, "cwd": folder, "git": {"branch": branch, "repository_url": "https://PRIV-CLAVE@x/y"}}}),
        codex_event("2026-12-01T11:00:01Z", "t1", json!({"type": "task_started"})),
        json!({"timestamp": "2026-12-01T11:00:01Z", "type": "turn_context", "payload": {"model": "gpt-6.2-sol", "cwd": folder}}),
        codex_usage("2026-12-01T11:00:16Z", 5),
        codex_event("2026-12-01T11:00:17Z", "t1", json!({"type": "task_complete", "last_agent_message": "PRIV-FIN"})),
    ];
    codex_rows.extend_from_slice(more_codex);
    lines(&codex.join(format!("2026/12/01/rollout-2026-12-01T11-00-00-{id}.jsonl")), &codex_rows, now);
    let mut rows = vec![json!({"type": "user", "timestamp": "2026-12-01T11:00:24Z", "cwd": folder, "gitBranch": "alejo/dos",
        "message": {"role": "user", "content": "PRIV-PEDIDO"}})];
    rows.extend_from_slice(claude);
    lines(&repos.root.join(format!("claude/projects/C--x/{CLAUDE}.jsonl")), &rows, now);
    let cfg = Config { claude_dir: repos.root.join("claude"), use_session_registry: false, ..Config::default() };
    let mut office = Office::new(cfg.clone(), Box::new(Dead));
    office.initial_scan(now);
    let mut reader = IncrementalReader::new(codex);
    reader.rescan(now, &cfg).unwrap();
    while reader.has_pending() {
        reader.update(now, UPDATE_BYTES, &cfg);
    }
    (office, reader, cfg)
}

fn codex_usage(ts: &str, output: u64) -> serde_json::Value {
    let total = json!({"input_tokens": 10, "cached_input_tokens": 0, "output_tokens": output, "total_tokens": 10 + output});
    json!({"timestamp": ts, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": total}}})
}

fn everything(repos: &Repos, now: i64, claude: &[serde_json::Value]) -> Snapshot {
    joined(repos, now, relay(repos, now, claude))
}

fn joined(repos: &Repos, now: i64, (office, reader, cfg): (Office, IncrementalReader, Config)) -> Snapshot {
    let mut all = office.snapshot();
    all.sessions.extend(reader.snapshot(now, &cfg).sessions);
    let mut book = Book::new(Box::new(LocalDisk), Some(&repos.root));
    book.snapshot(&mut all, &Pair(&office, &reader), &Dismissals::default(), now);
    all
}

#[test]
fn a_relay_of_real_transcripts_is_one_task() {
    let repos = Repos::new();
    let ts = office_core::line::parse_ts;
    let now = ts("2026-12-01T11:01:00Z");
    let all = everything(&repos, now, &[answer("2026-12-01T11:00:30Z", "claude-opus-5-5", "tool_use")]);
    assert_eq!(all.places.len(), 1);
    let place = serde_json::to_value(&all.places[0]).unwrap();
    let project = all.places[0].project.clone().unwrap();
    assert_eq!(
        place,
        json!({
            "id": all.places[0].id, "name": "una", "branch": "alejo/dos",
            "project": {"id": project.id, "name": "app", "hint": "dev"},
            "startedAt": ts("2026-12-01T11:00:00Z"), "holderId": CLAUDE, "sessionIds": [CODEX, CLAUDE],
            "legs": [
                {"sessionId": CODEX, "tool": {"id": "codex", "label": "Codex"}, "model": "gpt-6.2-sol",
                 "startedAt": ts("2026-12-01T11:00:01Z"), "endedAt": ts("2026-12-01T11:00:17Z"), "partial": false},
                {"sessionId": CLAUDE, "tool": {"id": "claude", "label": "Claude"}, "model": "claude-opus-5-5",
                 "startedAt": ts("2026-12-01T11:00:24Z"), "endedAt": null, "partial": false},
            ],
            "moreLegs": 0,
        })
    );
    assert!(all.sessions.iter().all(|s| s.place_id.as_ref() == Some(&all.places[0].id)));
}

#[test]
fn ac12_a_claude_stopped_by_its_limit_or_that_did_not_answer_does_not_have_the_task() {
    let repos = Repos::new();
    let now = office_core::line::parse_ts("2026-12-01T11:01:00Z");
    let mut rejected = answer("2026-12-01T11:00:30Z", "<synthetic>", "stop_sequence");
    rejected["quotaLimits"] = json!({"status": "rejected", "rateLimitType": "five_hour", "resetsAt": 1_796_130_000});
    for rows in [vec![], vec![rejected.clone()]] {
        let all = everything(&repos, now, &rows);
        assert_eq!((all.places[0].holder_id.as_str(), all.places[0].legs.len()), (CODEX, 1));
        assert_eq!(all.places[0].branch.as_deref(), Some("alejo/una"));
    }
    let (office, ..) = relay(&repos, now, &[answer("2026-12-01T11:00:28Z", "m", "tool_use"), rejected.clone()]);
    assert!(office.trace(CLAUDE).blocked);
    let (office, ..) = relay(&repos, now, &[rejected, answer("2026-12-01T11:00:40Z", "m", "tool_use")]);
    assert!(!office.trace(CLAUDE).blocked);
}

#[test]
fn a_codex_turn_without_an_answer_is_no_leg() {
    let repos = Repos::new();
    let now = office_core::line::parse_ts("2026-12-01T11:01:00Z");
    let claude = [answer("2026-12-01T11:00:30Z", "claude-opus-5-5", "end_turn")];
    let start = codex_event("2026-12-01T11:00:40Z", "t2", json!({"type": "task_started"}));
    // the counters of before, repeated
    let same = codex_usage("2026-12-01T11:00:41Z", 5);
    let more = codex_usage("2026-12-01T11:00:41Z", 6);
    let null = codex_event("2026-12-01T11:00:45Z", "t2", json!({"type": "task_complete", "last_agent_message": null}));
    let bare = codex_event("2026-12-01T11:00:45Z", "t2", json!({"type": "task_complete"}));
    let said = codex_event("2026-12-01T11:00:45Z", "t2", json!({"type": "task_complete", "last_agent_message": "x"}));
    for (name, rows, answered) in [
        ("null", vec![&start, &null], false),
        ("no message", vec![&start, &bare], false),
        ("repeated counters", vec![&start, &same, &null], false),
        ("still going", vec![&start, &same], false),
        ("a message", vec![&start, &said], true),
        ("new tokens", vec![&start, &more, &null], true),
    ] {
        let rows: Vec<_> = rows.into_iter().cloned().collect();
        let place = &joined(&repos, now, relay_with(&repos, now, "alejo/una", &rows, &claude)).places[0];
        let expected = if answered { (CODEX, 3) } else { (CLAUDE, 2) };
        assert_eq!((place.holder_id.as_str(), place.legs.len()), expected, "{name}");
    }
}

/// Codex, Claude, an empty turn of Codex and then a real one with the same model.
#[test]
fn an_empty_codex_turn_does_not_stretch_the_one_before() {
    let repos = Repos::new();
    let ts = office_core::line::parse_ts;
    let now = ts("2026-12-01T11:01:00Z");
    let claude = [answer("2026-12-01T11:00:30Z", "claude-opus-5-5", "end_turn")];
    let start = |at: &str, turn: &str| codex_event(at, turn, json!({"type": "task_started"}));
    let end = |at: &str, turn: &str, said: Option<&str>| {
        codex_event(at, turn, json!({"type": "task_complete", "last_agent_message": said}))
    };
    let rows = [
        start("2026-12-01T11:00:40Z", "t2"),
        end("2026-12-01T11:00:41Z", "t2", None),
        start("2026-12-01T11:00:50Z", "t3"),
        end("2026-12-01T11:00:52Z", "t3", Some("x")),
    ];
    let place = &joined(&repos, now, relay_with(&repos, now, "alejo/una", &rows, &claude)).places[0];
    let legs: Vec<_> = place.legs.iter().map(|leg| (leg.tool.id.as_str(), leg.started_at, leg.ended_at)).collect();
    let at = |time: &str| ts(&format!("2026-12-01T{time}Z"));
    assert_eq!(
        legs,
        [
            ("codex", at("11:00:01"), Some(at("11:00:17"))),
            ("claude", at("11:00:24"), Some(at("11:00:30"))),
            ("codex", at("11:00:50"), Some(at("11:00:52"))),
        ]
    );
}

/// Two copies of one rollout with the same last hour: what the session shows and its folder and branch come from the
/// same one.
#[test]
fn two_rollouts_of_one_thread_that_tie_are_read_from_the_same_file() {
    let id = CODEX.strip_prefix("codex:").unwrap();
    for order in [["una", "dos"], ["dos", "una"]] {
        let repos = Repos::new();
        let now = office_core::line::parse_ts("2026-12-01T11:01:00Z");
        for (day, name) in [("01", order[0]), ("02", order[1])] {
            let rows = [
                json!({"timestamp": "2026-12-01T11:00:00Z", "type": "session_meta", "payload": {
                    "id": id, "cwd": repos.path(&format!("wt/{name}")), "git": {"branch": format!("rama/{name}")}}}),
                codex_event("2026-12-01T11:00:01Z", "t1", json!({"type": "task_started"})),
                codex_event("2026-12-01T11:00:17Z", "t1", json!({"type": "task_complete", "last_agent_message": "x"})),
            ];
            let file = format!("codex/2026/12/{day}/rollout-2026-12-{day}T11-00-00-{id}.jsonl");
            lines(&repos.root.join(file), &rows, now);
        }
        let cfg = Config { claude_dir: repos.root.join("claude"), use_session_registry: false, ..Config::default() };
        let mut reader = IncrementalReader::new(repos.root.join("codex"));
        reader.rescan(now, &cfg).unwrap();
        while reader.has_pending() {
            reader.update(now, UPDATE_BYTES, &cfg);
        }
        let mut all = reader.snapshot(now, &cfg);
        assert_eq!(all.sessions.len(), 1);
        Book::new(Box::new(LocalDisk), None).snapshot(&mut all, &reader, &Dismissals::default(), now);
        assert_eq!(all.sessions[0].project, order[1], "the later path");
        assert_eq!(all.places[0].name.as_deref(), Some(order[1]));
        assert_eq!(all.places[0].branch, Some(format!("rama/{}", order[1])));
    }
}

#[test]
fn the_branch_of_codex_is_checked_when_it_is_read() {
    let repos = Repos::new();
    let now = office_core::line::parse_ts("2026-12-01T11:01:00Z");
    let (long, fits) = ("a".repeat(5_000), "a".repeat(100));
    for (raw, kept) in [("alejo/una", true), (&*fits, true), (&*long, false), ("a\u{202e}b", false), ("a\nb", false), ("HEAD", false), (r"C:\Users\PRIV-x", false)] {
        let (_, reader, _) = relay_with(&repos, now, raw, &[], &[]);
        assert_eq!(reader.trace(CODEX).branch.as_deref(), kept.then_some(raw));
    }
}

#[test]
fn ac15_no_folder_leaves_the_core() {
    let repos = Repos::new();
    let now = office_core::line::parse_ts("2026-12-01T11:01:00Z");
    let all = everything(&repos, now, &[answer("2026-12-01T11:00:30Z", "claude-opus-5-5", "end_turn")]);
    for text in [serde_json::to_string(&all.places).unwrap(), format!("{all:?}"), serde_json::to_string(&all).unwrap()] {
        for private in ["PRIV-CASA", "PRIV-CLAVE", "PRIV-FIN", ".git", "worktrees", "wt\\\\una", "wt/una"] {
            assert!(!text.contains(private), "{private}");
        }
    }
    assert!(all.sessions.iter().all(|s| s.cwd.is_empty()));
    assert!(all.sessions.iter().any(|s| s.project == "una"), "the name of the last folder is the one of today");
    // names are cleaned: a folder cannot reorder the text around it
    let disk = FakeDisk::default();
    disk.file(&at("wt/ma\u{202e}la/.git"), format!("gitdir: {}", at("x\u{200b}/re\u{202e}po/.git/worktrees/y")));
    let place = spot(disk, None, &at("wt/ma\u{202e}la"));
    let expected = ProjectView { id: place.project.clone().unwrap().id, name: "repo".into(), hint: Some("x".into()) };
    assert_eq!((place.name.as_deref(), place.project), (Some("mala"), Some(expected)));
}

#[test]
fn a_big_transcript_gives_the_folder_where_it_started() {
    let repos = Repos::new();
    let now = office_core::line::parse_ts("2026-12-01T11:01:00Z");
    let path = repos.root.join(format!("claude/projects/C--x/{CLAUDE}.jsonl"));
    let line = |dir: &str| json!({"type": "user", "timestamp": "2026-12-01T11:00:24Z", "cwd": repos.path(dir), "message": {"role": "user", "content": "x"}});
    let rows = [line("wt/una"), line("wt/dos"), answer("2026-12-01T11:00:30Z", "m", "tool_use"), line("wt/dos")];
    lines(&path, &rows, now);
    // only the last line fits in the first read
    let cfg = Config {
        claude_dir: repos.root.join("claude"),
        use_session_registry: false,
        max_initial_read_bytes: rows[3].to_string().len() as u64 + 20,
        ..Config::default()
    };
    let mut office = Office::new(cfg, Box::new(Dead));
    let mut all = office.initial_scan(now);
    Book::new(Box::new(LocalDisk), None).snapshot(&mut all, &office, &Dismissals::default(), now);
    assert_eq!(all.places[0].name.as_deref(), Some("una"));
}

/// Cost of what the worker does per delta; run with `--release -- --ignored --nocapture`.
#[test]
#[ignore = "measurement"]
fn cost_per_delta() {
    for (sessions, turns) in [(1, 20), (3, 60), (8, 200)] {
        let mut bench = Bench::new();
        let ids: Vec<String> = (0..sessions).map(|n| format!("s{n}")).collect();
        for (n, id) in ids.iter().enumerate() {
            for t in 0..turns {
                turn(bench.relay(id), NOW + t * MIN + n as i64, NOW + t * MIN + 30_000, "claude-opus-5-5", true);
            }
            let view = with_agents(session(id, NOW, NOW, "working"), &[("a", "done"), ("b", "done"), ("c", "running")]);
            bench.show(vec![view], NOW);
        }
        let deltas: Vec<Delta> = (0..2_000)
            .map(|n| {
                let mut delta = whole(vec![session(&ids[n % ids.len()], NOW, NOW + n as i64, "working")]);
                delta.agents_upserted.truncate(1);
                delta
            })
            .collect();
        let started = std::time::Instant::now();
        for (n, delta) in deltas.into_iter().enumerate() {
            bench.book.apply(delta, &bench.reads, &bench.dismissals, NOW + n as i64);
        }
        println!("delta, task of {sessions} sessions with {turns} turns each: {:?}", started.elapsed() / 2_000);
    }
    let repos = Repos::new();
    let started = std::time::Instant::now();
    for _ in 0..200 {
        repos.spot("wt/una/src/ui");
    }
    println!("finding the task of a session: {:?}", started.elapsed() / 200);
}
