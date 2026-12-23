//! The only door to the SQLite bases of other tools (docs/decisions/0051). A base belongs to a program that may be
//! writing in it, and that keeps its credentials there too. So each read opens, reads and closes; no file is made,
//! changed nor taken away; and SQLite itself refuses every table and column that the reader did not list, once it is
//! known that those are plain ones. What SQLite says of an error may carry a text of the base: it becomes a `Failure`
//! here, and goes no further.
use super::Failure;
use crate::place::{elsewhere, Disk, LocalDisk, Look};
use rusqlite::config::DbConfig;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization, TransactionOperation};
use rusqlite::limits::Limit;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, ErrorCode, OpenFlags, Params};
use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

/// The tables a reader can see, and the columns of each one. It does not come from outside.
pub type Allowed = &'static [(&'static str, &'static [&'static str])];

/// The longest a query can take.
const QUERY: Duration = Duration::from_millis(250);
/// How long a lock of its owner is waited for.
const BUSY: Duration = Duration::from_millis(50);
/// Steps of a query between two looks at the clock.
const STEPS: i32 = 100;
/// The longest value SQLite can make or take out of a row, in bytes. A query leaves out by itself what is over the
/// limits of its reader, which are lower: this is for what nobody thought of, that would take all the memory.
const LONGEST: i32 = 4 << 20;
/// The biggest `-wal` that is read. When its owner fell SQLite goes over all of it, and nothing can cut that. The usual
/// one is 4 MB, which is when SQLite empties it. This is 64 times that, and a disk that reads 100 MB/s goes over it in
/// less than the 5 s of a read.
const MAX_WAL: u64 = 256 << 20;
/// Reads in a row that its owner can spoil by writing in the middle.
const TRIES: usize = 3;
/// Where SQLite keeps what a base has.
const SCHEMA: &str = "sqlite_master";
/// What a query can call. None of them reaches out of the row it is given.
const FUNCTIONS: [&str; 3] = ["json_extract", "json_valid", "octet_length"];

#[derive(Clone, Copy, PartialEq)]
struct Stamp {
    len: u64,
    modified: Option<SystemTime>,
}

/// The files of a base as they are seen without opening them. Two that are the same had no write in between.
#[derive(Clone, Copy, PartialEq)]
pub struct Files {
    base: Stamp,
    wal: Option<Stamp>,
}

impl Files {
    /// Nobody has the base open without this file. It being there proves nothing: a crash leaves it.
    pub fn has_wal(&self) -> bool {
        self.wal.is_some()
    }

    /// There are writes that are only in the `-wal`.
    fn pending(&self) -> bool {
        self.wal.is_some_and(|wal| wal.len > 0)
    }
}

/// Looks at the files of a base. It has to be a plain file on a disk of this computer, with no link on its way.
pub fn look(path: &Path) -> Result<Files, Failure> {
    local(path)?;
    // of a base without `-wal` that was cut in the middle of a write, which only its owner can undo
    if stamp(&beside(path, "-journal"))?.is_some_and(|journal| journal.len > 0) {
        return Err(Failure::Busy);
    }
    let files = Files { base: stamp(path)?.ok_or(Failure::Absent)?, wal: stamp(&beside(path, "-wal"))? };
    if files.wal.is_some_and(|wal| wal.len > MAX_WAL) {
        return Err(Failure::Slow);
    }
    Ok(files)
}

fn local(path: &Path) -> Result<(), Failure> {
    if !path.is_absolute() {
        return Err(Failure::Io);
    }
    let mut here = PathBuf::new();
    for part in path.components() {
        here.push(part);
        match part {
            #[cfg(windows)]
            Component::Prefix(prefix) => match prefix.kind() {
                std::path::Prefix::Disk(drive) if LocalDisk.is_fixed(char::from(drive)) => continue,
                _ => return Err(Failure::Io),
            },
            Component::RootDir => continue,
            // a name that Windows reads as something else: a stream, or without its end
            Component::Normal(name) if cfg!(windows) => {
                let name = name.to_str().ok_or(Failure::Io)?;
                if name.contains(':') || name.ends_with(['.', ' ']) {
                    return Err(Failure::Io);
                }
            }
            Component::Normal(_) => {}
            _ => return Err(Failure::Io),
        }
        match LocalDisk.look(&here) {
            Look::Missing => return Err(Failure::Absent),
            Look::Folder if here != path => {}
            Look::File if here == path => return Ok(()),
            _ => return Err(Failure::Io),
        }
    }
    Err(Failure::Io)
}

