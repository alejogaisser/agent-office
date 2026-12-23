//! Messages between agents (ADR 0042) and whose report a message carries (ADR 0043). A message has a recipient only if
//! it is an agent of the session, and an origin only with evidence: Main names data of a report that just reached it.
//! Texts are compared here and nowhere else. Of each one only the fingerprints of its distinctive data are kept, in
//! memory and with a key of this run: neither ever leaves this module.
use super::StoryKind;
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
/// Names written like an identifier that any text can have.
const COMMON: [&str; 12] = [
    "GitHub", "JavaScript", "TypeScript", "PowerShell", "OpenAI", "DevOps", "YouTube", "LinkedIn", "macOS", "iPhone",
    "WebGL", "WebView",
];

/// Fingerprints of the paths, identifiers and line numbers of a text. It has no `Debug` on purpose.
#[derive(Default)]
pub struct Prints(HashSet<u64>);

impl Prints {
    /// Of the `message` of the calls of a line: the one with that id, or all the ones of that tool.
    pub fn of_call(line: &[u8], tool: &str, id: Option<&str>) -> Prints {
        Self::of_blocks(line, |block| {
            let it = block["name"] == tool && id.map_or(true, |id| block["id"] == id);
            it.then(|| &block["input"]["message"])
        })
    }

    /// Of the result of a call.
    pub fn of_result(line: &[u8], id: &str) -> Prints {
        Self::of_blocks(line, |block| (block["tool_use_id"] == id).then(|| &block["content"]))
    }

    fn of_blocks(line: &[u8], pick: impl Fn(&Value) -> Option<&Value>) -> Prints {
        let mut prints = Prints::default();
        let Ok(line) = serde_json::from_slice::<Value>(line) else { return prints };
        for said in line["message"]["content"].as_array().into_iter().flatten().filter_map(pick) {
            match said {
                Value::String(text) => prints.read(text),
                Value::Array(blocks) => blocks.iter().filter_map(|block| block["text"].as_str()).for_each(|t| prints.read(t)),
                _ => {}
            }
        }
        prints
    }

    fn read(&mut self, text: &str) {
        let part = |c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | '/' | '\\' | ':' | '~'));
        let text = text.char_indices().nth(MAX_TEXT).map_or(text, |(end, _)| &text[..end]);
        let mut before = "";
        for word in text.split(part).filter(|word| !word.is_empty()) {
            self.read_word(word, before);
            before = word;
        }
    }

    fn read_word(&mut self, word: &str, before: &str) {
        let word = word.split_once("://").map_or(word, |(_, rest)| rest);
        let word = word.trim_matches(['.', ':', '-']);
        // `file.rs:12`, `file.rs:12:5` and `file.rs:12-20`, and not the drive of `C:\file.rs`
        let colon = word.char_indices().skip(2).find(|(_, c)| *c == ':').map(|(at, _)| at);
        let (name, place) = colon.map_or((word, ""), |at| (&word[..at], &word[at + 1..]));
        if let Some(path) = path(name) {
            self.add('p', &path);
            self.add_line(place);
            return;
        }
        if matches!(before.trim_end_matches('.').to_lowercase().as_str(), "línea" | "líneas" | "linea" | "lineas" | "line" | "lines") {
            self.add_line(word);
        }
        if let Some(number) = word.strip_prefix('L').filter(|rest| rest.len() > 1) {
            self.add_line(number);
        }
        word.split(['.', ':', '/', '\\', '-', '~']).filter(|part| is_identifier(part)).for_each(|part| self.add('i', part));
    }

    fn add_line(&mut self, text: &str) {
        let digits = text.bytes().take_while(u8::is_ascii_digit).count();
        // a word such as `3d` is no number
        if digits > 0 && !text[digits..].starts_with(char::is_alphabetic) {
            self.add('l', text[..digits].trim_start_matches('0'));
        }
    }

    fn add(&mut self, kind: char, what: &str) {
        static KEY: OnceLock<RandomState> = OnceLock::new();
        if self.0.len() < MAX_PRINTS && !what.is_empty() {
            self.0.insert(KEY.get_or_init(RandomState::new).hash_one((kind, what)));
        }
    }
}

