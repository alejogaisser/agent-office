// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // S13: the hook of the control and its cleanup run without opening a window.
    if let Some(code) = agent_office_lib::cli_mode() {
        std::process::exit(code);
    }
    agent_office_lib::run()
}
