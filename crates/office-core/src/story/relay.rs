//! Messages between agents (ADR 0042) and whose report a message carries (ADR 0043). A message has a recipient only if
//! it is an agent of the session, and an origin only with evidence: Main names data of a report that just reached it.
//! Texts are compared here and nowhere else. Of each one only the fingerprints of its distinctive data are kept, in
//! memory and with a key of this run: neither ever leaves this module.
use super::StoryKind;
use serde::Deserialize;
use serde_json::Value;
use std::collections::hash_map::RandomState;
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::hash::BuildHasher;
use std::sync::OnceLock;

/// Data of a report that a message has to name to be its carrier.
const MIN_SHARED: usize = 3;
const MAX_ORIGINS: usize = 3;
/// Reports remembered of a session. Past it the oldest one goes.
const MAX_REPORTS: usize = 256;
/// Messages that may still get their result.
const MAX_CALLS: usize = 64;
/// Characters of a text that are looked at, and data kept of it.
const MAX_TEXT: usize = 256 * 1024;
const MAX_PRINTS: usize = 512;
/// The same for the paths: they are compared one by one. Of each one, its last names.
const MAX_PATHS: usize = 128;
const MAX_NAMES: usize = 8;
/// Words between a line number and its file, before and after it.
const NEAR_BEFORE: usize = 4;
const NEAR_AFTER: usize = 3;
/// A call with a longer id is none (as in `launch`).
const MAX_CALL_ID: usize = 200;
/// Files that many folders have: without a folder the name does not say which one it is.
const GENERIC: [&str; 40] = [
    "index", "mod", "lib", "main", "app", "init", "__init__", "__main__", "test", "tests", "spec", "util", "utils", "types",
    "common", "helpers", "constants", "config", "settings", "setup", "build", "package", "package-lock", "cargo", "tsconfig",
    "readme", "changelog", "license", "claude", "agents", "skill", "plan", "manifest", "style", "styles", "page", "layout",
    "routes", "schema", "error",
];
/// Names written like an identifier that any text can have.
const COMMON: [&str; 12] = [
    "GitHub", "JavaScript", "TypeScript", "PowerShell", "OpenAI", "DevOps", "YouTube", "LinkedIn", "macOS", "iPhone",
    "WebGL", "WebView",
];

/// The texts of a line that can be compared, by call. The line is parsed once, however many blocks it has, and each text
/// is given once.
pub struct Said<'a> {
    line: &'a [u8],
    texts: Option<Texts>,
}

#[derive(Default)]
struct Texts {
    messages: HashMap<String, Value>,
    results: HashMap<String, Value>,
    handbacks: Vec<Value>,
}

/// What the result of a `SendMessage` says, when it comes only as JSON in its text.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    #[serde(default)]
    success: Value,
    #[serde(default)]
    resumed_agent_id: Value,
    #[serde(default)]
    revived_agent_id: Value,
}

impl<'a> Said<'a> {
    pub fn new(line: &'a [u8]) -> Self {
        Said { line, texts: None }
    }

    fn texts(&mut self) -> &mut Texts {
        self.texts.get_or_insert_with(|| {
            let mut texts = Texts::default();
            let mut line = serde_json::from_slice::<Value>(self.line).unwrap_or_default();
            let content = line.pointer_mut("/message/content").map(Value::take);
            let Some(Value::Array(blocks)) = content else { return texts };
            for mut block in blocks {
                let id = |key: &str| block[key].as_str().map(str::to_owned);
                match (block["name"].as_str(), id("id"), id("tool_use_id")) {
                    (Some("SendMessage"), Some(id), _) => {
                        texts.messages.entry(id).or_insert_with(|| text_of(block.pointer_mut("/input/message")));
                    }
                    (Some("SubagentHandback"), ..) => texts.handbacks.push(text_of(block.pointer_mut("/input/message"))),
                    (_, _, Some(id)) => {
                        texts.results.entry(id).or_insert_with(|| text_of(block.get_mut("content")));
                    }
                    _ => {}
                }
            }
            texts
        })
    }

    pub fn message(&mut self, call: &str) -> Prints {
        self.texts().messages.remove(call).map_or_else(Prints::default, |text| Prints::of(&[text]))
    }

    /// Of every handback of the line.
    pub fn handback(&mut self) -> Prints {
        Prints::of(&std::mem::take(&mut self.texts().handbacks))
    }

