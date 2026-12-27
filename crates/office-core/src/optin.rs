//! S13 common opt-in mechanism, with a single option: «control» (ADR 0016).
//!
//! Writes the two hook groups of the control into the user's `settings.json` by **inserting
//! text**: nothing of what the user wrote is reformatted, reordered or re-indented (the
//! `serde_json` of this workspace has no `preserve_order`, so rewriting a `Value` would shuffle
//! everything). The BOM, the line break and the indentation of the file are kept, and the
//! result is parsed again and compared with «original + our 2 groups» before it is written.
//! If anything does not add up, nothing is written.
//!
//! Order when writing: read with a lock probe, validate and build, backup to `….bak.tmp`,
//! `settings.json` through a `.tmp` and a rename, rename of the backup, state file.
//! Undo is exact (byte for byte) when the file is as we left it, and by spans otherwise.
//! The backup is never deleted by the app: the next activation overwrites it.
//!
//! No `unsafe`, no network, no crates. Tests must set `AGENT_OFFICE_CLAUDE_DIR` and
//! `AGENT_OFFICE_SETTINGS_PATH` to temporary folders: never the real `~/.claude`.
use crate::control::{HOOK_FLAG, PORT_FILE_FLAG};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const ENV_SETTINGS_PATH: &str = "AGENT_OFFICE_SETTINGS_PATH";
pub const BACKUP_SUFFIX: &str = ".agent-office-control.bak";
const TMP_SUFFIX: &str = ".agent-office-control.tmp";
pub const STATE_FILE: &str = "control-state.json";
pub const PORT_FILE_NAME: &str = "control.port";
/// `timeout` written in `settings.json`: a last-resort net above the max control timeout, so
/// the inserted text does not depend on the configuration.
pub const HOOK_TIMEOUT_S: u32 = 610;
pub const EVENT_ASK: &str = "PreToolUse";
pub const EVENT_PERM: &str = "PermissionRequest";
const MATCHER_ASK: &str = "AskUserQuestion";
const MATCHER_PERM: &str = "*";
/// `what` of the error when a half activation could not be undone: the hooks are still there.
pub const NOT_PUT_BACK: &str = "not put back";
/// `what` of the error when `settings.json` changed under every try.
pub const KEEPS_CHANGING: &str = "keeps changing";
/// Tries to write `settings.json` when another program writes it at the same time.
const TRIES: u32 = 5;
const RETRY: Duration = Duration::from_millis(100);
const BOM: &[u8] = &[0xEF, 0xBB, 0xBF];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OptinError {
    /// `settings.json` is not valid JSON.
    Broken { line: usize, column: usize },
    /// Another program has it open.
    Locked,
    /// Valid JSON with a shape we do not dare to touch (or an inconsistent result).
    Shape { what: String },
    Io { what: String },
}

impl std::fmt::Display for OptinError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OptinError::Broken { line, column } => write!(f, "invalid JSON at line {line}, column {column}"),
            OptinError::Locked => write!(f, "file is open in another program"),
            OptinError::Shape { what } => write!(f, "unexpected shape: {what}"),
            OptinError::Io { what } => write!(f, "io: {what}"),
        }
    }
}

impl std::error::Error for OptinError {}

fn shape(what: &str) -> OptinError {
    OptinError::Shape { what: what.into() }
}

fn io_err(e: &std::io::Error) -> OptinError {
    match e.raw_os_error() {
        Some(32) | Some(33) => OptinError::Locked,
        _ => OptinError::Io { what: format!("{:?}", e.kind()) },
    }
}

// ---------------------------------------------------------------------------------------
// Paths and state
// ---------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OptinPaths {
    pub settings: PathBuf,
    pub backup: PathBuf,
    pub state: PathBuf,
    pub port_file: PathBuf,
    pub exe: PathBuf,
}