/// The file SQLite keeps next to a base.
fn beside(path: &Path, end: &str) -> PathBuf {
    let mut name = OsString::from(path);
    name.push(end);
    name.into()
}

fn stamp(path: &Path) -> Result<Option<Stamp>, Failure> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !elsewhere(&meta) => Ok(Some(Stamp { len: meta.len(), modified: meta.modified().ok() })),
        Ok(_) => Err(Failure::Io),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(unseen(&err)),
    }
}

/// Why a file next to the base cannot be seen. While its owner takes it away, Windows says that it is not allowed, or
/// that somebody else has it.
fn unseen(err: &io::Error) -> Failure {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    const ERROR_LOCK_VIOLATION: i32 = 33;
    const ERROR_DELETE_PENDING: i32 = 303;
    let taken = [ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_DELETE_PENDING];
    match err.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied => Failure::Busy,
        _ if cfg!(windows) && err.raw_os_error().is_some_and(|code| taken.contains(&code)) => Failure::Busy,
        _ => Failure::Io,
    }
}

/// Runs `work` on the base, in a single read transaction that is over when this returns, whatever happens. It also
/// says how the files were before it.
///
/// Opening it «read only» is not enough: SQLite makes the `-wal` and the `-shm` that are missing. Without pending
/// writes it is opened as if nothing could change it, and if something did, what was read does not count. With them,
/// it is read next to its owner.
pub fn read<T>(
    path: &Path,
    allowed: Allowed,
    until: Instant,
    mut work: impl FnMut(&mut Base) -> Result<T, Failure>,
) -> Result<(T, Files), Failure> {
    for _ in 0..TRIES {
        let files = look(path)?;
        if files.pending() {
            let done = beside_owner(path, allowed, until, &mut work);
            // a file that failed while its owner was moving them
            if matches!(done, Err(Failure::Io)) && look(path) != Ok(files) {
                return Err(Failure::Busy);
            }
            return Ok((done?, files));
        }
        let done = Base::open(path, "immutable=1", allowed, until).and_then(|mut base| work(&mut base));
        // an error may come from the change too
        if look(path)? == files {
            return Ok((done?, files));
        }
    }
    Err(Failure::Busy)
}

/// Without a `-shm` its owner has to open the base first: only it can make one.
fn beside_owner<T>(
    path: &Path,
    allowed: Allowed,
    until: Instant,
    work: impl FnOnce(&mut Base) -> Result<T, Failure>,
) -> Result<T, Failure> {
    // SQLite would make again the one that its owner takes away right now. Held, they stay until the base is closed.
    let _held = (hold(&beside(path, "-wal"))?, hold(&beside(path, "-shm"))?);
    // declared after them, so it is closed before they are let go
    let mut base = Base::open(path, "readonly_shm=1", allowed, until)?;
    work(&mut base)
}

/// Opens a file that is there so that nobody can delete it, with the same sharing as SQLite.
fn hold(path: &Path) -> Result<File, Failure> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ_WRITE: u32 = 0x3;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.share_mode(FILE_SHARE_READ_WRITE).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|err| unseen(&err))?;
    match file.metadata() {
        Ok(meta) if meta.is_file() && !elsewhere(&meta) => Ok(file),
        _ => Err(Failure::Io),
    }
}

/// A base while it is read. Dropping it ends its transaction and closes it.
pub struct Base {
    conn: Connection,
    until: Instant,
}