    pub fn result(&mut self, call: &str) -> Prints {
        self.texts().results.remove(call).map_or_else(Prints::default, |text| Prints::of(&[text]))
    }

    fn reply(&mut self, call: &str) -> Option<Reply> {
        let text = self.texts().results.remove(call)?;
        let reply = strings(&text).filter(|text| text.trim_start().starts_with('{')).find_map(|text| serde_json::from_str(text).ok());
        reply
    }
}

fn text_of(value: Option<&mut Value>) -> Value {
    value.map(Value::take).unwrap_or_default()
}

/// A text, or a list of blocks with it.
fn strings(value: &Value) -> impl Iterator<Item = &str> {
    let blocks = value.as_array().into_iter().flatten().filter_map(|block| block["text"].as_str());
    value.as_str().into_iter().chain(blocks)
}

/// A file or a folder that a text names, and the lines that it says of it.
struct Place {
    /// Its last name, its last two names, and so on.
    ends: Vec<u64>,
    /// How many of its names another text has to give: a name alone may not say which one it is.
    need: usize,
    lines: HashSet<u64>,
}

impl Place {
    /// One text can give a path whole and the other one only its end, but what both give has to be the same.
    fn is(&self, other: &Place, need: usize) -> bool {
        let both = self.ends.len().min(other.ends.len());
        both >= need && self.ends[both - 1] == other.ends[both - 1]
    }
}

/// One datum of a text: a path by its order in it, a line of that path, or an identifier.
type Datum = (Option<usize>, Option<u64>);

/// Fingerprints of the paths, with their line numbers, and of the identifiers of a text. It has no `Debug` on purpose.
#[derive(Default)]
pub struct Prints {
    places: Vec<Place>,
    names: HashSet<u64>,
    count: usize,
}

/// Where the reading of a text is: the last path and the line number that waits for one, with their words.
#[derive(Default)]
struct Reading {
    word: usize,
    near: Option<(usize, usize)>,
    waiting: Option<(u64, usize)>,
}

impl Prints {
    fn of(texts: &[Value]) -> Prints {
        let mut prints = Prints::default();
        texts.iter().flat_map(strings).for_each(|text| prints.read(text));
        prints
    }