impl OptinPaths {
    /// `settings_override` replaces only the `settings.json` of the option (tests, the E2E in
    /// a throwaway project). The state and the port file go to `%LOCALAPPDATA%\agent-office`.
    pub fn resolve(
        claude_dir: &Path,
        settings_override: Option<&Path>,
        local_app_data: Option<&Path>,
        exe: &Path,
    ) -> OptinPaths {
        let settings = match settings_override {
            Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
            _ => claude_dir.join("settings.json"),
        };
        let name = settings.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "settings.json".into());
        let backup = settings.with_file_name(format!("{name}{BACKUP_SUFFIX}"));
        let local = match local_app_data {
            Some(p) if !p.as_os_str().is_empty() => p.join("agent-office"),
            _ => std::env::temp_dir().join("agent-office"),
        };
        OptinPaths {
            settings,
            backup,
            state: local.join(STATE_FILE),
            port_file: local.join(PORT_FILE_NAME),
            exe: exe.to_path_buf(),
        }
    }

    /// The paths undo works on: when the state file exists and names a `settingsPath`, the
    /// `settings` and `backup` of the state (where the control was really written); otherwise
    /// these same paths. `state`, `port_file` and `exe` do not change.
    pub fn effective(&self) -> OptinPaths {
        let mut p = self.clone();
        if let Some(st) = ControlState::read(&self.state) {
            if !st.settings_path.is_empty() {
                p.settings = PathBuf::from(&st.settings_path);
                if !st.backup_path.is_empty() {
                    p.backup = PathBuf::from(&st.backup_path);
                }
            }
        }
        p
    }

    /// Reads `AGENT_OFFICE_SETTINGS_PATH` and `LOCALAPPDATA` from the environment.
    pub fn from_env(claude_dir: &Path, exe: &Path) -> OptinPaths {
        let ov = std::env::var_os(ENV_SETTINGS_PATH).map(PathBuf::from);
        let la = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        OptinPaths::resolve(claude_dir, ov.as_deref(), la.as_deref(), exe)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlState {
    pub settings_path: String,
    pub backup_path: String,
    pub original_absent: bool,
    pub activated_at: i64,
    pub written_len: u64,
    /// FNV-1a 64 of what we wrote, as 16 hex digits.
    pub written_fnv64: String,
}

impl ControlState {
    pub fn read(path: &Path) -> Option<ControlState> {
        serde_json::from_slice(&std::fs::read(path).ok()?).ok()
    }
}

/// FNV-1a, 64 bits.
pub fn fnv64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn fnv_hex(bytes: &[u8]) -> String {
    format!("{:016x}", fnv64(bytes))
}

// ---------------------------------------------------------------------------------------
// Our groups
// ---------------------------------------------------------------------------------------

/// A group is ours when one of its hooks has `args[0] == "--ao-control-hook"`, whatever the
/// path of the executable is now.
pub fn is_ours(group: &Value) -> bool {
    group
        .get("hooks")
        .and_then(Value::as_array)
        .map_or(false, |hs| hs.iter().any(|h| h.get("args").and_then(|a| a.get(0)).and_then(Value::as_str) == Some(HOOK_FLAG)))
}

#[derive(Clone, Copy)]
enum Which {
    Ask,
    Perm,
}

const ALL: [Which; 2] = [Which::Ask, Which::Perm];

impl Which {
    fn event(self) -> &'static str {
        match self {
            Which::Ask => EVENT_ASK,
            Which::Perm => EVENT_PERM,
        }
    }
    fn matcher(self) -> &'static str {
        match self {
            Which::Ask => MATCHER_ASK,
            Which::Perm => MATCHER_PERM,
        }
    }
    fn kind(self) -> &'static str {
        match self {
            Which::Ask => "ask",
            Which::Perm => "perm",
        }
    }
}

fn q(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

struct Ctx {
    exe: String,
    port_file: String,
    eol: &'static str,
    unit: String,
}

impl Ctx {
    fn value(&self, w: Which) -> Value {
        json!({
            "matcher": w.matcher(),
            "hooks": [{
                "type": "command",
                "command": self.exe,
                "args": [HOOK_FLAG, w.kind(), PORT_FILE_FLAG, self.port_file],
                "timeout": HOOK_TIMEOUT_S
            }]
        })
    }

    /// The group as text. The first line carries no indent (the caller places it); the
    /// following lines start with `ind`.
    fn group(&self, w: Which, ind: &str) -> String {
        let (e, u) = (self.eol, self.unit.as_str());
        format!(
            "{{{e}{ind}{u}\"matcher\": {m},{e}{ind}{u}\"hooks\": [{e}{ind}{u}{u}{{{e}{ind}{u}{u}{u}\"type\": \"command\",{e}{ind}{u}{u}{u}\"command\": {c},{e}{ind}{u}{u}{u}\"args\": [{h}, {k}, {pf}, {p}],{e}{ind}{u}{u}{u}\"timeout\": {t}{e}{ind}{u}{u}}}{e}{ind}{u}]{e}{ind}}}",
            m = q(w.matcher()),
            c = q(&self.exe),
            h = q(HOOK_FLAG),
            k = q(w.kind()),
            pf = q(PORT_FILE_FLAG),
            p = q(&self.port_file),
            t = HOOK_TIMEOUT_S,
        )
    }

    /// `"Event": [ group ]` at member indent `ind`.
    fn event_member(&self, w: Which, ind: &str) -> String {
        let (e, u) = (self.eol, self.unit.as_str());
        format!("{}: [{e}{ind}{u}{}{e}{ind}]", q(w.event()), self.group(w, &format!("{ind}{u}")))
    }

    /// `"hooks": { both events }` at member indent `ind`.
    fn hooks_member(&self, ind: &str) -> String {
        let (e, u) = (self.eol, self.unit.as_str());
        let inner = format!("{ind}{u}");
        format!(
            "\"hooks\": {{{e}{inner}{},{e}{inner}{}{e}{ind}}}",
            self.event_member(Which::Ask, &inner),
            self.event_member(Which::Perm, &inner)
        )
    }
}

// ---------------------------------------------------------------------------------------
// Text scanner (only ever runs on JSON that serde_json already accepted)
// ---------------------------------------------------------------------------------------

fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && matches!(b[i], b' ' | b'\t' | b'\r' | b'\n') {
        i += 1;
    }
    i
}

/// `i` at the opening quote; returns the index after the closing one.
fn skip_string(b: &[u8], mut i: usize) -> usize {
    i += 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return i + 1,
            _ => i += 1,
        }
    }
    i
}

