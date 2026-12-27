//! S14: who is listening on the control channel (ADR 0017).
//!
//! Before a hook prints a decision it checks, in layers, that the one that answers is the Agent
//! Office process named in the port file: (a) that pid is alive and runs this very exe, (b) the
//! `snonce` proof (permissions only, see `control.rs`) and (c) that pid owns the connection. The Win32
//! calls sit behind small pure functions with tests. Anything that cannot be checked is «false»:
//! the hook then exits without a decision and Claude shows its own dialog.
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::Path;

/// Whether the file name of `image` (a full image path) is the file name of `own`, ignoring case.
pub fn exe_name_matches(image: &str, own: &Path) -> bool {
    let name = image.rsplit(['\\', '/']).next().unwrap_or("");
    match own.file_name().and_then(|n| n.to_str()) {
        Some(o) => !name.is_empty() && name.eq_ignore_ascii_case(o),
        None => false,
    }
}

/// The owner pid of the connection whose local end is `local` and whose remote end is
/// `remote`, from the raw bytes of a `MIB_TCPTABLE_OWNER_PID` (a `u32` count, then rows of six
/// `u32`: state, local addr, local port, remote addr, remote port, pid; addresses in network
/// order and ports in network order in the low 16 bits).
pub fn owner_in_table(buf: &[u8], local: SocketAddrV4, remote: SocketAddrV4) -> Option<u32> {
    let word = |i: usize| -> Option<u32> {
        let b = buf.get(i * 4..i * 4 + 4)?;
        Some(u32::from_ne_bytes([b[0], b[1], b[2], b[3]]))
    };
    let n = word(0)? as usize;
    let addr = |a: &SocketAddrV4| (u32::from_ne_bytes(a.ip().octets()), a.port());
    let (la, lp) = addr(&local);
    let (ra, rp) = addr(&remote);
    for r in 0..n {
        let base = 1 + r * 6;
        let row: Vec<u32> = (0..6).map(|k| word(base + k)).collect::<Option<Vec<_>>>()?;
        let port = |w: u32| u16::from_be((w & 0xffff) as u16);
        if row[1] == la && port(row[2]) == lp && row[3] == ra && port(row[4]) == rp {
            return Some(row[5]);
        }
    }
    None
}

/// Whether process `pid` is alive and runs the same exe file name as this process.
#[cfg(windows)]
pub fn same_exe_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    let Ok(own) = std::env::current_exe() else { return false };
    if pid == 0 {
        return false;
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h as usize == 0 {
            return false;
        }
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len) != 0;
        CloseHandle(h);
        ok && exe_name_matches(&String::from_utf16_lossy(&buf[..len as usize]), &own)
    }
}

#[cfg(not(windows))]
pub fn same_exe_alive(_pid: u32) -> bool {
    false
}

/// The pid that owns the established loopback connection `local` <-> `remote` (as seen from the
/// side of `local`). For the hook: `local` is the address it connected to (the app's end) and
/// `remote` is its own address.
#[cfg(windows)]
pub fn tcp_owner_pid(local: SocketAddrV4, remote: SocketAddrV4) -> Option<u32> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, TCP_TABLE_OWNER_PID_CONNECTIONS};
    const AF_INET: u32 = 2;
    const INSUFFICIENT_BUFFER: u32 = 122;
    let mut size: u32 = 0;
    let mut buf: Vec<u8> = Vec::new();
    for _ in 0..4 {
        let ptr = if buf.is_empty() { std::ptr::null_mut() } else { buf.as_mut_ptr().cast() };
        let rc = unsafe { GetExtendedTcpTable(ptr, &mut size, 0, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0) };
        match rc {
            0 => return owner_in_table(&buf[..(size as usize).min(buf.len())], local, remote),
            INSUFFICIENT_BUFFER => buf = vec![0u8; size as usize + 512],
            _ => return None,
        }
    }
    None
}

#[cfg(not(windows))]
pub fn tcp_owner_pid(_local: SocketAddrV4, _remote: SocketAddrV4) -> Option<u32> {
    None
}

/// `127.0.0.1:port`.
pub fn loopback(port: u16) -> SocketAddrV4 {
    SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(la: [u8; 4], lp: u16, ra: [u8; 4], rp: u16, pid: u32) -> Vec<u8> {
        let mut v = Vec::new();
        for w in [5u32, u32::from_ne_bytes(la), lp.to_be() as u32, u32::from_ne_bytes(ra), rp.to_be() as u32, pid] {
            v.extend_from_slice(&w.to_ne_bytes());
        }
        v
    }

    fn table(rows: &[Vec<u8>]) -> Vec<u8> {
        let mut v = (rows.len() as u32).to_ne_bytes().to_vec();
        for r in rows {
            v.extend_from_slice(r);
        }
        v
    }

    #[test]
    fn exe_name_ignores_case_and_folders() {
        let own = Path::new("C:\\apps\\Agent-Office.exe");
        assert!(exe_name_matches("c:\\other\\agent-office.EXE", own));
        assert!(exe_name_matches("/tmp/agent-office.exe", own));
        assert!(!exe_name_matches("C:\\Windows\\System32\\cmd.exe", own));
        assert!(!exe_name_matches("", own));
        assert!(!exe_name_matches("C:\\x\\", own));
        assert!(!exe_name_matches("C:\\x\\agent-office.exe", Path::new("")));
    }

    #[test]
    fn table_lookup_finds_the_owner_of_the_exact_connection() {
        let t = table(&[
            row([127, 0, 0, 1], 5000, [127, 0, 0, 1], 6000, 11),
            row([127, 0, 0, 1], 6000, [127, 0, 0, 1], 5000, 22),
            row([127, 0, 0, 1], 6000, [127, 0, 0, 1], 5001, 33),
        ]);
        assert_eq!(owner_in_table(&t, loopback(6000), loopback(5000)), Some(22));
        assert_eq!(owner_in_table(&t, loopback(6000), loopback(5001)), Some(33));
        assert_eq!(owner_in_table(&t, loopback(5000), loopback(6000)), Some(11));
        assert_eq!(owner_in_table(&t, loopback(6000), loopback(4999)), None);
    }

    #[test]
    fn table_lookup_survives_a_short_or_empty_buffer() {
        assert_eq!(owner_in_table(&[], loopback(1), loopback(2)), None);
        let mut t = table(&[row([127, 0, 0, 1], 6000, [127, 0, 0, 1], 5000, 22)]);
        t.truncate(t.len() - 3);
        assert_eq!(owner_in_table(&t, loopback(6000), loopback(5000)), None);
    }

    #[cfg(windows)]
    #[test]
    fn same_exe_alive_is_false_for_other_processes_and_true_for_ourselves() {
        // this test binary is not "agent-office.exe", but it is its own image name
        assert!(same_exe_alive(std::process::id()));
        assert!(!same_exe_alive(0));
    }

    #[cfg(windows)]
    #[test]
    fn tcp_owner_pid_finds_our_own_connection() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let c = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        let (_s, _) = l.accept().unwrap();
        let mine = match c.local_addr().unwrap() {
            std::net::SocketAddr::V4(a) => a,
            _ => panic!("v4"),
        };
        assert_eq!(tcp_owner_pid(loopback(port), mine), Some(std::process::id()));
        assert_eq!(tcp_owner_pid(loopback(port), loopback(1)), None);
    }
}