    fn read(&mut self, text: &str) {
        let part = |c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | '/' | '\\' | ':' | '~'));
        let text = text.char_indices().nth(MAX_TEXT).map_or(text, |(end, _)| &text[..end]);
        let mut before = "";
        let mut at = Reading::default();
        for word in text.split(part).filter(|word| !word.is_empty()) {
            at.word += 1;
            self.read_word(word, before, &mut at);
            before = word;
            if word.ends_with('.') {
                // the end of a sentence: what follows can be of another file
                (at.near, at.waiting) = (None, None);
            }
        }
    }

    fn read_word(&mut self, word: &str, before: &str, at: &mut Reading) {
        let word = word.split_once("://").map_or(word, |(_, rest)| rest);
        let word = word.trim_end_matches(['.', ':', '-']).trim_start_matches([':', '-']);
        // `file.rs:12`, `file.rs:12:5` and `file.rs:12-20`, and not the drive of `C:\file.rs`
        let colon = word.char_indices().skip(2).find(|(_, c)| *c == ':').map(|(at, _)| at);
        let (name, line) = colon.map_or((word, ""), |at| (&word[..at], &word[at + 1..]));
        if let Some((names, need)) = path(name) {
            let place = self.place(&names, need);
            at.near = place.map(|place| (place, at.word));
            let waiting = at.waiting.take().filter(|(_, word)| at.word - word <= NEAR_AFTER).map(|(line, _)| line);
            for line in [number(line), waiting].into_iter().flatten() {
                self.add_line(line, at);
            }
            return;
        }
        let says_line = matches!(
            before.trim_end_matches('.').to_lowercase().as_str(),
            "línea" | "líneas" | "linea" | "lineas" | "line" | "lines"
        );
        let line = word.strip_prefix('L').filter(|rest| rest.len() > 1).or(says_line.then_some(word));
        if let Some(line) = line.and_then(number) {
            self.add_line(line, at);
        }
        for name in word.split(['.', ':', '/', '\\', '-', '~']).filter(|part| is_identifier(part)) {
            if self.count < MAX_PRINTS && self.names.insert(print('i', name)) {
                self.count += 1;
            }
        }
    }

    /// A line number says something only beside its file.
    fn add_line(&mut self, line: u64, at: &mut Reading) {
        match at.near.filter(|(_, word)| at.word - word <= NEAR_BEFORE) {
            Some((place, _)) => {
                if self.count < MAX_PRINTS && self.places[place].lines.insert(line) {
                    self.count += 1;
                }
                at.near = Some((place, at.word));
            }
            None => at.waiting = Some((line, at.word)),
        }
    }

    /// The path in this text, which can name it several times, whole or not. None if it could be more than one.
    fn place(&mut self, names: &[String], need: usize) -> Option<usize> {
        let mut end = String::new();
        let ends = names.iter().rev().take(MAX_NAMES).map(|name| {
            end.insert_str(0, name);
            end.insert(0, '/');
            print('p', &end)
        });
        let new = Place { ends: ends.collect(), need, lines: HashSet::new() };
        let mut same = (0..self.places.len()).filter(|n| self.places[*n].is(&new, 1));
        match (same.next(), same.next()) {
            (Some(one), None) => {
                if new.ends.len() > self.places[one].ends.len() {
                    self.places[one].ends = new.ends;
                }
                Some(one)
            }
            (None, _) if self.places.len() < MAX_PATHS && self.count < MAX_PRINTS => {
                self.places.push(new);
                self.count += 1;
                Some(self.places.len() - 1)
            }
            _ => None,
        }
    }

    /// The data of this text that the other one has too. Strict: a path has to be a single one of the other text, and its
    /// name has to say which one it is. If not, whatever could be the same.
    fn shared(&self, other: &Prints, strict: bool) -> Vec<Datum> {
        let need = |a: &Place, b: &Place| if strict { a.need.max(b.need) } else { 1 };
        let mut pairs = Vec::new();
        for (n, mine) in self.places.iter().enumerate() {
            let same = other.places.iter().enumerate().filter(|(_, theirs)| mine.is(theirs, need(mine, theirs)));
            pairs.extend(same.map(|(m, _)| (n, m)));
        }
        let mut times = (vec![0; self.places.len()], vec![0; other.places.len()]);
        for (n, m) in &pairs {
            times.0[*n] += 1;
            times.1[*m] += 1;
        }
        let mut data: Vec<Datum> = self.names.intersection(&other.names).map(|name| (None, Some(*name))).collect();
        for (n, m) in pairs {
            if !strict || (times.0[n], times.1[m]) == (1, 1) {
                let lines = self.places[n].lines.intersection(&other.places[m].lines);
                data.push((Some(n), None));
                data.extend(lines.map(|line| (Some(n), Some(*line))));
            }
        }
        data
    }
}

fn print(kind: char, what: &str) -> u64 {
    static KEY: OnceLock<RandomState> = OnceLock::new();
    KEY.get_or_init(RandomState::new).hash_one((kind, what))
}

/// The line number that a text begins with. A word such as `3d` has none.
fn number(text: &str) -> Option<u64> {
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let line = text[..digits].trim_start_matches('0');
    (!line.is_empty() && !text[digits..].starts_with(char::is_alphabetic)).then(|| print('l', line))
}

/// The names of a path, and how many of them say which one it is: two for a folder or for a file with a common name.
fn path(word: &str) -> Option<(Vec<String>, usize)> {
    let names: Vec<&str> = word.split(['/', '\\']).filter(|name| !name.is_empty()).collect();
    let (stem, kind) = names.last()?.rsplit_once('.').unwrap_or_default();
    let known = (1..=5).contains(&kind.len()) && kind.starts_with(|c: char| c.is_ascii_lowercase());
    let of_file = known && kind.bytes().all(|b| b.is_ascii_alphanumeric()) && (stem.chars().count() > 1 || names.len() > 1);
    let rooted = word.starts_with(['/', '\\']);
    let whole = rooted || word.starts_with('~') || word.as_bytes().get(1) == Some(&b':');
    // neither a date nor «y/o»
    let of_folder = names.len() > if whole { 1 } else { 2 } && names.iter().any(|name| name.contains(char::is_alphabetic));
    if !of_file && !of_folder {
        return None;
    }
    // `./`, `../` and `~/` do not say where they are
    let from = names.iter().rposition(|name| matches!(*name, "." | ".." | "~")).map_or(0, |n| n + 1);
    let mut path: Vec<String> = names[from..].iter().map(|name| name.to_lowercase()).collect();
    if rooted && from == 0 {
        match path[0].as_bytes() {
            // Git Bash writes `/c/dev` for `C:\dev`
            [drive] if drive.is_ascii_alphabetic() => path[0].push(':'),
            _ => path.insert(0, String::new()),
        }
    }
    let common = !of_file || GENERIC.contains(&stem.to_lowercase().as_str());
    (!path.is_empty()).then_some((path, if common { 2 } else { 1 }))
}

