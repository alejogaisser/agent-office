//! ADR 0041: seeing everybody does not read more whole transcripts. Alone in its file: it measures the whole process.
#![cfg(windows)]
mod kit;
use kit::*;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessIoCounters, IO_COUNTERS};

fn read_so_far() -> usize {
    // SAFETY: a plain struct of numbers that the call fills, and the handle of this process, which needs no closing
    let counters = unsafe {
        let mut counters: IO_COUNTERS = std::mem::zeroed();
        assert_ne!(GetProcessIoCounters(GetCurrentProcess(), &mut counters), 0);
        counters
    };
    counters.ReadTransferCount as usize
}

/// AC2: the limit of stage 1 for the ones that are read, and up to 80 KiB for each one that is not.
#[test]
fn opening_a_session_reads_its_limit_and_a_little_of_each_unread_one() {
    const LIMIT: usize = 256 * KIB;
    const READ: usize = 8;
    const ALL: usize = 60;
    let now = now_ms();
    let env = Env::with_main(now);
    let filler = serde_json::json!({"type": "attachment", "pad": "x".repeat(KIB)}).to_string();
    for n in 0..ALL {
        let at = now - 5 * HOUR - n as i64 * MIN;
        let mut lines = vec![filler.clone(); 300];
        lines.insert(0, prompt(at - MIN));
        lines.push(end(at, "m"));
        env.sub(&format!("a{n:02}"), CODER, 1, &lines, at);
    }
    let before = read_so_far();
    let office = env.office_with(now, |cfg| cfg.max_initial_read_bytes = LIMIT as u64);
    let read = read_so_far() - before;
    let s = session(&office);
    assert_eq!(s.agents.len(), ALL + 1);
    assert!(s.agents.iter().all(|a| a.model.is_some()));
    // of stage 1: the parts, and the head of each file read in part, for its start
    let whole = 4 * LIMIT + READ * 16 * KIB;
    // Main and the `.meta.json` files
    let small = 32 * KIB;
    let limit = whole + (ALL - READ) * 80 * KIB + small;
    assert!(read <= limit, "{} KiB, over {}", read / KIB, limit / KIB);
    assert!(read > 4 * LIMIT, "{} KiB: it counts nothing", read / KIB);
}
