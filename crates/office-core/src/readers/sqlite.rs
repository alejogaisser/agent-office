//! The only door to the SQLite bases of other tools (docs/decisions/0051). A base belongs to a program that may be
//! writing in it, and that keeps its credentials there too. So each read opens, reads and closes; no file is made,
//! changed nor taken away; and SQLite itself refuses every table and column that the reader did not list. What
//! SQLite says of an error may carry a text of the base: it becomes a `Failure` here, and goes no further.
use super::Failure;
use crate::place::{elsewhere, Disk, LocalDisk, Look};
use rusqlite::hooks::{AuthAction, AuthContext, Authorization, TransactionOperation};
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
const STEPS: i32 = 1_000;
/// Reads in a row that its owner can spoil by writing in the middle.
const TRIES: usize = 3;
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
    Ok(Files { base: stamp(path)?.ok_or(Failure::Absent)?, wal: stamp(&beside(path, "-wal"))? })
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
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        _ => Err(Failure::Io),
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
            return Ok((beside_owner(path, allowed, until, &mut work)?, files));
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
    work(&mut Base::open(path, "readonly_shm=1", allowed, until)?)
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
    let file = options.open(path).map_err(|err| match err.kind() {
        // the second one is how Windows says that it is being deleted
        io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied => Failure::Busy,
        _ => Failure::Io,
    })?;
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
            // before anything else: from here on SQLite refuses what is not listed
            conn.authorizer(Some(move |asked: AuthContext<'_>| permit(allowed, asked)))?;
            conn.busy_timeout(BUSY)?;
            conn.execute_batch("begin")?;
            Ok(conn)
        };
        Ok(Self { conn: open().map_err(failure)?, until })
    }

    /// Whether the base has every table and column that `sql` names. It runs nothing.
    pub fn check(&mut self, sql: &'static str) -> Result<(), Failure> {
        self.limit()?;
        self.conn.prepare(sql).map(drop).map_err(failure)
    }

    /// What `each` takes of every row. `sql` is always written in the code: what comes from outside goes in `values`.
    pub fn rows<T>(
        &mut self,
        sql: &'static str,
        values: impl Params,
        each: impl FnMut(Row<'_>) -> T,
    ) -> Result<Vec<T>, Failure> {
        self.limit()?;
        self.select(sql, values, each).map_err(failure)
    }

    fn select<T>(&self, sql: &str, values: impl Params, mut each: impl FnMut(Row<'_>) -> T) -> rusqlite::Result<Vec<T>> {
        let mut query = self.conn.prepare(sql)?;
        let mut rows = query.query(values)?;
        let mut list = Vec::new();
        while let Some(row) = rows.next()? {
            list.push(each(Row(row)));
        }
        Ok(list)
    }

    /// The next query is cut when its time is over, or the one of the whole read.
    fn limit(&mut self) -> Result<(), Failure> {
        let now = Instant::now();
        if now >= self.until {
            return Err(Failure::Slow);
        }
        let term = self.until.min(now + QUERY);
        self.conn.progress_handler(STEPS, Some(move || Instant::now() >= term)).map_err(failure)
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

    pub fn text(&self, at: usize) -> Option<&str> {
        match self.0.get_ref(at) {
            Ok(ValueRef::Text(bytes)) => std::str::from_utf8(bytes).ok(),
            _ => None,
        }
    }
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
    use super::*;

    const ALLOWED: Allowed = &[("message", &["id", "data"]), ("session", &["id"])];

    fn later() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    /// A base with something secret, closed. Its folder has every character that a path can and a URI cannot.
    fn base() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("año 100%25 #1 & más=1;+");
        std::fs::create_dir(&folder).unwrap();
        let path = folder.join("invented.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "pragma journal_mode = wal;
             create table session (id text, title text);
             create table message (id text, data text);
             create table credential (value text);
             create table account (token text);
             insert into session values ('ses_1', 'PRIV_title');
             insert into message values ('msg_1', '{\"role\": \"user\"}');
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

    /// The error of SQLite is looked at, not only that there is one: a query with a mistake would fail too.
    #[test]
    fn ac8_only_what_is_listed_can_be_read() {
        let (_dir, path) = base();
        let base = Base::open(&path, "immutable=1", ALLOWED, later()).unwrap();
        // that it is refused, by its code or by its words when it is a function
        let ask = |sql: &str| {
            base.select(sql, (), |row| row.text(0).map(str::to_owned)).map_err(|err| match err {
                rusqlite::Error::SqlInputError { msg, .. } => msg.starts_with("not authorized to use function"),
                err => err.sqlite_error_code() == Some(ErrorCode::AuthorizationForStatementDenied),
            })
        };
        let free = Connection::open(&path).unwrap();
        free.execute_batch("begin").unwrap();
        for sql in [
            "select value from credential",
            "select token from account",
            "select title from session",
            "select id from session where title = 'PRIV_title'",
            "select id from session order by title",
            "select (select value from credential) from session",
            "select id from session where exists (select 1 from credential where value > '')",
            "with other as (select value from credential) select * from other",
            "select id from session union select value from credential",
            "select 1 from credential",
            "select count(*) from credential",
            "select * from session",
            "select name from sqlite_master",
            "select rowid from session",
            "select upper(id) from session",
            "select name from pragma_table_info('session')",
            "pragma user_version",
            "pragma query_only = 0",
            "pragma writable_schema = 1",
            "attach ':memory:' as other",
            "insert into session values ('x', 'y')",
            "update session set id = 'x'",
            "delete from session",
            "create temp table other (id)",
            "drop table session",
        ] {
            assert_eq!(ask(sql), Err(true), "{sql}");
            assert!(free.prepare(sql).is_ok(), "{sql}: it is right, and only the list refuses it");
        }
        // and what is listed is there
        assert_eq!(ask("select id from session"), Ok(vec![Some("ses_1".into())]));
        let field = "select json_extract(data, '$.role') from message where octet_length(data) < 99 and json_valid(data)";
        assert_eq!(ask(field), Ok(vec![Some("user".into())]));
        // to a reader it is one more shape that it does not know
        let refused = read(&path, ALLOWED, later(), |base| base.rows("select value from credential", (), |_| ()));
        assert_eq!(refused.err(), Some(Failure::Unknown));
    }

    #[test]
    fn ac11_a_query_that_does_not_end_is_cut() {
        let (_dir, path) = base();
        let conn = Connection::open(&path).unwrap();
        for _ in 0..12 {
            conn.execute_batch("insert into message select id, data from message").unwrap();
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

    /// While it is read nobody can take them away, or SQLite would make them.
    #[cfg(windows)]
    #[test]
    fn the_files_next_to_it_stay_while_it_is_read() {
        let (_dir, path) = base();
        let files = ["-wal", "-shm"].map(|end| beside(&path, end));
        for file in &files {
            std::fs::write(file, "").unwrap();
        }
        let gone = beside_owner(&path, ALLOWED, later(), |_| Ok(files.each_ref().map(|file| std::fs::remove_file(file).is_ok())));
        assert_eq!(gone.ok(), Some([false, false]));
        // and after it, they can
        assert_eq!(files.each_ref().map(|file| std::fs::remove_file(file).is_ok()), [true, true]);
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
                    conn.execute_batch("insert into session values ('x', 'y'); pragma wal_checkpoint(truncate)").unwrap();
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