/// Written as code writes a name, or as git writes a commit: a word of a sentence is neither.
fn is_identifier(word: &str) -> bool {
    if word.len() < 4 || !word.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') || COMMON.contains(&word) {
        return false;
    }
    let hump = |pair: &[u8]| pair[0].is_ascii_lowercase() && pair[1].is_ascii_uppercase();
    let hex = word.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let mixed = word.contains(|c: char| c.is_ascii_digit()) && word.contains(|c: char| c.is_ascii_alphabetic());
    word.trim_matches('_').contains('_') || word.as_bytes().windows(2).any(hump) || (hex && mixed && word.len() >= 7)
}

/// Whose report it is.
pub enum Author {
    Agent(String),
    /// The agent of this launch, whose transcript may not have been seen yet.
    Launch(String),
}

struct Report {
    by: Author,
    at: i64,
    prints: Prints,
}

struct Message {
    from: String,
    call: String,
    to: String,
    /// The agent that the result says it woke up.
    woke: Option<String>,
    at: i64,
    /// When the turn of Main that sent it began.
    turn_at: i64,
    prints: Prints,
}

/// What the session knows of its agents.
pub trait People {
    fn has(&self, agent: &str) -> bool;
    fn of_launch(&self, call: &str) -> Option<&str>;
    /// Main launched it, so its reports reach Main.
    fn is_of_main(&self, agent: &str) -> bool;
}

/// The messages and the reports of a session.
#[derive(Default)]
pub struct Relays {
    turn_at: Option<i64>,
    reports: Vec<Report>,
    calls: VecDeque<Message>,
    /// Without an error, and when their result came.
    sent: Vec<(Message, i64)>,
    /// The last message of Main to each agent.
    last_to: HashMap<String, i64>,
}

impl Relays {
    /// A line of Main. Before the first one that was read nothing is known of its turn.
    pub fn seen(&mut self, at: i64) {
        self.turn_at.get_or_insert(at);
    }

    /// The user wrote to Main: another turn begins.
    pub fn turn(&mut self, at: i64) {
        self.turn_at = self.turn_at.max(Some(at));
    }

    pub fn report(&mut self, by: Author, at: i64, prints: Prints) {
        if prints.count == 0 {
            return;
        }
        if self.reports.len() >= MAX_REPORTS {
            let oldest = (0..self.reports.len()).min_by_key(|n| self.reports[*n].at);
            oldest.map(|n| self.reports.swap_remove(n));
        }
        self.reports.push(Report { by, at, prints });
    }

    pub fn call(&mut self, from: &str, call: &str, to: &str, at: i64, prints: Prints) {
        if call.len() > MAX_CALL_ID {
            return;
        }
        if self.calls.len() >= MAX_CALLS {
            self.calls.pop_front();
        }
        let turn_at = self.turn_at.unwrap_or(at);
        let (from, call, to) = (from.to_owned(), call.to_owned(), to.to_owned());
        self.calls.push_back(Message { from, call, to, woke: None, at, turn_at, prints });
    }

    fn waiting(&self, from: &str, call: &str) -> Option<usize> {
        self.calls.iter().position(|message| message.from == from && message.call == call)
    }

    /// What Claude Code adds to a result. It goes before `result`.
    pub fn answer(&mut self, from: &str, call: &str, delivered: bool, woke: Option<&str>) {
        let Some(n) = self.waiting(from, call) else { return };
        if delivered {
            self.calls[n].woke = woke.map(str::to_owned);
        } else {
            self.calls.remove(n);
        }
    }

