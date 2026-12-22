//! Watch hints for the Codex reader. The periodic scan remains authoritative.
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

#[derive(PartialEq, Eq)]
pub(crate) enum Change {
    Paths(Vec<PathBuf>),
    Rescan,
    Root,
}

impl std::fmt::Debug for Change {
    fn fmt(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Paths(paths) => fmt
                .debug_struct("Paths")
                .field("count", &paths.len())
                .finish(),
            Self::Rescan => fmt.write_str("Rescan"),
            Self::Root => fmt.write_str("Root"),
        }
    }
}

pub(crate) fn sessions_root() -> Option<PathBuf> {
    let home = std::env::var_os("CODEX_HOME")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|home| home.join(".codex")))?;
    home.is_absolute().then(|| home.join("sessions"))
}

pub(crate) struct CodexWatcher {
    inner: RecommendedWatcher,
    root: PathBuf,
    watching_root: bool,
    watching_parent: bool,
}

impl CodexWatcher {
    pub(crate) fn start(
        root: PathBuf,
        send: impl Fn(Change) + Send + 'static,
    ) -> notify::Result<Self> {
        let classifier_root = root.clone();
        let (tx, rx) = mpsc::channel();
        let inner = notify::recommended_watcher(move |event: notify::Result<Event>| {
            let change = match event {
                Ok(event) => classify(&classifier_root, event),
                Err(_) => Some(Change::Rescan),
            };
            if let Some(change) = change {
                let _ = tx.send(change);
            }
        })?;
        std::thread::Builder::new()
            .name("office-codex-watch".into())
            .spawn(move || relay(rx, send))
            .map_err(notify::Error::io)?;
        let mut watcher = Self {
            inner,
            root,
            watching_root: false,
            watching_parent: false,
        };
        watcher.ensure(false);
        Ok(watcher)
    }

    /// Retain the non-recursive parent watch so replacement of the root itself
    /// remains visible after the recursive watch loses its handle.
    pub(crate) fn ensure(&mut self, root_may_have_changed: bool) {
        if let Some(parent) = self.root.parent().filter(|p| safe_directory(p)) {
            if !self.watching_parent {
                self.watching_parent = self
                    .inner
                    .watch(parent, RecursiveMode::NonRecursive)
                    .is_ok();
            }
        } else {
            self.watching_parent = false;
        }
        if self.watching_root && (root_may_have_changed || !safe_directory(&self.root)) {
            let _ = self.inner.unwatch(&self.root);
            self.watching_root = false;
        }
        if !self.watching_root && safe_directory(&self.root) {
            self.watching_root = self
                .inner
                .watch(&self.root, RecursiveMode::Recursive)
                .is_ok();
        }
    }
}

fn relay(rx: Receiver<Change>, send: impl Fn(Change)) {
    while let Ok(first) = rx.recv() {
        let until = Instant::now() + Duration::from_millis(100);
        let mut paths = BTreeSet::new();
        let mut rescan = None;
        let mut pending = first;
        let disconnected = loop {
            match pending {
                Change::Paths(batch) => paths.extend(batch),
                Change::Root => rescan = Some(Change::Root),
                Change::Rescan if rescan.is_none() => rescan = Some(Change::Rescan),
                Change::Rescan => {}
            }
            let Some(remaining) = until.checked_duration_since(Instant::now()) else {
                break false;
            };
            match rx.recv_timeout(remaining) {
                Ok(change) => pending = change,
                Err(RecvTimeoutError::Timeout) => break false,
                Err(RecvTimeoutError::Disconnected) => break true,
            }
        };
        if let Some(change) = rescan {
            send(change);
        }
        if !paths.is_empty() {
            send(Change::Paths(paths.into_iter().collect()));
        }
        if disconnected {
            break;
        }
    }
}

fn safe_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
            meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
        }
        #[cfg(not(windows))]
        {
            meta.is_dir() && !meta.file_type().is_symlink()
        }
    })
}

fn classify(root: &Path, event: Event) -> Option<Change> {
    if event.need_rescan() {
        return Some(Change::Rescan);
    }
    if matches!(event.kind, EventKind::Access(_)) {
        return None;
    }
    if event.paths.iter().any(|path| path == root) {
        return Some(Change::Root);
    }
    let mut paths = Vec::new();
    for path in event.paths {
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        if relative.components().count() <= 3 {
            return Some(Change::Rescan);
        }
        paths.push(path);
    }
    (!paths.is_empty()).then_some(Change::Paths(paths))
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind, ModifyKind, RenameMode};
    use std::sync::mpsc;

    #[test]
    fn filters_out_unrelated_paths_and_access_without_losing_renames() {
        let root = Path::new("test-sessions");
        let day = root.join("2026/12/01");
        let rollout = day.join("rollout.jsonl");
        let unrelated = PathBuf::from("other/rollout.jsonl");

        let unrelated_create =
            Event::new(EventKind::Create(CreateKind::File)).add_path(unrelated.clone());
        assert_eq!(classify(root, unrelated_create), None);

        let access = Event::new(EventKind::Access(AccessKind::Read)).add_path(rollout.clone());
        assert_eq!(classify(root, access), None);

        let rename = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(rollout.clone())
            .add_path(unrelated);
        assert_eq!(classify(root, rename), Some(Change::Paths(vec![rollout])));

        let create_day = Event::new(EventKind::Create(CreateKind::Folder)).add_path(day);
        assert_eq!(classify(root, create_day), Some(Change::Rescan));
    }

    #[test]
    fn coalesces_duplicate_paths_without_discarding_the_root_signal() {
        let path = PathBuf::from("private-synthetic-path");
        let message = Change::Paths(vec![path.clone()]);
        assert!(!format!("{message:?}").contains("private-synthetic-path"));

        let (input, inbox) = mpsc::channel();
        let (output, outbox) = mpsc::channel();
        for change in [
            Change::Rescan,
            Change::Paths(vec![path.clone()]),
            Change::Paths(vec![path.clone()]),
            Change::Root,
        ] {
            input.send(change).unwrap();
        }
        drop(input);
        relay(inbox, |change| output.send(change).unwrap());
        assert_eq!(outbox.try_recv().unwrap(), Change::Root);
        assert_eq!(outbox.try_recv().unwrap(), Change::Paths(vec![path]));
        assert!(outbox.try_recv().is_err());
    }

    #[test]
    fn installs_when_root_is_created_and_observes_an_append() {
        let root = std::env::temp_dir().join(format!(
            "agent-office-codex-watch-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let sessions = root.join("sessions");
        let (tx, rx) = mpsc::channel();
        let mut watch = CodexWatcher::start(sessions.clone(), move |change| {
            let _ = tx.send(change);
        })
        .unwrap();
        let day = sessions.join("2026/12/01");
        fs::create_dir_all(&day).unwrap();
        watch.ensure(true);

        let file = day.join("rollout.jsonl");
        fs::write(&file, b"synthetic newline\n").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(8);
        let saw_file = std::iter::from_fn(|| {
            rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
                .ok()
        })
        .any(|change| matches!(change, Change::Paths(paths) if paths.contains(&file)));
        drop(watch);
        fs::remove_file(&file).unwrap();
        for dir in day.ancestors().take(5) {
            fs::remove_dir(dir).unwrap();
        }
        assert!(saw_file);
    }
}