fn skip_value(b: &[u8], i: usize) -> usize {
    match b.get(i) {
        Some(b'"') => skip_string(b, i),
        Some(b'{') | Some(b'[') => {
            let mut depth = 0usize;
            let mut j = i;
            while j < b.len() {
                match b[j] {
                    b'"' => {
                        j = skip_string(b, j);
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return j + 1;
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            j
        }
        _ => {
            let mut j = i;
            while j < b.len() && !matches!(b[j], b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n') {
                j += 1;
            }
            j
        }
    }
}

struct Member {
    key: String,
    /// Start of the key (its opening quote).
    start: usize,
    /// Value span.
    vstart: usize,
    vend: usize,
}

fn members(b: &[u8], open: usize) -> Vec<Member> {
    let mut out = Vec::new();
    let mut i = skip_ws(b, open + 1);
    while i < b.len() && b[i] != b'}' {
        let ks = i;
        let ke = skip_string(b, i);
        let key = serde_json::from_slice::<String>(&b[ks..ke]).unwrap_or_default();
        let mut j = skip_ws(b, ke);
        j = skip_ws(b, j + 1); // the colon
        let ve = skip_value(b, j);
        out.push(Member { key, start: ks, vstart: j, vend: ve });
        i = skip_ws(b, ve);
        if b.get(i) == Some(&b',') {
            i = skip_ws(b, i + 1);
        }
    }
    out
}

fn items(b: &[u8], open: usize) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut i = skip_ws(b, open + 1);
    while i < b.len() && b[i] != b']' {
        let e = skip_value(b, i);
        out.push((i, e));
        i = skip_ws(b, e);
        if b.get(i) == Some(&b',') {
            i = skip_ws(b, i + 1);
        }
    }
    out
}

/// serde keeps the last one of a repeated key; so do we.
fn find<'a>(ms: &'a [Member], key: &str) -> Option<&'a Member> {
    ms.iter().rev().find(|m| m.key == key)
}

/// Leading whitespace of the line that contains `pos`.
fn line_indent(text: &str, pos: usize) -> String {
    let start = text[..pos].rfind('\n').map_or(0, |i| i + 1);
    text[start..].chars().take_while(|c| *c == ' ' || *c == '\t').collect()
}

fn detect_eol(text: &str) -> &'static str {
    if text.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

/// The indentation unit: the leading whitespace of the first indented line (default 2 spaces).
fn detect_unit(text: &str) -> String {
    for line in text.lines().skip(1) {
        let ws: String = line.chars().take_while(|c| *c == ' ' || *c == '\t').collect();
        if !ws.is_empty() && ws.len() < line.len() {
            return ws;
        }
    }
    "  ".into()
}

fn split_bom(b: &[u8]) -> (&[u8], &[u8]) {
    if b.starts_with(BOM) {
        (&b[..3], &b[3..])
    } else {
        (&b[..0], b)
    }
}

fn parse(body: &[u8]) -> Result<Value, OptinError> {
    serde_json::from_slice::<Value>(body).map_err(|e| OptinError::Broken { line: e.line(), column: e.column() })
}

/// Shape rules: root object; `hooks` object when present; each event an array when present.
fn check_shape(v: &Value) -> Result<(), OptinError> {
    let root = v.as_object().ok_or_else(|| shape("root"))?;
    if let Some(h) = root.get("hooks") {
        let h = h.as_object().ok_or_else(|| shape("hooks"))?;
        for ev in [EVENT_ASK, EVENT_PERM] {
            if let Some(a) = h.get(ev) {
                if !a.is_array() {
                    return Err(shape(ev));
                }
            }
        }
    }
    Ok(())
}

fn hooks_obj(v: &Value) -> Option<&serde_json::Map<String, Value>> {
    v.get("hooks").and_then(Value::as_object)
}

fn has_ours(v: &Value) -> bool {
    hooks_obj(v).map_or(false, |h| h.values().any(|a| a.as_array().map_or(false, |a| a.iter().any(is_ours))))
}

// ---------------------------------------------------------------------------------------
// install / remove_ours
// ---------------------------------------------------------------------------------------