impl Base {
    fn open(path: &Path, mode: &str, allowed: Allowed, until: Instant) -> Result<Self, Failure> {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW;
        let uri = uri(path, mode).ok_or(Failure::Io)?;
        let open = || {
            let mut conn = Connection::open_with_flags(uri, flags)?;
            conn.set_limit(Limit::SQLITE_LIMIT_LENGTH, LONGEST)?;
            conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
            conn.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
            // before anything else: from here on SQLite refuses what is not listed
            conn.authorizer(Some(permit_shape))?;
            conn.busy_timeout(BUSY)?;
            conn.execute_batch("begin")?;
            Ok(conn)
        };
        let mut base = Self { conn: open().map_err(failure)?, until };
        for (table, _) in allowed.iter().filter(|(table, _)| *table != SCHEMA) {
            base.plain(table)?;
        }
        base.conn.authorizer(Some(move |asked: AuthContext<'_>| permit(allowed, asked))).map_err(failure)?;
        Ok(base)
    }

    /// Whether `table` is one with rows of its own and none of its columns is worked out: SQLite does not ask whether
    /// what a generated column is made of can be read, so one with a listed name could give any other.
    fn plain(&mut self, table: &'static str) -> Result<(), Failure> {
        // a view and a virtual table have no page
        let own = "select rootpage from sqlite_master where type = 'table' and name = ?1";
        let own = self.whole(own, (table,), |row| row.int(0).is_some_and(|page| page > 0))?;
        // its last column says if one is hidden, or generated
        let columns = self.whole(&format!("pragma main.table_xinfo(\"{table}\")"), (), |row| row.int(6) == Some(0))?;
        let ok = own == [true] && !columns.is_empty() && columns.iter().all(|plain| *plain);
        ok.then_some(()).ok_or(Failure::Unknown)
    }

    /// Whether the base has every table and column that `sql` names. It runs nothing.
    pub fn check(&mut self, sql: &'static str) -> Result<(), Failure> {
        self.limit(QUERY)?;
        self.conn.prepare(sql).map(drop).map_err(failure)
    }

    /// What `each` takes of every row. `sql` is always written in the code: what comes from outside goes in `values`.
    pub fn rows<T>(
        &mut self,
        sql: &'static str,
        values: impl Params,
        each: impl FnMut(Row<'_>) -> T,
    ) -> Result<Vec<T>, Failure> {
        self.whole(sql, values, each)
    }

    /// The same, with the first rows that its time is enough for, and whether they are all. `left` is how many queries
    /// like this one are still to be made: each has its part of the time of the read, so none leaves the others without.
    pub fn some_rows<T>(
        &mut self,
        sql: &'static str,
        values: impl Params,
        left: usize,
        each: impl FnMut(Row<'_>) -> T,
    ) -> Result<(Vec<T>, bool), Failure> {
        let parts = u32::try_from(left).unwrap_or(u32::MAX).saturating_add(1);
        let term = self.limit(self.until.saturating_duration_since(Instant::now()) / parts)?;
        let mut list = Vec::new();
        match self.select(sql, values, term, &mut list, each).map_err(failure) {
            Ok(all) => Ok((list, all)),
            Err(Failure::Slow) => Ok((list, false)),
            Err(why) => Err(why),
        }
    }

    fn whole<T>(&mut self, sql: &str, values: impl Params, each: impl FnMut(Row<'_>) -> T) -> Result<Vec<T>, Failure> {
        let term = self.limit(QUERY)?;
        let mut list = Vec::new();
        let all = self.select(sql, values, term, &mut list, each).map_err(failure)?;
        all.then_some(list).ok_or(Failure::Slow)
    }

    /// Says whether it got to the end before `term`. A few steps can take long in a big row, so it is looked at in
    /// each one too.
    fn select<T>(
        &self,
        sql: &str,
        values: impl Params,
        term: Instant,
        list: &mut Vec<T>,
        mut each: impl FnMut(Row<'_>) -> T,
    ) -> rusqlite::Result<bool> {
        let mut query = self.conn.prepare(sql)?;
        let mut rows = query.query(values)?;
        while let Some(row) = rows.next()? {
            list.push(each(Row(row)));
            if Instant::now() >= term {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// The next query is cut after `most`, which is never more than `QUERY`, or when the time of the read is over.
    fn limit(&mut self, most: Duration) -> Result<Instant, Failure> {
        let now = Instant::now();
        if now >= self.until {
            return Err(Failure::Slow);
        }
        let term = self.until.min(now + most.min(QUERY));
        self.conn.progress_handler(STEPS, Some(move || Instant::now() >= term)).map_err(failure)?;
        Ok(term)
    }
}

/// A row of a query. A value of another type is no data.
pub struct Row<'a>(&'a rusqlite::Row<'a>);

impl Row<'_> {
    pub fn int(&self, at: usize) -> Option<i64> {
        match self.0.get_ref(at) {
            Ok(ValueRef::Integer(value)) => Some(value),
            _ => None,
        }
    }

    /// A number of any type, without its fraction.
    pub fn number(&self, at: usize) -> Option<i64> {
        match self.0.get_ref(at) {
            Ok(ValueRef::Integer(value)) => Some(value),
            Ok(ValueRef::Real(value)) => Some(value as i64),
            _ => None,
        }
    }

    pub fn text(&self, at: usize) -> Option<&str> {
        match self.0.get_ref(at) {
            Ok(ValueRef::Text(bytes)) => std::str::from_utf8(bytes).ok(),
            _ => None,
        }
    }
}

/// What can be asked to know the shape of the tables. No reader can ask for it.
fn permit_shape(asked: AuthContext<'_>) -> Authorization {
    let ok = match asked.action {
        AuthAction::Select | AuthAction::Transaction { operation: TransactionOperation::Begin } => true,
        AuthAction::Read { table_name: SCHEMA, column_name } => ["type", "name", "rootpage"].contains(&column_name),
        AuthAction::Pragma { pragma_name, .. } => pragma_name == "table_xinfo",
        _ => false,
    };
    if ok { Authorization::Allow } else { Authorization::Deny }
}

fn permit(allowed: Allowed, asked: AuthContext<'_>) -> Authorization {
    let ok = match asked.action {
        AuthAction::Select | AuthAction::Transaction { operation: TransactionOperation::Begin } => true,
        AuthAction::Read { table_name, column_name } => {
            asked.database_name == Some("main")
                && allowed.iter().any(|(table, columns)| *table == table_name && columns.contains(&column_name))
        }
        AuthAction::Function { function_name } => FUNCTIONS.contains(&function_name),
        _ => false,
    };
    if ok { Authorization::Allow } else { Authorization::Deny }
}

/// The path as SQLite takes it with options. Any other character goes as its bytes.
fn uri(path: &Path, mode: &str) -> Option<String> {
    let text = path.to_str()?;
    let mut uri = String::from("file:///");
    for byte in text.strip_prefix('/').unwrap_or(text).bytes() {
        match byte {
            b'\\' if cfg!(windows) => uri.push('/'),
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b':' | b'.' | b'_' | b'-' => uri.push(char::from(byte)),
            _ => uri.push_str(&format!("%{byte:02X}")),
        }
    }
    Some(format!("{uri}?mode=ro&{mode}"))
}

fn failure(err: rusqlite::Error) -> Failure {
    const SHORT_READ: i32 = rusqlite::ffi::SQLITE_IOERR_SHORT_READ;
    let err = match err {
        rusqlite::Error::SqliteFailure(err, _) | rusqlite::Error::SqlInputError { error: err, .. } => err,
        _ => return Failure::Unknown,
    };
    match err.code {
        // read only: the `-shm` is not ready, and only its owner can put it right
        ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked | ErrorCode::FileLockingProtocolFailed | ErrorCode::ReadOnly => {
            Failure::Busy
        }
        ErrorCode::OperationInterrupted => Failure::Slow,
        ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase => Failure::Damaged,
        ErrorCode::SystemIoFailure if err.extended_code.get() == SHORT_READ => Failure::Damaged,
        ErrorCode::SystemIoFailure | ErrorCode::CannotOpen | ErrorCode::PermissionDenied | ErrorCode::OutOfMemory => Failure::Io,
        // a table or a column that is not there, or that nobody listed
        _ => Failure::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::super::opencode;
    use super::*;

    const ALLOWED: Allowed = &[("message", &["id", "data"]), ("session", &["id"])];

    fn later() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    /// A base with something secret, closed. Its folder has every character that a path can and a URI cannot. The tables
    /// are the ones of OpenCode, with less columns that are not for a reader.
    fn base() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("año 100%25 #1 & más=1;+");
        std::fs::create_dir(&folder).unwrap();
        let path = folder.join("invented.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "pragma journal_mode = wal;
             create table session (id text, title text, parent_id text, directory text, agent text, model text, share_url text,
                tokens_input integer, tokens_output integer, tokens_reasoning integer, tokens_cache_read integer,
                tokens_cache_write integer, time_created integer, time_updated integer, time_archived integer);
             create table message (id text, data text, session_id text, time_created integer, time_updated integer);
             create table part (id text, message_id text, time_created integer, time_updated integer, data text);
             create table session_v2 (id text, title text);
             create table credential (value text);
             create table account (token text);
             create table account_state (active_account_id text);
             create table control_account (token text);
             create table session_share (secret text);
             create table env_secret (value text);
             create table event (data text);
             create table todo (content text);
             insert into session (id, title) values ('ses_1', 'PRIV_title');
             insert into message (id, data) values ('msg_1', '{\"role\": \"user\"}');
             insert into credential values ('PRIV_credential');
             insert into account values ('PRIV_account');",
        )
        .unwrap();
        conn.close().unwrap();
        (dir, path)
    }

    fn names(path: &Path) -> Vec<String> {
        let entries = std::fs::read_dir(path.parent().unwrap()).unwrap();
        entries.map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect()
    }

    /// The error of SQLite is looked at, not only that there is one: a query with a mistake would fail too. It is the
    /// same with the list of a reader, so nothing of this can be added to it.
    #[test]
    fn ac8_only_what_is_listed_can_be_read() {
        let (_dir, path) = base();
        let free = Connection::open(&path).unwrap();
        free.execute_batch("begin").unwrap();
        for (who, allowed) in [("this test", ALLOWED), ("OpenCode", opencode::ALLOWED)] {
            let base = Base::open(&path, "immutable=1", allowed, later()).unwrap();
            // that it is refused, by its code or by its words when it is a function
            let ask = |sql: &str| {
                let mut list = Vec::new();
                let done = base.select(sql, (), later(), &mut list, |row| row.text(0).map(str::to_owned));
                done.map(|_| list).map_err(|err| match err {
                    rusqlite::Error::SqlInputError { msg, .. } => msg.starts_with("not authorized to use function"),
                    err => err.sqlite_error_code() == Some(ErrorCode::AuthorizationForStatementDenied),
                })
            };
            for sql in [
                "select value from credential",
                "select token from account",
                "select active_account_id from account_state",
                "select token from control_account",
                "select secret from session_share",
                "select value from env_secret",
                "select data from event",
                "select content from todo",
                "select id from session_v2",
                "select title from session",
                "select share_url from session",
                "select id from part",
                "select sql from sqlite_master",
                "select id from session where title = 'PRIV_title'",
                "select id from session order by title",
                "select (select value from credential) from session",
                "select id from session where exists (select 1 from credential where value > '')",
                "with other as (select value from credential) select * from other",
                "select id from session union select value from credential",
                "select 1 from credential",
                "select count(*) from credential",
                "select * from session",
                "select rowid from session",
                "select upper(id) from session",
                "select name from pragma_table_info('session')",
                "pragma table_xinfo(session)",
                "pragma main.table_xinfo(\"session\")",
                "pragma user_version",
                "pragma query_only = 0",
                "pragma writable_schema = 1",
                "attach ':memory:' as other",
                "insert into session (id) values ('x')",
                "update session set id = 'x'",
                "delete from session",
                "create temp table other (id)",
                "drop table session",
            ] {
                assert_eq!(ask(sql), Err(true), "{who}: {sql}");
                assert!(free.prepare(sql).is_ok(), "{sql}: it is right, and only the list refuses it");
            }
            // and what is listed is there
            assert_eq!(ask("select id from session"), Ok(vec![Some("ses_1".into())]));
            let field = "select json_extract(data, '$.role') from message where octet_length(data) < 99 and json_valid(data)";
            assert_eq!(ask(field), Ok(vec![Some("user".into())]));
        }
        // to a reader it is one more shape that it does not know
        let refused = read(&path, ALLOWED, later(), |base| base.rows("select value from credential", (), |_| ()));
        assert_eq!(refused.err(), Some(Failure::Unknown));
    }

    /// SQLite does not ask whether a generated column can read the others, so the query alone would give the title.
    #[test]
    fn ac8_a_listed_name_cannot_be_another_thing() {
        const AGENT: &str = "select agent from session";
        for change in [
            "alter table session drop column agent; alter table session add column agent text generated always as (title) virtual",
            "drop table session; create table session (id text, title text, agent text generated always as (title) stored);
             insert into session (id, title) values ('ses_1', 'PRIV_title')",
            "alter table message add column other text generated always as (data)",
            "alter table part add column other text generated always as (data)",
            "alter table session rename to kept; create view session as select id, title as agent from kept",
            "drop table message; create virtual table message using fts5(id, data)",
        ] {
            let (_dir, path) = base();
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(change).unwrap();
            assert!(conn.prepare(AGENT).is_ok(), "{change}");
            conn.close().unwrap();
            let mut asked = false;
            let found = read(&path, opencode::ALLOWED, later(), |base| {
                asked = true;
                base.rows(AGENT, (), |row| row.text(0).map(str::to_owned))
            });
            assert_eq!(found.err(), Some(Failure::Unknown), "{change}");
            assert!(!asked, "{change}: the reader asks nothing of it");
        }
    }

    #[test]
    fn a_value_that_is_too_long_is_not_taken_out() {
        let (_dir, path) = base();
        let conn = Connection::open(&path).unwrap();
        conn.execute("update session set directory = hex(zeroblob(?1))", (LONGEST,)).unwrap();
        conn.close().unwrap();
        let base = Base::open(&path, "immutable=1", opencode::ALLOWED, later()).unwrap();
        let mut list = Vec::new();
        let long = base.select("select directory from session", (), later(), &mut list, |_| ());
        assert_eq!(long.unwrap_err().sqlite_error_code(), Some(ErrorCode::TooBig));
        // its row can still be asked for the rest
        let short = "select id, case when octet_length(directory) <= 9 then directory end from session";
        let mut list = Vec::new();
        base.select(short, (), later(), &mut list, |row| (row.text(0).map(str::to_owned), row.text(1).is_some())).unwrap();
        assert_eq!(list, [(Some("ses_1".into()), false)]);
    }

    #[test]
    fn a_query_that_is_cut_gives_what_it_had() {
        let (_dir, path) = base();
        let conn = Connection::open(&path).unwrap();
        for _ in 0..6 {
            conn.execute_batch("insert into message (id, data) select id, data from message").unwrap();
        }
        conn.close().unwrap();
        let some = |left: usize, each: u64| {
            let start = Instant::now();
            let found = read(&path, ALLOWED, later(), |base| {
                base.some_rows("select id from message", (), left, |_| std::thread::sleep(Duration::from_millis(each)))
            });
            let (rows, all) = found.unwrap().0;
            (rows.len(), all, start.elapsed())
        };
        let (rows, all, _) = some(0, 0);
        assert_eq!((rows, all), (64, true));
        let (rows, all, took) = some(0, 20);
        assert!((1..64).contains(&rows) && !all && took < Duration::from_secs(1), "{rows} in {took:?}");
        // with many others to come it has less, and never nothing
        let (fewer, all, _) = some(99, 20);
        assert!((1..rows).contains(&fewer) && !all, "{fewer} and {rows}");
        // the ones that are asked for whole are whole or nothing
        let found = read(&path, ALLOWED, later(), |base| {
            base.rows("select id from message", (), |_| std::thread::sleep(Duration::from_millis(20)))
        });
        assert_eq!(found.err(), Some(Failure::Slow));
    }

    #[test]
    fn ac11_a_query_that_does_not_end_is_cut() {
        let (_dir, path) = base();
        let conn = Connection::open(&path).unwrap();
        for _ in 0..12 {
            conn.execute_batch("insert into message (id, data) select id, data from message").unwrap();
        }
        const ENDLESS: &str = "select a.id from message a, message b, message c, message d where a.id = 'x' or b.id = 'x' or c.id = d.data";
        let cut = |until: Duration| {
            let start = Instant::now();
            let found = read(&path, ALLOWED, start + until, |base| base.rows(ENDLESS, (), |_| ()));
            assert_eq!(found.err(), Some(Failure::Slow));
            start.elapsed()
        };
        let alone = cut(Duration::from_secs(5));
        assert!((QUERY..Duration::from_secs(1)).contains(&alone), "{alone:?}");
        // the term of the whole read, if it is before
        let less = cut(Duration::from_millis(60));
        assert!(less < QUERY, "{less:?}");
        // and it is told between queries too
        let slow = read(&path, ALLOWED, Instant::now() + Duration::from_millis(30), |base| {
            std::thread::sleep(Duration::from_millis(40));
            base.rows("select id from session", (), |_| ())
        });
        assert_eq!(slow.err(), Some(Failure::Slow));
        // each query has its own time
        let both = read(&path, ALLOWED, later(), |base| {
            assert_eq!(base.rows(ENDLESS, (), |_| ()).err(), Some(Failure::Slow));
            base.rows("select id from session", (), |_| ())
        });
        assert_eq!(both.unwrap().0.len(), 1);
        // the one that can be short gives what it had, also when SQLite itself is stopped
        let short = read(&path, ALLOWED, later(), |base| base.some_rows(ENDLESS, (), 0, |_| ()));
        assert_eq!(short.unwrap().0, (vec![], false));
    }

    /// Between the look at the files and the opening, its owner closed the base: its files are not made again.
    #[test]
    fn files_that_its_owner_took_away_are_not_made() {
        let (_dir, path) = base();
        let count = |base: &mut Base| base.rows("select id from session", (), |_| ());
        assert_eq!(beside_owner(&path, ALLOWED, later(), count).err(), Some(Failure::Busy));
        assert_eq!(names(&path), ["invented.db"]);
        std::fs::write(beside(&path, "-wal"), "something").unwrap();
        assert_eq!(beside_owner(&path, ALLOWED, later(), count).err(), Some(Failure::Busy));
        assert_eq!(read(&path, ALLOWED, later(), count).err(), Some(Failure::Busy));
        assert_eq!(names(&path).len(), 2);
    }

    /// SQLite holds them too once it has them open: this is for what goes before that.
    #[cfg(windows)]
    #[test]
    fn a_file_that_is_held_cannot_be_taken_away() {
        let (_dir, path) = base();
        let held = hold(&path).unwrap();
        assert!(std::fs::remove_file(&path).is_err());
        drop(held);
        assert!(std::fs::remove_file(&path).is_ok());
    }

    #[test]
    fn a_file_that_its_owner_is_taking_away_is_busy() {
        assert_eq!(unseen(&io::ErrorKind::PermissionDenied.into()), Failure::Busy);
        assert_eq!(unseen(&io::ErrorKind::NotFound.into()), Failure::Busy);
        assert_eq!(unseen(&io::ErrorKind::InvalidData.into()), Failure::Io);
        if cfg!(windows) {
            // not allowed, somebody else has it, it is being deleted; and a disk that fails
            let of = |code| unseen(&io::Error::from_raw_os_error(code));
            assert_eq!([5, 32, 303, 1117].map(of), [Failure::Busy, Failure::Busy, Failure::Busy, Failure::Io]);
        }
    }

    #[test]
    fn a_wal_that_is_too_long_is_not_read() {
        let (_dir, path) = base();
        // it has a length and nothing is written in it
        let wal = File::create(beside(&path, "-wal")).unwrap();
        wal.set_len(MAX_WAL).unwrap();
        assert!(look(&path).is_ok_and(|files| files.pending()));
        wal.set_len(MAX_WAL + 1).unwrap();
        assert_eq!(look(&path).err(), Some(Failure::Slow));
        let start = Instant::now();
        assert_eq!(read(&path, ALLOWED, later(), |_| Ok(())).err(), Some(Failure::Slow));
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn what_was_read_while_it_changed_does_not_count() {
        let (_dir, path) = base();
        let conn = Connection::open(&path).unwrap();
        let mut reads = 0;
        let mut look = |changes: usize| {
            reads = 0;
            read(&path, ALLOWED, later(), |base| {
                reads += 1;
                if reads <= changes {
                    // into the base itself, as when its owner empties the `-wal`
                    conn.execute_batch("insert into session (id) values ('x'); pragma wal_checkpoint(truncate)").unwrap();
                    return Err(Failure::Damaged);
                }
                base.rows("select id from session", (), |_| ()).map(|rows| (reads, rows.len()))
            })
            .map(|(found, _)| found)
        };
        assert_eq!(look(1), Ok((2, 2)));
        assert_eq!(look(9), Err(Failure::Busy));
    }

    #[test]
    fn only_a_plain_file_of_this_computer_is_opened() {
        let (dir, path) = base();
        let why = |path: &Path| look(path).err();
        assert_eq!(why(&path), None);
        assert_eq!(why(path.parent().unwrap()), Some(Failure::Io));
        assert_eq!(why(Path::new("invented.db")), Some(Failure::Io));
        assert_eq!(why(&dir.path().join("..").join("invented.db")), Some(Failure::Io));
        assert_eq!(why(&path.join("under a file.db")), Some(Failure::Io));
        assert_eq!(why(&dir.path().join("nobody.db")), Some(Failure::Absent));
        if cfg!(windows) {
            for path in [r"\\server\share\invented.db", r"\\?\C:\invented.db", r"\\.\C:\invented.db", r"C:invented.db"] {
                assert_eq!(why(Path::new(path)), Some(Failure::Io), "{path}");
            }
            let mut stream = OsString::from(&path);
            stream.push(":other");
            assert_eq!(why(Path::new(&stream)), Some(Failure::Io));
        }
        // the write that was cut is only for its owner
        std::fs::write(beside(&path, "-journal"), "something").unwrap();
        assert_eq!(why(&path), Some(Failure::Busy));
    }
}
