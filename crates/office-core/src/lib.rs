//! Agent Office core: pure Rust, no GUI, no watcher. See docs/decisions/0003.
pub mod agent_def;
pub mod codex;
pub mod config;
pub mod context;
pub mod control;
pub mod discovery;
pub mod dismiss;
pub mod launch;
pub mod layout;
pub mod line;
pub mod metrics;
pub mod model;
pub mod notify;
pub mod office;
pub mod optin;
pub mod peer;
pub mod place;
pub mod probe;
pub mod readers;
pub mod reducer;
pub mod resources;
pub mod roles;
pub mod story;
pub mod tasks;
pub mod tail;
pub mod timeline;
pub mod tool;
pub mod usage;

pub use config::Config;
pub use context::{ContextLevel, ContextView};
pub use dismiss::{DismissResult, Dismissals};
pub use model::*;
pub use office::Office;
pub use probe::{ProcessProbe, SystemProbe};
pub use tool::{Informs, ToolView};

// codex: local consumption estimate and historical scan.
pub mod quota;
pub mod scan;
// codex: session flow and quota-window cost summaries.
pub mod flow;

// codex: threshold policy for the active quota block.
pub mod quota_alert;