/// Inserts our 2 groups. Fails (`Shape`) when they are already there.
pub fn install(orig: &[u8], exe: &Path, port_file: &Path) -> Result<Vec<u8>, OptinError> {
    let (bom, body) = split_bom(orig);
    let v = parse(body)?;
    check_shape(&v)?;
    if has_ours(&v) {
        return Err(shape("already installed"));
    }
    let text = std::str::from_utf8(body).map_err(|_| shape("utf-8"))?;
    let cx = Ctx {
        exe: exe.to_string_lossy().into_owned(),
        port_file: port_file.to_string_lossy().into_owned(),
        eol: detect_eol(text),
        unit: detect_unit(text),
    };
    let b = text.as_bytes();
    let e = cx.eol;
    let root_open = skip_ws(b, 0);
    let rm = members(b, root_open);
    // A repeated `hooks` (or event) key would leave groups that `remove_ours` cannot find later.
    if rm.iter().filter(|m| m.key == "hooks").count() > 1 {
        return Err(shape("duplicate key"));
    }
    if let Some(h) = find(&rm, "hooks") {
        let hm = members(b, h.vstart);
        for w in ALL {
            if hm.iter().filter(|m| m.key == w.event()).count() > 1 {
                return Err(shape("duplicate key"));
            }
        }
    }
    let mut ins: Vec<(usize, String)> = Vec::new();
    match find(&rm, "hooks") {
        None => {
            let base = line_indent(text, root_open);
            match rm.last() {
                Some(last) => {
                    let ci = line_indent(text, last.start);
                    ins.push((last.vend, format!(",{e}{ci}{}", cx.hooks_member(&ci))));
                }
                None => {
                    let ci = format!("{base}{}", cx.unit);
                    ins.push((root_open + 1, format!("{e}{ci}{}{e}{base}", cx.hooks_member(&ci))));
                }
            }
        }
        Some(h) => {
            let hm = members(b, h.vstart);
            let hbase = line_indent(text, h.start);
            let mut missing: Vec<Which> = Vec::new();
            for w in ALL {
                match find(&hm, w.event()) {
                    Some(m) => {
                        let its = items(b, m.vstart);
                        match its.last() {
                            Some(&(s, end)) => {
                                let ei = line_indent(text, s);
                                ins.push((end, format!(",{e}{ei}{}", cx.group(w, &ei))));
                            }
                            None => {
                                let abase = line_indent(text, m.start);
                                let ei = format!("{abase}{}", cx.unit);
                                ins.push((m.vstart + 1, format!("{e}{ei}{}{e}{abase}", cx.group(w, &ei))));
                            }
                        }
                    }
                    None => missing.push(w),
                }
            }
            if !missing.is_empty() {
                match hm.last() {
                    Some(last) => {
                        let mi = line_indent(text, last.start);
                        let parts: Vec<String> = missing.iter().map(|w| cx.event_member(*w, &mi)).collect();
                        ins.push((last.vend, format!(",{e}{mi}{}", parts.join(&format!(",{e}{mi}")))));
                    }
                    None => {
                        let mi = format!("{hbase}{}", cx.unit);
                        let parts: Vec<String> = missing.iter().map(|w| cx.event_member(*w, &mi)).collect();
                        ins.push((h.vstart + 1, format!("{e}{mi}{}{e}{hbase}", parts.join(&format!(",{e}{mi}")))));
                    }
                }
            }
        }
    }
    ins.sort_by(|a, b| b.0.cmp(&a.0));
    let mut out = text.to_string();
    for (pos, s) in &ins {
        out.insert_str(*pos, s);
    }
    // The result must parse as «the original plus our 2 groups», and nothing else.
    let mut expected = v.clone();
    {
        let root = expected.as_object_mut().ok_or_else(|| shape("root"))?;
        let hooks = root.entry("hooks").or_insert_with(|| json!({}));
        let hooks = hooks.as_object_mut().ok_or_else(|| shape("hooks"))?;
        for w in ALL {
            let arr = hooks.entry(w.event()).or_insert_with(|| json!([]));
            arr.as_array_mut().ok_or_else(|| shape(w.event()))?.push(cx.value(w));
        }
    }
    let got = serde_json::from_str::<Value>(&out).map_err(|_| shape("validation"))?;
    if got != expected {
        return Err(shape("validation"));
    }
    let mut bytes = bom.to_vec();
    bytes.extend_from_slice(out.as_bytes());
    Ok(bytes)
}

/// The spans to delete for the items flagged in `remove` (never all of them).
fn remove_runs(spans: &[(usize, usize)], remove: &[bool]) -> Vec<(usize, usize)> {
    let n = spans.len();
    let mut out = Vec::new();
    let mut i = 0;
    while i < n {
        if !remove[i] {
            i += 1;
            continue;
        }
        let a = i;
        while i < n && remove[i] {
            i += 1;
        }
        let bidx = i - 1;
        if a > 0 {
            out.push((spans[a - 1].1, spans[bidx].1));
        } else {
            out.push((spans[0].0, spans[bidx + 1].0));
        }
    }
    out
}

/// Removes our groups by spans and nothing else. `Ok(None)` when there are none. An event
/// that was left empty by this goes away, and so does `hooks` if it was left empty.
pub fn remove_ours(bytes: &[u8]) -> Result<Option<Vec<u8>>, OptinError> {
    let (bom, body) = split_bom(bytes);
    let v = parse(body)?;
    let root_obj = v.as_object().ok_or_else(|| shape("root"))?;
    if !root_obj.get("hooks").map_or(false, Value::is_object) || !has_ours(&v) {
        return Ok(None);
    }
    let text = std::str::from_utf8(body).map_err(|_| shape("utf-8"))?;
    let b = text.as_bytes();
    let root_open = skip_ws(b, 0);
    let root_close = skip_value(b, root_open) - 1;
    let rm = members(b, root_open);
    let h = find(&rm, "hooks").ok_or_else(|| shape("hooks"))?;
    let hm = members(b, h.vstart);

    // Per member of `hooks`: Whole (the event goes away), or the spans to delete inside it.
    let mut whole = vec![false; hm.len()];
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for (k, m) in hm.iter().enumerate() {
        if b.get(m.vstart) != Some(&b'[') {
            continue;
        }
        let its = items(b, m.vstart);
        let own: Vec<bool> = its
            .iter()
            .map(|&(s, e)| serde_json::from_slice::<Value>(&b[s..e]).map_or(false, |g| is_ours(&g)))
            .collect();
        let n_own = own.iter().filter(|x| **x).count();
        if n_own == 0 {
            continue;
        }
        if n_own == its.len() {
            whole[k] = true;
        } else {
            ranges.extend(remove_runs(&its, &own));
        }
    }
    if whole.iter().all(|w| *w) {
        // `hooks` itself goes away.
        if rm.len() == 1 {
            ranges = vec![(root_open + 1, root_close)];
        } else {
            let flags: Vec<bool> = rm.iter().map(|m| m.start == h.start).collect();
            let spans: Vec<(usize, usize)> = rm.iter().map(|m| (m.start, m.vend)).collect();
            ranges = remove_runs(&spans, &flags);
        }
    } else {
        let spans: Vec<(usize, usize)> = hm.iter().map(|m| (m.start, m.vend)).collect();
        // Partial ranges inside members that stay are already in `ranges`; whole members add theirs.
        let mut keep: Vec<(usize, usize)> = Vec::new();
        for r in ranges.drain(..) {
            if !hm.iter().zip(&whole).any(|(m, w)| *w && r.0 >= m.start && r.1 <= m.vend) {
                keep.push(r);
            }
        }
        ranges = keep;
        ranges.extend(remove_runs(&spans, &whole));
    }
    ranges.sort_by(|a, b| b.0.cmp(&a.0));
    let mut out = text.to_string();
    for (s, e) in &ranges {
        out.replace_range(*s..*e, "");
    }

    let mut expected = v.clone();
    {
        let root = expected.as_object_mut().ok_or_else(|| shape("root"))?;
        let mut hooks_empty = false;
        if let Some(Value::Object(hooks)) = root.get_mut("hooks") {
            let mut drop_keys = Vec::new();
            for (k, a) in hooks.iter_mut() {
                if let Value::Array(arr) = a {
                    let before = arr.len();
                    arr.retain(|g| !is_ours(g));
                    if arr.len() != before && arr.is_empty() {
                        drop_keys.push(k.clone());
                    }
                }
            }
            for k in drop_keys {
                hooks.remove(&k);
            }
            hooks_empty = hooks.is_empty();
        }
        if hooks_empty {
            root.remove("hooks");
        }
    }
    let got = serde_json::from_str::<Value>(&out).map_err(|_| shape("validation"))?;
    if got != expected {
        return Err(shape("validation"));
    }
    let mut res = bom.to_vec();
    res.extend_from_slice(out.as_bytes());
    Ok(Some(res))
}

