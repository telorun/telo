//! Process control on Windows: one run in a Job Object of its own (killed with
//! the front), made by `telo-process-containment`, on a fresh pseudoconsole
//! (ConPTY) or on pipes. Windows has no signal to ask a process tree to end, so
//! stopping a run ends its job at once.
//! No Node twin — the crate runs where no runtime is (see the crate README).

use std::collections::BTreeMap;
use std::ffi::{c_void, OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::{Arc, MutexGuard};

use telo_process_containment::{Owner, Tree};

use windows_sys::Win32::Foundation::{
    SetHandleInformation, ERROR_BROKEN_PIPE, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::System::Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess, InitializeProcThreadAttributeList,
    UpdateProcThreadAttribute, WaitForSingleObject, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, INFINITE, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

use crate::slot::protocol::{IoMode, OutputStream, RunRequest};

pub const DEFAULT_SIZE: (u16, u16) = (80, 24);
/// The exit code a run whose job was ended reports.
const TERMINATED_CODE: u32 = 1;

/// Kept for the seam's shape: no `waitpid(-1)` exists here to race a spawn.
pub fn spawn_lock() -> MutexGuard<'static, ()> {
    telo_process_containment::spawn_lock()
}

struct RunObjects {
    tree: Tree,
    process: OwnedHandle,
}

#[derive(Clone)]
pub struct RunHandle(Arc<RunObjects>);

impl std::fmt::Debug for RunHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RunHandle")
    }
}

/// The pseudoconsole of a `tty` run. Closing it ends the run's output stream.
pub struct Terminal(HPCON);

unsafe impl Send for Terminal {}
unsafe impl Sync for Terminal {}

impl Terminal {
    pub fn resize(&self, cols: u16, rows: u16) -> io::Result<()> {
        let result = unsafe { ResizePseudoConsole(self.0, coord(cols, rows)) };
        if result < 0 {
            return Err(io::Error::from_raw_os_error(result));
        }
        Ok(())
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        unsafe { ClosePseudoConsole(self.0) };
    }
}

pub struct SpawnedRun {
    pub pid: u32,
    pub handle: RunHandle,
    pub stdin: File,
    pub output: Vec<(OutputStream, File)>,
    pub terminal: Option<Terminal>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExitOutcome {
    Code(i32),
    Signal(String),
}

pub const TERMINATE_NAME: &str = "the job's end";

pub fn resolve_cwd(cwd: &str, workspace: &Path) -> PathBuf {
    let path = Path::new(cwd);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        workspace.join(path)
    }
}

pub fn spawn(request: &RunRequest, workspace: &Path, containment: &Owner) -> io::Result<SpawnedRun> {
    let command_line = command_line(&request.argv);
    let environment = environment_block(&request.env);
    let cwd = wide(resolve_cwd(&request.cwd, workspace).as_os_str());
    match request.io {
        IoMode::Tty => spawn_on_console(containment, command_line, environment, cwd, request.size.unwrap_or(DEFAULT_SIZE)),
        IoMode::Streams => spawn_on_pipes(containment, command_line, environment, cwd),
    }
}

/// Waits for the run's process on a thread of its own and reports its code.
pub fn watch_exit(run: &SpawnedRun, on_exit: Box<dyn FnOnce(ExitOutcome) + Send>) {
    let objects = Arc::clone(&run.handle.0);
    let spawned = std::thread::Builder::new().name("exit-watch".into()).spawn(move || {
        let process = objects.process.as_raw_handle() as HANDLE;
        let mut code: u32 = TERMINATED_CODE;
        unsafe {
            if WaitForSingleObject(process, INFINITE) == WAIT_OBJECT_0 {
                GetExitCodeProcess(process, &mut code);
            }
        }
        on_exit(ExitOutcome::Code(code as i32));
    });
    if let Err(error) = spawned {
        crate::log::error(&format!("cannot watch run pid {}: {error}; ending its job", run.pid));
        let _ = kill(&run.handle);
    }
}

/// After the run's process ended: the pseudoconsole is closed, so its output
/// reads to the end.
pub fn release_terminal(terminal: &mut Option<Terminal>) {
    terminal.take();
}

pub fn is_end_of_output(stream: OutputStream, error: &io::Error) -> bool {
    // A pseudoconsole's pipe and a plain pipe end alike, whichever stream it carries.
    let _ = stream;
    error.raw_os_error() == Some(ERROR_BROKEN_PIPE as i32)
}