/// How a path is compared: a file by its name, since a text can give it whole or not, and a folder by its last two names.
fn path(word: &str) -> Option<String> {
    let names: Vec<&str> = word.split(['/', '\\']).filter(|name| !name.is_empty()).collect();
    let last = *names.last()?;
    let of_file = last.rsplit_once('.').is_some_and(|(stem, kind)| {
        let known = (1..=5).contains(&kind.len()) && kind.starts_with(|c: char| c.is_ascii_lowercase());
        known && kind.bytes().all(|b| b.is_ascii_alphanumeric()) && (stem.chars().count() > 1 || names.len() > 1)
    });
    if of_file {
        return Some(last.to_lowercase());
    }
    let whole = word.starts_with(['/', '\\', '~']) || word.as_bytes().get(1) == Some(&b':');
    // neither a date nor «y/o»
    let of_folder = names.len() > if whole { 1 } else { 2 } && names.iter().any(|name| name.contains(char::is_alphabetic));
    of_folder.then(|| names[names.len() - 2..].join("/").to_lowercase())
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
        if prints.0.is_empty() {
            return;
        }
        if self.reports.len() >= MAX_REPORTS {
            let oldest = (0..self.reports.len()).min_by_key(|n| self.reports[*n].at);
            oldest.map(|n| self.reports.swap_remove(n));
        }
        self.reports.push(Report { by, at, prints });
    }

    pub fn call(&mut self, from: &str, call: &str, to: &str, at: i64, prints: Prints) {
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

    pub fn result(&mut self, from: &str, call: &str, error: bool, at: i64) {
        let message = self.waiting(from, call).and_then(|n| self.calls.remove(n));
        self.sent.extend(message.filter(|_| !error).map(|message| (message, at)));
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
        if message.prints.0.len() < MIN_SHARED {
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
        let mut shared: HashMap<&str, (BTreeSet<u64>, i64)> = HashMap::new();
        for (by, report) in others {
            if report.at < message.turn_at || last.is_some_and(|last| report.at <= last) || !people.is_of_main(by) {
                continue;
            }
            let news = report.prints.0.intersection(&message.prints.0);
            let news = news.filter(|print| !own.iter().any(|(_, report)| report.prints.0.contains(print)));
            let entry = shared.entry(by).or_default();
            entry.0.extend(news);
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

    fn read(text: &str) -> HashSet<u64> {
        let mut prints = Prints::default();
        prints.read(text);
        prints.0
    }

    #[test]
    fn the_same_data_written_in_another_way_is_the_same() {
        for (a, b) in [
            (r"C:\dev\app\src\Lector.rs:42", "`src/lector.rs`, línea 42."),
            ("crates/core/src/lector.rs:42-50", "(lector.rs:42:7)"),
            ("ver L42 de ./lector.rs", "lines 42 in lector.rs"),
            ("`Sesion::leer_todo()`", "self.leer_todo"),
            ("commit 1a2b3c4", "**1a2b3c4**"),
            ("en crates/office-core/tests/", "/dev/office-core/tests"),
        ] {
            assert!(!read(a).is_empty(), "{a}");
            assert_eq!(read(a), read(b), "{a} | {b}");
        }
        assert_eq!(read("src/lector.rs:42 y leer_todo").len(), 3, "a path, a line and an identifier");
    }

    #[test]
    fn the_words_of_a_sentence_say_nothing() {
        let text = "Hola: listo y/o probado el 23/12/2026 a las 10:45, p.ej. en GitHub (v1.2). Van 42 de 50, al 100 %. \
            El Test engineer de software-test-engineer no encontró nada. Seguí así... https://";
        assert_eq!(read(text).len(), 0);
    }

    #[test]
    fn a_huge_text_is_looked_at_up_to_its_limits() {
        let many: String = (0..5_000).map(|n| format!("dato_{n} ")).collect();
        assert_eq!(read(&many).len(), MAX_PRINTS);
        assert_eq!(read(&("ñ ".repeat(MAX_TEXT) + "dato_final")).len(), 0);
    }
}