// ---------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------

/// `Ok(None)` when the file does not exist; `Locked` when another program has it open.
pub fn read_settings(path: &Path) -> Result<Option<Vec<u8>>, OptinError> {
    match std::fs::read(path) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io_err(&e)),
    }
}

/// Opens an existing file for writing (no truncation) to find out if it is locked.
fn probe_writable(path: &Path) -> Result<(), OptinError> {
    match std::fs::OpenOptions::new().write(true).open(path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io_err(&e)),
    }
}

fn tmp_of(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

fn write_tmp(tmp: &Path, bytes: &[u8]) -> Result<(), OptinError> {
    if let Some(dir) = tmp.parent() {
        std::fs::create_dir_all(dir).map_err(|e| io_err(&e))?;
    }
    let mut f = std::fs::File::create(tmp).map_err(|e| io_err(&e))?;
    f.write_all(bytes).map_err(|e| io_err(&e))?;
    f.sync_all().map_err(|e| io_err(&e))
}

/// Renames with up to 3 attempts 100 ms apart (a scanner may hold the target for a moment).
fn rename_retry(from: &Path, to: &Path) -> Result<(), OptinError> {
    let mut last = None;
    for i in 0..3 {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
        if i < 2 {
            std::thread::sleep(RETRY);
        }
    }
    Err(replace_err(&last.expect("an attempt was made")))
}

/// Windows answers «access denied» when the target is open in another program.
fn replace_err(e: &std::io::Error) -> OptinError {
    match e.raw_os_error() {
        Some(5) => OptinError::Locked,
        _ => io_err(e),
    }
}

/// `.tmp` + rename. A failure removes the `.tmp` and leaves the target as it was.
fn write_replace(path: &Path, tmp: &Path, bytes: &[u8]) -> Result<(), OptinError> {
    let r = write_tmp(tmp, bytes).and_then(|_| rename_retry(tmp, path));
    if r.is_err() {
        let _ = std::fs::remove_file(tmp);
    }
    r
}

/// Leaves `new` in `settings.json` (`None`: deletes it) only if it still has the bytes `seen`,
/// read again right before. `Ok(false)`: another program wrote it, and it was not touched.
/// `before` runs just before that check (tests).
fn swap(path: &Path, seen: Option<&[u8]>, new: Option<&[u8]>, before: &mut dyn FnMut()) -> Result<bool, OptinError> {
    let tmp = tmp_of(path, TMP_SUFFIX);
    let mut out = match new {
        Some(b) => write_tmp(&tmp, b),
        None => Ok(()),
    }
    .map(|_| false);
    let ready = out.is_ok();
    for i in 0..3 {
        if !ready {
            break;
        }
        if i > 0 {
            std::thread::sleep(RETRY);
        }
        before();
        match read_settings(path) {
            Ok(now) if now.as_deref() != seen => {
                out = Ok(false);
                break;
            }
            Ok(_) => {}
            Err(e) => {
                out = Err(e);
                continue;
            }
        }
        let done = if new.is_some() { std::fs::rename(&tmp, path) } else { std::fs::remove_file(path) };
        match done {
            Ok(()) => return Ok(true),
            Err(e) => out = Err(replace_err(&e)),
        }
    }
    if new.is_some() {
        let _ = std::fs::remove_file(&tmp);
    }
    out
}

/// Runs `step` again from the start while it says that the file changed (`Ok(None)`).
fn while_it_changes<T>(mut step: impl FnMut() -> Result<Option<T>, OptinError>) -> Result<T, OptinError> {
    for i in 0..TRIES {
        if i > 0 {
            std::thread::sleep(RETRY);
        }
        if let Some(t) = step()? {
            return Ok(t);
        }
    }
    Err(OptinError::Io { what: KEEPS_CHANGING.into() })
}

// ---------------------------------------------------------------------------------------
// Preview, enable
// ---------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserHook {
    pub event: String,
    pub matcher: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub settings_path: String,
    pub backup_path: String,
    pub port_file: String,
    /// The `"hooks": { … }` member that will be inserted, as JSON text.
    pub snippet: String,
    /// The user's own groups for the events we touch (matchers only, never commands).
    pub user_hooks: Vec<UserHook>,
    pub timeout_s: u32,
    pub exists: bool,
}