pub fn terminate(handle: &RunHandle) -> io::Result<bool> {
    handle.0.tree.terminate()
}

pub fn kill(handle: &RunHandle) -> io::Result<bool> {
    handle.0.tree.end()
}

/// The run's process ended: what it left in its job is ended (a failure is the owner's report's).
pub fn reaped(handle: &RunHandle) {
    handle.0.tree.reaped();
}

/// Exits are watched per run on Windows; nothing is reaped.
pub fn reap_all() -> io::Result<Vec<(u32, ExitOutcome)>> {
    Ok(Vec::new())
}

pub fn become_subreaper() -> io::Result<()> {
    Ok(())
}

/// A pipe as `(read, write)`, neither end inheritable.
fn pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let mut read: HANDLE = std::ptr::null_mut();
    let mut write: HANDLE = std::ptr::null_mut();
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: std::ptr::null_mut(),
        bInheritHandle: 0,
    };
    if unsafe { CreatePipe(&mut read, &mut write, &attributes, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    unsafe { Ok((OwnedHandle::from_raw_handle(read as _), OwnedHandle::from_raw_handle(write as _))) }
}

fn inheritable(handle: &OwnedHandle) -> io::Result<()> {
    if unsafe { SetHandleInformation(handle.as_raw_handle() as HANDLE, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// A process-thread attribute list holding `count` attributes.
struct AttributeList(Vec<u8>);

impl AttributeList {
    fn new(count: u32) -> io::Result<Self> {
        let mut size = 0usize;
        unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), count, 0, &mut size) };
        let mut buffer = vec![0u8; size];
        if unsafe { InitializeProcThreadAttributeList(buffer.as_mut_ptr() as _, count, 0, &mut size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(AttributeList(buffer))
    }

    fn as_ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr() as _
    }

    fn set(&mut self, attribute: usize, value: *const c_void, size: usize) -> io::Result<()> {
        let updated = unsafe {
            UpdateProcThreadAttribute(self.as_ptr(), 0, attribute, value, size, std::ptr::null_mut(), std::ptr::null())
        };
        if updated == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

impl Drop for AttributeList {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.as_ptr()) };
    }
}

fn spawn_on_console(
    containment: &Owner,
    command_line: Vec<u16>,
    environment: Vec<u16>,
    cwd: Vec<u16>,
    (cols, rows): (u16, u16),
) -> io::Result<SpawnedRun> {
    let (input_read, input_write) = pipe()?;
    let (output_read, output_write) = pipe()?;
    let mut console: HPCON = unsafe { std::mem::zeroed() };
    let created = unsafe {
        CreatePseudoConsole(
            coord(cols, rows),
            input_read.as_raw_handle() as HANDLE,
            output_write.as_raw_handle() as HANDLE,
            0,
            &mut console,
        )
    };
    if created < 0 {
        return Err(io::Error::from_raw_os_error(created));
    }
    let terminal = Terminal(console);
    // The pseudoconsole holds its own copies.
    drop(input_read);
    drop(output_write);
    let mut attributes = AttributeList::new(1)?;
    attributes.set(
        PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
        terminal.0 as *const c_void,
        std::mem::size_of::<HPCON>(),
    )?;
    let mut startup: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    // The run's standard handles are the pseudoconsole's, never the front's own.
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
    startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
    startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
    startup.lpAttributeList = attributes.as_ptr();
    let (pid, process, tree) = create_process(containment, command_line, environment, cwd, &mut startup, false)?;
    Ok(SpawnedRun {
        pid,
        handle: RunHandle(Arc::new(RunObjects { tree, process })),
        stdin: File::from(input_write),
        output: vec![(OutputStream::Tty, File::from(output_read))],
        terminal: Some(terminal),
    })
}

fn spawn_on_pipes(containment: &Owner, command_line: Vec<u16>, environment: Vec<u16>, cwd: Vec<u16>) -> io::Result<SpawnedRun> {
    let (stdin_read, stdin_write) = pipe()?;
    let (stdout_read, stdout_write) = pipe()?;
    let (stderr_read, stderr_write) = pipe()?;
    for child_end in [&stdin_read, &stdout_write, &stderr_write] {
        inheritable(child_end)?;
    }
    // Only these three are inherited, whatever else the front holds inheritable.
    let handles: [HANDLE; 3] = [
        stdin_read.as_raw_handle() as HANDLE,
        stdout_write.as_raw_handle() as HANDLE,
        stderr_write.as_raw_handle() as HANDLE,
    ];
    let mut attributes = AttributeList::new(1)?;
    attributes.set(
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
        handles.as_ptr() as *const c_void,
        std::mem::size_of_val(&handles),
    )?;
    let mut startup: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = handles[0];
    startup.StartupInfo.hStdOutput = handles[1];
    startup.StartupInfo.hStdError = handles[2];
    startup.lpAttributeList = attributes.as_ptr();
    let (pid, process, tree) = create_process(containment, command_line, environment, cwd, &mut startup, true)?;
    drop((stdin_read, stdout_write, stderr_write));
    Ok(SpawnedRun {
        pid,
        handle: RunHandle(Arc::new(RunObjects { tree, process })),
        stdin: File::from(stdin_write),
        output: vec![(OutputStream::Stdout, File::from(stdout_read)), (OutputStream::Stderr, File::from(stderr_read))],
        terminal: None,
    })
}

/// Creates the process suspended; the containment crate puts it in a job of its
/// own before it runs a single instruction, then lets it run.
fn create_process(
    containment: &Owner,
    mut command_line: Vec<u16>,
    environment: Vec<u16>,
    cwd: Vec<u16>,
    startup: &mut STARTUPINFOEXW,
    inherit: bool,
) -> io::Result<(u32, OwnedHandle, Tree)> {
    let mut information: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let created = unsafe {
        CreateProcessW(
            std::ptr::null(),
            command_line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            i32::from(inherit),
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
            environment.as_ptr() as *const c_void,
            cwd.as_ptr(),
            &startup.StartupInfo,
            &mut information,
        )
    };
    if created == 0 {
        return Err(io::Error::last_os_error());
    }
    let process = unsafe { OwnedHandle::from_raw_handle(information.hProcess as _) };
    let thread = unsafe { OwnedHandle::from_raw_handle(information.hThread as _) };
    let tree = containment.contain_suspended(process.as_handle(), thread.as_handle())?;
    Ok((information.dwProcessId, process, tree))
}

fn coord(cols: u16, rows: u16) -> COORD {
    COORD { X: cols as i16, Y: rows as i16 }
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain(std::iter::once(0)).collect()
}

/// The argv as one command line, quoted as `CommandLineToArgvW` reads it back.
fn command_line(argv: &[String]) -> Vec<u16> {
    let mut line = String::new();
    for (index, arg) in argv.iter().enumerate() {
        if index > 0 {
            line.push(' ');
        }
        quote_into(&mut line, arg);
    }
    wide(OsStr::new(&line))
}

fn quote_into(line: &mut String, arg: &str) {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\u{b}', '"']) {
        line.push_str(arg);
        return;
    }
    line.push('"');
    let mut backslashes = 0;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                line.extend(std::iter::repeat('\\').take(backslashes * 2 + 1));
                line.push('"');
                backslashes = 0;
            }
            other => {
                line.extend(std::iter::repeat('\\').take(backslashes));
                line.push(other);
                backslashes = 0;
            }
        }
    }
    line.extend(std::iter::repeat('\\').take(backslashes * 2));
    line.push('"');
}

