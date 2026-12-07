//! Windows: a Job Object per child with kill-on-job-close, the process created suspended, put in its job and
//! only then resumed, so nothing it starts runs outside the job. Only the owner holds the job's handle, never
//! inheritable: when the owner dies in any way the OS closes it and the whole tree ends. A contained owner's
//! children's jobs nest inside its own job (Windows 8 and later), so a nested owner works the same. There is
//! no keeper.
//!
//! The one module of the crate where `unsafe` is allowed: Job Objects, thread enumeration and resuming have no
//! safe binding. Each `unsafe` block is one Win32 call whose handles are owned (`OwnedHandle`) or borrowed for
//! the call's duration, and whose structures are sized and zeroed as the call documents.

use std::ffi::c_void;
use std::io;
use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::os::windows::process::CommandExt;
use std::process::{Command, ExitCode};
use std::sync::Arc;

use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
    TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{OpenThread, ResumeThread, TerminateProcess, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME};

use crate::{spawn_lock, Input, Report, Settings, KEEP_CHILDREN};

/// The exit code of a process whose job was ended.
const ENDED_CODE: u32 = 1;

pub struct Shared {
    settings: Settings,
}

impl Shared {
    pub fn start(settings: Settings) -> io::Result<Arc<Shared>> {
        Ok(Arc::new(Shared { settings }))
    }

    pub fn keeper_id(&self) -> Option<u32> {
        None
    }

    pub fn report(&self) -> Report {
        Arc::clone(&self.settings.report)
    }
}

pub struct Tree {
    job: OwnedHandle,
}

impl Tree {
    /// Windows has no signal asking a tree to end: the job is ended at once.
    pub fn terminate(&self) -> io::Result<bool> {
        self.end()
    }

    pub fn end(&self) -> io::Result<bool> {
        end_job(&self.job)?;
        Ok(true)
    }

    /// Nothing watches a job but its handle.
    pub fn release(&self) {}
}

fn end_job(job: &OwnedHandle) -> io::Result<()> {
    if unsafe { TerminateJobObject(job.as_raw_handle() as HANDLE, ENDED_CODE) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// A job of its own whose processes all end when its last handle closes. Not inheritable.
fn new_job() -> io::Result<OwnedHandle> {
    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if job.is_null() {
        return Err(io::Error::last_os_error());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(job as RawHandle) };
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let set = unsafe {
        SetInformationJobObject(
            job.as_raw_handle() as HANDLE,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if set == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(job)
}

fn assign(job: &OwnedHandle, process: RawHandle) -> io::Result<()> {
    if unsafe { AssignProcessToJobObject(job.as_raw_handle() as HANDLE, process as HANDLE) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Ends a suspended process that could not be put in a job, and answers `error` with whatever that failed.
fn end_process(process: RawHandle, error: io::Error) -> io::Error {
    if unsafe { TerminateProcess(process as HANDLE, ENDED_CODE) } == 0 {
        let ending = io::Error::last_os_error();
        return io::Error::new(error.kind(), format!("{error}; and the process could not be ended: {ending}"));
    }
    error
}

/// Ends a job whose process could not be resumed, and answers `error` with whatever that failed.
fn abandon(job: &OwnedHandle, error: io::Error) -> io::Error {
    match end_job(job) {
        Ok(()) => error,
        Err(ending) => io::Error::new(error.kind(), format!("{error}; and its job could not be ended: {ending}")),
    }
}

pub fn contain_suspended(process: BorrowedHandle<'_>, thread: BorrowedHandle<'_>) -> io::Result<Tree> {
    let job = match new_job() {
        Ok(job) => job,
        Err(error) => return Err(end_process(process.as_raw_handle(), error)),
    };
    if let Err(error) = assign(&job, process.as_raw_handle()) {
        return Err(end_process(process.as_raw_handle(), error));
    }
    if unsafe { ResumeThread(thread.as_raw_handle() as HANDLE) } == u32::MAX {
        return Err(abandon(&job, io::Error::last_os_error()));
    }
    Ok(Tree { job })
}

/// Resumes every thread of the suspended process `pid` — its main thread, the only one it has. The standard
/// library keeps no handle to it, so it is found by enumeration.
fn resume_threads(pid: u32) -> io::Result<()> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot as RawHandle) };
    let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
    let mut more = unsafe { Thread32First(snapshot.as_raw_handle() as HANDLE, &mut entry) } != 0;
    let mut resumed = 0;
    while more {
        if entry.th32OwnerProcessID == pid {
            let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
            if thread.is_null() {
                return Err(io::Error::last_os_error());
            }
            let thread = unsafe { OwnedHandle::from_raw_handle(thread as RawHandle) };
            if unsafe { ResumeThread(thread.as_raw_handle() as HANDLE) } == u32::MAX {
                return Err(io::Error::last_os_error());
            }
            resumed += 1;
        }
        more = unsafe { Thread32Next(snapshot.as_raw_handle() as HANDLE, &mut entry) } != 0;
    }
    if resumed == 0 {
        return Err(io::Error::new(io::ErrorKind::NotFound, format!("no thread of process {pid} to resume")));
    }
    Ok(())
}

pub fn spawn(mut command: Command, stdin: Input, flags: u32) -> io::Result<(tokio::process::Child, u32, Tree)> {
    command.stdin(stdin.stdio()).creation_flags(flags | CREATE_SUSPENDED);
    let job = new_job()?;
    let mut command = tokio::process::Command::from(command);
    let child = {
        let _spawning = spawn_lock();
        command.spawn()?
    };
    let id = child.id().expect("a child not yet waited on has its id");
    let process = child.raw_handle().expect("a child not yet waited on has its handle");
    if let Err(error) = assign(&job, process) {
        return Err(end_process(process, error));
    }
    if let Err(error) = resume_threads(id) {
        return Err(abandon(&job, error));
    }
    Ok((child, id, Tree { job }))
}

pub fn keep_children() -> ExitCode {
    eprintln!("{KEEP_CHILDREN}: Windows contains children with Job Objects and runs no keeper");
    ExitCode::from(2)
}