fn user_hooks(v: &Value) -> Vec<UserHook> {
    let mut out = Vec::new();
    if let Some(h) = hooks_obj(v) {
        for ev in [EVENT_ASK, EVENT_PERM] {
            for g in h.get(ev).and_then(Value::as_array).into_iter().flatten() {
                if !is_ours(g) {
                    out.push(UserHook { event: ev.into(), matcher: g.get("matcher").and_then(Value::as_str).map(String::from) });
                }
            }
        }
    }
    out
}

fn base_of(read: Option<Vec<u8>>) -> (Vec<u8>, bool) {
    match read {
        Some(b) => (b, true),
        None => (b"{}\n".to_vec(), false),
    }
}

/// Everything the notice shows, after running the real checks (read, validate, build) without
/// writing anything. `timeout_s` is the effective control timeout.
pub fn preview(paths: &OptinPaths, timeout_s: u32) -> Result<Preview, OptinError> {
    let (base, exists) = base_of(read_settings(&paths.settings)?);
    let new = install(&base, &paths.exe, &paths.port_file)?;
    let _ = new; // built and validated; only its parts are shown
    let (_, body) = split_bom(&base);
    let v = parse(body)?;
    let cx = Ctx {
        exe: paths.exe.to_string_lossy().into_owned(),
        port_file: paths.port_file.to_string_lossy().into_owned(),
        eol: "\n",
        unit: "  ".into(),
    };
    Ok(Preview {
        settings_path: paths.settings.to_string_lossy().into_owned(),
        backup_path: paths.backup.to_string_lossy().into_owned(),
        port_file: paths.port_file.to_string_lossy().into_owned(),
        snippet: format!("{{\n  {}\n}}", cx.hooks_member("  ")),
        user_hooks: user_hooks(&v),
        timeout_s,
        exists,
    })
}

/// Turns the control on: backup, text insertion, state. Nothing is written unless the
/// result validated, and a step that fails leaves the file as it was. `now` is epoch ms.
pub fn enable(paths: &OptinPaths, now: i64) -> Result<ControlState, OptinError> {
    enable_with(paths, now, &mut || {})
}

fn enable_with(paths: &OptinPaths, now: i64, before: &mut dyn FnMut()) -> Result<ControlState, OptinError> {
    while_it_changes(|| enable_once(paths, now, before))
}

/// One try. `None`: `settings.json` changed after it was read, and nothing was written.
fn enable_once(paths: &OptinPaths, now: i64, before: &mut dyn FnMut()) -> Result<Option<ControlState>, OptinError> {
    let read = read_settings(&paths.settings)?;
    if read.is_some() {
        probe_writable(&paths.settings)?;
    }
    let (base, exists) = base_of(read);
    let new = install(&base, &paths.exe, &paths.port_file)?;
    // The backup is an exact copy of what was there; an empty one when there was nothing.
    let original: &[u8] = if exists { &base } else { &[] };
    let backup_tmp = tmp_of(&paths.backup, ".tmp");
    write_tmp(&backup_tmp, original)?;
    match swap(&paths.settings, exists.then_some(original), Some(&new), before) {
        Ok(true) => {}
        other => {
            let _ = std::fs::remove_file(&backup_tmp);
            return other.map(|_| None);
        }
    }
    let (had_backup, last_backup) = (paths.backup.exists(), std::fs::read(&paths.backup).ok());
    if let Err(e) = rename_retry(&backup_tmp, &paths.backup) {
        // No backup, no change. The copy goes away only once the file is back.
        put_back(paths, &new, original, exists, before)?;
        let _ = std::fs::remove_file(&backup_tmp);
        return Err(e);
    }
    let st = ControlState {
        settings_path: paths.settings.to_string_lossy().into_owned(),
        backup_path: paths.backup.to_string_lossy().into_owned(),
        original_absent: !exists,
        activated_at: now,
        written_len: new.len() as u64,
        written_fnv64: fnv_hex(&new),
    };
    let saved = serde_json::to_vec_pretty(&st)
        .map_err(|_| OptinError::Io { what: "state".into() })
        .and_then(|json| write_replace(&paths.state, &tmp_of(&paths.state, ".tmp"), &json));
    if let Err(e) = saved {
        // No state, no change. The backup stays if the file could not be put back.
        put_back(paths, &new, original, exists, before)?;
        if let Some(last) = last_backup {
            let _ = write_replace(&paths.backup, &backup_tmp, &last);
        } else if !had_backup {
            let _ = std::fs::remove_file(&paths.backup);
        }
        return Err(e);
    }
    Ok(Some(st))
}