/// The front's environment overlaid with the run's, names compared without case.
fn environment_block(overlay: &BTreeMap<String, String>) -> Vec<u16> {
    let mut merged: BTreeMap<String, (OsString, OsString)> = BTreeMap::new();
    for (name, value) in std::env::vars_os() {
        merged.insert(name.to_string_lossy().to_uppercase(), (name, value));
    }
    for (name, value) in overlay {
        merged.insert(name.to_uppercase(), (OsString::from(name), OsString::from(value)));
    }
    let mut block = Vec::new();
    for (_, (name, value)) in merged {
        block.extend(name.encode_wide());
        block.push(u16::from(b'='));
        block.extend(value.encode_wide());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

#[cfg(test)]
mod tests {
    use super::quote_into;

    #[test]
    fn quotes_as_command_line_to_argv_reads() {
        let quoted = |arg: &str| {
            let mut line = String::new();
            quote_into(&mut line, arg);
            line
        };
        assert_eq!(quoted("plain"), "plain");
        assert_eq!(quoted(""), "\"\"");
        assert_eq!(quoted("a b"), "\"a b\"");
        assert_eq!(quoted("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(quoted("dir\\ "), "\"dir\\ \"");
        assert_eq!(quoted("end\\"), "end\\");
        assert_eq!(quoted("end \\"), "\"end \\\\\"");
    }
}
