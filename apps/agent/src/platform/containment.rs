//! Contained children, through `telo-process-containment`: a child spawned through an [`Owner`] ends, with
//! every process it started, when this process ends, however it ends. On Windows each child is in a Job Object
//! of its own with kill-on-job-close; on Linux and macOS it leads a process group of its own, which a keeper —
//! this executable re-run as `telo-agent keep-children` ([`KEEP_CHILDREN`], dispatched first by `main`) —
//! ends when this process is gone: SIGTERM, then SIGKILL after the owner's stop grace. A host driver spawns
//! every child it starts through one `Owner`; the session front, a child of its own, contains its runs the
//! same way. No Node twin.

pub use telo_process_containment::{keep_children, Contained, Ending, Exit, Input, Keeper, Owner, Settings, KEEP_CHILDREN};