/// Undoes a half activation: `settings.json` gets its bytes back (or goes away if it was not
/// there). If someone changed it since we wrote `written`, only our groups are removed.
fn put_back(
    paths: &OptinPaths,
    written: &[u8],
    original: &[u8],
    existed: bool,
    before: &mut dyn FnMut(),
) -> Result<(), OptinError> {
    while_it_changes(|| {
        let Some(now) = read_settings(&paths.settings)? else { return Ok(Some(())) };
        let back = if now == written {
            existed.then(|| original.to_vec())
        } else {
            match remove_ours(&now)? {
                Some(b) => Some(b),
                None => return Ok(Some(())),
            }
        };
        let done = swap(&paths.settings, Some(&now), back.as_deref(), before)?;
        Ok(done.then_some(()))
    })
    .map_err(|_| OptinError::Io { what: NOT_PUT_BACK.into() })
}

// ---------------------------------------------------------------------------------------
// Installed, undo
// ---------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    /// `settings.json` has groups of ours.
    pub active: bool,
    pub state: Option<ControlState>,
    /// `command` of the first group of ours.
    pub hook_exe: Option<String>,
    /// `state-without-hooks`, `hooks-without-state` or `unreadable`.
    pub note: Option<String>,
}

pub fn installed(paths: &OptinPaths) -> Installed {
    let state = ControlState::read(&paths.state);
    let v = match read_settings(&paths.settings).map(|r| r.map(|b| parse(split_bom(&b).1))) {
        Ok(Some(Ok(v))) => Some(v),
        Ok(None) => None,
        _ => {
            return Installed { active: false, state, hook_exe: None, note: Some("unreadable".into()) };
        }
    };
    let ours: Option<&Value> = v.as_ref().and_then(|v| {
        hooks_obj(v)?.values().filter_map(Value::as_array).flatten().find(|g| is_ours(g))
    });
    let hook_exe = ours
        .and_then(|g| g.get("hooks")?.as_array()?.iter().find_map(|h| h.get("command")?.as_str().map(String::from)));
    let active = ours.is_some();
    let note = match (active, state.is_some()) {
        (false, true) => Some("state-without-hooks".into()),
        (true, false) => Some("hooks-without-state".into()),
        _ => None,
    };
    Installed { active, state, hook_exe, note }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UndoVariant {
    /// The file is as we left it: the backup's bytes come back (or the file goes away).
    Exact,
    /// The user changed the file: only our groups are removed.
    Edited,
    /// Our groups removed by spans give exactly the bytes of the backup: those come back.
    Equivalent,
    /// Our groups are not there any more: nothing is written.
    Missing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoOutcome {
    pub variant: UndoVariant,
    pub wrote: bool,
}

enum Action {
    Nothing,
    Delete,
    Write(Vec<u8>),
}

/// The bytes read come too, to check that they are still there when writing.
fn plan_undo(paths: &OptinPaths) -> Result<(UndoVariant, Action, Vec<u8>), OptinError> {
    let paths = &paths.effective();
    let Some(bytes) = read_settings(&paths.settings)? else {
        return Ok((UndoVariant::Missing, Action::Nothing, Vec::new()));
    };
    probe_writable(&paths.settings)?;
    let (variant, action) = plan_for(paths, &bytes)?;
    Ok((variant, action, bytes))
}

fn plan_for(paths: &OptinPaths, bytes: &[u8]) -> Result<(UndoVariant, Action), OptinError> {
    let state = ControlState::read(&paths.state);
    let backup = std::fs::read(&paths.backup).ok();
    if let Some(st) = &state {
        if bytes.len() as u64 == st.written_len && fnv_hex(bytes) == st.written_fnv64 {
            if st.original_absent {
                return Ok((UndoVariant::Exact, Action::Delete));
            }
            if let Some(bk) = backup.clone() {
                return Ok((UndoVariant::Exact, Action::Write(bk)));
            }
        }
    }
    let Some(removed) = remove_ours(bytes)? else {
        return Ok((UndoVariant::Missing, Action::Nothing));
    };
    let absent = state.as_ref().map_or(false, |s| s.original_absent);
    // Equivalent: taking our groups out leaves exactly the bytes of the backup (so the user
    // only touched, then reverted, something else). A file reformatted by someone else is
    // `Edited`: the user's formatting is not overwritten (see the report on AC155 (c) vs (e)).
    let equal_to_backup = match (&backup, absent) {
        (Some(bk), false) => *bk == removed,
        (_, true) => parse(split_bom(&removed).1).map_or(false, |v| v == json!({})),
        _ => false,
    };
    if equal_to_backup {
        return Ok((UndoVariant::Equivalent, if absent { Action::Delete } else { Action::Write(backup.unwrap_or_default()) }));
    }
    Ok((UndoVariant::Edited, Action::Write(removed)))
}

/// What undo would do, without writing. Errors are the same as `undo` gives.
pub fn undo_preview(paths: &OptinPaths) -> Result<UndoVariant, OptinError> {
    plan_undo(paths).map(|(v, _, _)| v)
}

/// Takes the control out. The backup stays; the state goes away (also when there was nothing
/// to remove).
pub fn undo(paths: &OptinPaths) -> Result<UndoOutcome, OptinError> {
    undo_with(paths, &mut || {})
}

fn undo_with(paths: &OptinPaths, before: &mut dyn FnMut()) -> Result<UndoOutcome, OptinError> {
    let settings = paths.effective().settings;
    let out = while_it_changes(|| {
        let (variant, action, seen) = plan_undo(paths)?;
        let new = match &action {
            Action::Nothing => return Ok(Some(UndoOutcome { variant, wrote: false })),
            Action::Delete => None,
            Action::Write(bytes) => Some(bytes.as_slice()),
        };
        let done = swap(&settings, Some(&seen), new, before)?;
        Ok(done.then_some(UndoOutcome { variant, wrote: true }))
    })?;
    let _ = std::fs::remove_file(&paths.state);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const USER: &[u8] = b"{\n  \"model\": \"opus\"\n}\n";
    const LATER: &[u8] = b"{\n  \"model\": \"opus\",\n  \"theme\": \"dark\"\n}\n";

    fn env(content: Option<&[u8]>) -> (tempfile::TempDir, OptinPaths) {
        let dir = tempfile::tempdir().unwrap();
        let paths = OptinPaths::resolve(dir.path(), None, Some(&dir.path().join("local")), Path::new("C:\\ao.exe"));
        if let Some(c) = content {
            std::fs::write(&paths.settings, c).unwrap();
        }
        (dir, paths)
    }

    /// Another program writes `bytes` once, between our read and our write.
    fn once<'a>(paths: &'a OptinPaths, bytes: &'a [u8]) -> impl FnMut() + 'a {
        let mut done = false;
        move || {
            if !std::mem::replace(&mut done, true) {
                std::fs::write(&paths.settings, bytes).unwrap();
            }
        }
    }

    fn no_tmp(paths: &OptinPaths) -> bool {
        !tmp_of(&paths.settings, TMP_SUFFIX).exists() && !tmp_of(&paths.backup, ".tmp").exists()
    }

    #[test]
    fn enable_keeps_what_another_program_wrote_meanwhile() {
        for before in [Some(USER), None] {
            let (_d, p) = env(before);
            let st = enable_with(&p, 1, &mut once(&p, LATER)).unwrap();
            assert!(!st.original_absent);
            let now = std::fs::read(&p.settings).unwrap();
            assert_eq!(remove_ours(&now).unwrap().as_deref(), Some(LATER));
            assert_eq!(std::fs::read(&p.backup).unwrap(), LATER, "the backup is of what was replaced");
            assert_eq!(undo(&p).unwrap().variant, UndoVariant::Exact);
            assert_eq!(std::fs::read(&p.settings).unwrap(), LATER);
            assert!(no_tmp(&p));
        }
    }

    #[test]
    fn undo_keeps_what_another_program_wrote_meanwhile() {
        for before in [Some(USER), None] {
            let (_d, p) = env(before);
            enable(&p, 1).unwrap();
            let edited = install(LATER, &p.exe, &p.port_file).unwrap();
            let out = undo_with(&p, &mut once(&p, &edited)).unwrap();
            assert_eq!((out.variant, out.wrote), (UndoVariant::Edited, true));
            assert_eq!(std::fs::read(&p.settings).unwrap(), LATER);
            assert!(!p.state.exists() && no_tmp(&p));
        }
    }

    #[test]
    fn a_file_that_never_stays_still_is_not_written() {
        let (_d, p) = env(Some(USER));
        let changes = |last: &mut String, n: &mut u32| {
            *n += 1;
            *last = format!("{{ \"n\": {n} }}");
            std::fs::write(&p.settings, last.as_bytes()).unwrap();
        };
        let (mut last, mut n) = (String::new(), 0);
        let e = enable_with(&p, 1, &mut || changes(&mut last, &mut n)).unwrap_err();
        assert_eq!(e, OptinError::Io { what: KEEPS_CHANGING.into() });
        assert_eq!(n, TRIES);
        assert_eq!(std::fs::read(&p.settings).unwrap(), last.as_bytes());
        assert!(!p.backup.exists() && !p.state.exists() && no_tmp(&p));
    }

    /// The backup fails, and the file cannot be put back: the copy of what was there stays.
    #[test]
    fn the_copy_stays_until_the_file_is_back() {
        let (_d, p) = env(Some(USER));
        let copy = tmp_of(&p.backup, ".tmp");
        std::fs::create_dir(&p.backup).unwrap();
        let mut n = 0;
        let e = enable_with(&p, 1, &mut || {
            n += 1;
            if n > 1 {
                let other = install(format!("{{ \"n\": {n} }}").as_bytes(), &p.exe, &p.port_file).unwrap();
                std::fs::write(&p.settings, other).unwrap();
            }
        });
        assert_eq!(e.unwrap_err(), OptinError::Io { what: NOT_PUT_BACK.into() });
        assert_eq!(std::fs::read(&copy).unwrap(), USER);
        // and it goes away when the file does come back
        std::fs::write(&p.settings, USER).unwrap();
        enable(&p, 1).unwrap_err();
        assert_eq!(std::fs::read(&p.settings).unwrap(), USER);
        assert!(!copy.exists());
    }

    #[test]
    fn a_half_activation_does_not_take_the_changes_of_others() {
        let (_d, p) = env(Some(USER));
        let ours = install(USER, &p.exe, &p.port_file).unwrap();
        std::fs::write(&p.settings, install(LATER, &p.exe, &p.port_file).unwrap()).unwrap();
        put_back(&p, &ours, USER, true, &mut || {}).unwrap();
        assert_eq!(std::fs::read(&p.settings).unwrap(), LATER);
    }
}