    pub fn result(&mut self, from: &str, call: &str, error: bool, at: i64, said: &mut Said) {
        let Some(mut message) = self.waiting(from, call).and_then(|n| self.calls.remove(n)) else { return };
        let reply = said.reply(call);
        if error || reply.as_ref().is_some_and(|reply| reply.success == false) {
            return;
        }
        if message.woke.is_none() {
            let agent = reply.as_ref().and_then(|r| r.resumed_agent_id.as_str().or(r.revived_agent_id.as_str()));
            message.woke = agent.filter(|id| id.len() <= MAX_CALL_ID).map(str::to_owned);
        }
        self.sent.push((message, at));
    }

    /// Whether a message of Main reached that agent.
    pub fn main_wrote_to(&self, agent: &str) -> bool {
        let to = |message: &Message| message.from == "main" && (message.to == agent || message.woke.as_deref() == Some(agent));
        self.last_to.contains_key(agent) || self.sent.iter().any(|(message, _)| to(message))
    }

    /// The messages that arrived since the last time, with their hour. One without a proven recipient is none.
    pub fn settle(&mut self, people: &dyn People) -> Vec<(StoryKind, i64)> {
        let mut sent = std::mem::take(&mut self.sent);
        sent.sort_by_key(|(message, _)| message.at);
        let mut news = Vec::new();
        for (message, at) in sent {
            let agent = |id: &&str| **id != message.from && (**id == *"main" || people.has(id));
            let Some(to) = [Some(message.to.as_str()), message.woke.as_deref()].into_iter().flatten().find(agent) else { continue };
            let mut after_agent_ids = Vec::new();
            if message.from == "main" {
                let last = self.last_to.insert(to.to_owned(), message.at);
                after_agent_ids = self.origins(&message, to, last, people);
            }
            let (from_agent_id, to_agent_id) = (message.from.clone(), to.to_owned());
            news.push((StoryKind::Messaged { from_agent_id, to_agent_id, after_agent_ids }, at));
        }
        news
    }

