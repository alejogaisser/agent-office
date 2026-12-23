//! «Dar por terminada» (Fase 1): sessions the user hid by hand. The core owns the list so it survives a restart.
//! A hidden session comes back only when it shows new activity with a timestamp (`last_seen` moves past `mark`).
//! The file holds ids and numbers only: `{"v":1,"sessions":{"<id>":{"at":ms,"mark":ms}}}`.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Entries kept; the oldest go first.
pub const MAX_ENTRIES: usize = 500;
/// Entries older than this are dropped on load.
pub const MAX_AGE_MS: i64 = 30 * 24 * 60 * 60 * 1000;
pub const FILE_NAME: &str = "dismissed.json";

/// What `Office::dismiss` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DismissResult {
    Dismissed,
    /// The session works or waits on a question or a permission: it cannot be dismissed.
    Busy,
    NotFound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Dismissal {
    /// When the user dismissed it (epoch ms).
    pub at: i64,
    /// `last_seen` of the session at that moment: it stays hidden while its `last_seen` is not newer.
    pub mark: i64,
}

#[derive(Serialize, Deserialize)]
struct FileV1 {
    v: u32,
    sessions: BTreeMap<String, Dismissal>,
}

#[derive(Debug, Default)]
pub struct Dismissals {
    path: Option<PathBuf>,
    writable: bool,
    map: BTreeMap<String, Dismissal>,
    /// Between `hold` and `release`: whether there is something to write.
    held: Option<bool>,
}

impl Dismissals {
    /// Reads `path`. A missing, corrupt or unknown-version file reads as empty. Old entries are pruned.
    /// With `writable` false (office-dump, tests) nothing is ever written.
    pub fn load(path: &Path, now: i64, writable: bool) -> Dismissals {
        let mut map = std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice::<FileV1>(&b).ok())
            .filter(|f| f.v == 1)
            .map(|f| f.sessions)
            .unwrap_or_default();
        map.retain(|_, d| now - d.at <= MAX_AGE_MS);
        let mut d = Dismissals { path: Some(path.to_path_buf()), writable, map, held: None };
        d.cap(now);
        d
    }

    /// Its file, and whether the app writes in that folder.
    pub(crate) fn file(&self) -> Option<(&Path, bool)> {
        Some((self.path.as_deref()?, self.writable))
    }

    pub fn get(&self, id: &str) -> Option<Dismissal> {
        self.map.get(id).copied()
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    pub fn ids(&self) -> Vec<String> {
        self.map.keys().cloned().collect()
    }

    pub fn insert(&mut self, id: &str, at: i64, mark: i64) {
        self.map.insert(id.to_string(), Dismissal { at, mark });
        self.cap(at);
        self.save();
    }

    /// From here on nothing is written until `release`, which writes everything at once: the file never has half of
    /// a task.
    pub fn hold(&mut self) {
        self.held.get_or_insert(false);
    }

    pub fn release(&mut self) {
        if self.held.take() == Some(true) {
            self.save();
        }
    }

    /// True when the id was there.
    pub fn remove(&mut self, id: &str) -> bool {
        let had = self.map.remove(id).is_some();
        if had {
            self.save();
        }
        had
    }

    /// Entries dated after `now` (the clock went back) go before any other: by date alone, the one just made would.
    fn cap(&mut self, now: i64) {
        while self.map.len() > MAX_ENTRIES {
            let oldest = self.map.iter().min_by_key(|(_, d)| (d.at <= now, d.at)).map(|(k, _)| k.clone());
            match oldest {
                Some(k) => {
                    self.map.remove(&k);
                }
                None => break,
            }
        }
    }

    /// Atomic write (temp file, then rename). Failures are ignored: the list still works in memory.
    fn save(&mut self) {
        if let Some(pending) = &mut self.held {
            *pending = true;
            return;
        }
        let (Some(path), true) = (self.path.as_ref(), self.writable) else { return };
        let file = FileV1 { v: 1, sessions: self.map.clone() };
        let Ok(bytes) = serde_json::to_vec(&file) else { return };
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() && std::fs::rename(&tmp, path).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}