    /// The agents whose report reached Main in the same turn, after its last message to `to`, and from which it names
    /// enough data that `to` had not reported itself. The ones with more data go first.
    fn origins(&self, message: &Message, to: &str, last: Option<i64>, people: &dyn People) -> Vec<String> {
        if message.prints.count < MIN_SHARED {
            return Vec::new();
        }
        let before = self.reports.iter().filter(|report| report.at <= message.at);
        let signed = before.filter_map(|report| {
            let by = match &report.by {
                Author::Agent(id) => Some(id.as_str()),
                Author::Launch(call) => people.of_launch(call),
            };
            Some((by?, report))
        });
        let (own, others): (Vec<_>, Vec<_>) = signed.partition(|(by, _)| *by == to);
        let mut known: Option<HashSet<Datum>> = None;
        let mut shared: HashMap<&str, (BTreeSet<Datum>, i64)> = HashMap::new();
        for (by, report) in others {
            if report.at < message.turn_at || last.is_some_and(|last| report.at <= last) || !people.is_of_main(by) {
                continue;
            }
            let known = known.get_or_insert_with(|| {
                own.iter().flat_map(|(_, report)| message.prints.shared(&report.prints, false)).collect()
            });
            let entry = shared.entry(by).or_default();
            entry.0.extend(message.prints.shared(&report.prints, true).into_iter().filter(|datum| !known.contains(datum)));
            entry.1 = entry.1.max(report.at);
        }
        let mut found: Vec<_> = shared.into_iter().filter(|(_, (data, _))| data.len() >= MIN_SHARED).collect();
        found.sort_by_key(|(by, (data, at))| (std::cmp::Reverse((data.len(), *at)), *by));
        found.into_iter().take(MAX_ORIGINS).map(|(by, _)| by.to_owned()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Prints {
        let mut prints = Prints::default();
        prints.read(text);
        prints
    }

    /// How many data two texts share.
    fn both(a: &str, b: &str) -> usize {
        let (a, b) = (read(a), read(b));
        let shared = a.shared(&b, true).len();
        assert_eq!(shared, b.shared(&a, true).len());
        shared
    }

    #[test]
    fn the_same_data_written_in_another_way_is_the_same() {
        for (a, b, data) in [
            (r"C:\dev\app\src\Lector.rs:42", "`src/lector.rs`, línea 42.", 2),
            ("crates/core/src/lector.rs:42-50", "(lector.rs:42:7)", 2),
            ("ver L42 de ./lector.rs", "lines 42 in lector.rs", 2),
            ("lector.rs: líneas 10 y línea 20", "lector.rs:10, lector.rs:20", 3),
            ("../src/index.ts#L42", "/dev/app/src/index.ts:42", 2),
            ("en src/lector.rs falla; lector.rs:42", "src/lector.rs:42", 2),
            ("`Sesion::leer_todo()`", "self.leer_todo", 1),
            ("/c/dev/app/lector.rs:42", r"C:\dev\app\lector.rs:42", 2),
            ("commit 1a2b3c4", "**1a2b3c4**", 1),
            ("en crates/office-core/tests/", r"C:\dev\crates\office-core\tests", 1),
        ] {
            assert_eq!(both(a, b), data, "{a} | {b}");
            assert_eq!((read(a).count, both(a, a)), (data, data), "{a}");
        }
        assert_eq!(read("src/lector.rs:42 y leer_todo").count, 3, "a path, a line and an identifier");
    }

    /// In doubt it is not the same.
    #[test]
    fn what_could_be_another_file_is_not_shared() {
        for (a, b) in [
            ("ui/panel/index.ts:10", "server/api/index.ts:10"),
            ("ui/lector.rs:42", "core/lector.rs:42"),
            ("/api/lector.rs:42", "/dev/api/lector.rs:42"),
            ("/d/dev/lector.rs:42", r"C:\dev\lector.rs:42"),
            ("/c/dev/lector.rs:42", "/dev/lector.rs:42"),
            ("index.ts:10", "ui/panel/index.ts:10"),
            ("mod.rs:10", "mod.rs:10"),
            ("lib.rs, línea 10", "src/lib.rs, línea 10"),
            // which of the two?
            ("a/lector.rs:42 y b/lector.rs:42", "lector.rs:42"),
            ("crates/office-core/tests", "/dev/office-core/tests"),
            // a line without its file, or too far from it
            ("en la línea 42", "en la línea 42"),
            ("L42", "L42"),
        ] {
            assert_eq!((both(a, b), both(b, a)), (0, 0), "{a} | {b}");
        }
        assert_eq!(both("lector.rs:10 y escritor.rs:20", "lector.rs:20 y escritor.rs:10"), 2, "each line with its own file");
        assert_eq!(both("lector.rs quedó bien. Falta la línea 42", "lector.rs:42"), 1);
    }

    #[test]
    fn the_words_of_a_sentence_say_nothing() {
        let text = "Hola: listo y/o probado el 23/12/2026 a las 10:45, p.ej. en GitHub (v1.2). Van 42 de 50, al 100 %. \
            El Test engineer de software-test-engineer no encontró nada. Seguí así... https://";
        assert_eq!(read(text).count, 0);
    }

    #[test]
    fn a_huge_text_is_looked_at_up_to_its_limits() {
        let many: String = (0..5_000).map(|n| format!("dato_{n} ")).collect();
        assert_eq!(read(&many).count, MAX_PRINTS);
        let paths: String = (0..5_000).map(|n| format!("carpeta/archivo{n}.rs:{n} ")).collect();
        assert_eq!((read(&paths).places.len(), read(&paths).count), (MAX_PATHS, 2 * MAX_PATHS - 1), "the line 0 is none");
        assert_eq!(read(&("ñ ".repeat(MAX_TEXT) + "dato_final")).count, 0);
    }

    /// Each block of a line of thousands is looked at once.
    #[test]
    fn a_line_is_parsed_once() {
        let blocks: Vec<Value> = (0..20_000)
            .map(|n| serde_json::json!({"type": "tool_use", "id": format!("t{n}"), "name": "SendMessage", "input": {"message": "dato_y"}}))
            .collect();
        let line = serde_json::json!({"message": {"content": blocks}}).to_string();
        let mut said = Said::new(line.as_bytes());
        let start = std::time::Instant::now();
        for n in 0..20_000 {
            assert_eq!(said.message(&format!("t{n}")).count, 1);
        }
        assert!(start.elapsed().as_secs() < 20, "it was parsed for each block");
        assert_eq!(said.message("t1").count, 0, "given once");
    }

    #[test]
    fn a_call_with_a_huge_id_is_none() {
        let mut relays = Relays::default();
        relays.call("main", &"x".repeat(MAX_CALL_ID + 1), "a", 1, Prints::default());
        assert!(relays.calls.is_empty());
        relays.call("main", &"x".repeat(MAX_CALL_ID), "a", 1, Prints::default());
        assert_eq!(relays.calls.len(), 1);
    }
}
