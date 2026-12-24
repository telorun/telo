# Ends one program's whole process tree when its owner says so or is gone.
#
# The tree is held in a job object that ends every process in it when its last handle closes.
# Only this script holds one, and it ends with its owner: the owner is a Node process, which
# ends its children with it. Writes `ready`, then answers each line it reads:
#   adopt <pid>   puts the program, and whatever it started already, into the job
#   break         sends the program's console a CTRL+BREAK
# End of file ends the tree. Exit status 0: none of it is left.
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

public sealed class ProcessTree
{
    const uint KillOnJobClose = 0x2000;
    const int BasicAccounting = 1, ExtendedLimits = 9;
    const uint Terminate = 0x1, SetQuota = 0x100, QueryLimited = 0x1000, Synchronize = 0x100000;
    const uint SnapshotProcesses = 0x2;
    const uint CtrlBreak = 1;

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters { public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes; }

    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimitInformation
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct AccountingInformation
    {
        public long TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcessEntry
    {
        public uint Size, Usage, Id;
        public UIntPtr DefaultHeap;
        public uint Module, Threads, Parent;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string File;
    }

    delegate bool ConsoleHandler(uint control);

    [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimitInformation limits, int size);
    [DllImport("kernel32", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out AccountingInformation accounting, int size, IntPtr returned);
    [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32", SetLastError = true)] static extern bool FreeConsole();
    [DllImport("kernel32", SetLastError = true)] static extern bool AttachConsole(uint pid);
    [DllImport("kernel32", SetLastError = true)] static extern bool SetConsoleCtrlHandler(ConsoleHandler handler, bool add);
    [DllImport("kernel32", SetLastError = true)] static extern bool GenerateConsoleCtrlEvent(uint control, uint group);

    readonly IntPtr job;
    uint program;
    // Held by a field: a delegate the collector took would be called after it is gone.
    static readonly ConsoleHandler Ignore = delegate(uint control) { return true; };

    public ProcessTree()
    {
        job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        if (job == IntPtr.Zero) throw new Win32Exception();
        ExtendedLimitInformation limits = new ExtendedLimitInformation();
        limits.Basic.LimitFlags = KillOnJobClose;
        if (!SetInformationJobObject(job, ExtendedLimits, ref limits, Marshal.SizeOf(limits))) throw new Win32Exception();
    }

    // A child started from here on joins the job by itself, so this ends once a look finds no other.
    public void Adopt(uint pid)
    {
        program = pid;
        Dictionary<uint, long> held = new Dictionary<uint, long>();
        held[pid] = Assign(pid, 0);
        bool grew = true;
        while (grew)
        {
            grew = false;
            foreach (KeyValuePair<uint, uint> entry in ParentsByProcess())
            {
                long parentCreated;
                if (held.ContainsKey(entry.Key) || !held.TryGetValue(entry.Value, out parentCreated)) continue;
                long created = Assign(entry.Key, parentCreated);
                if (created < 0) continue;
                held[entry.Key] = created;
                grew = true;
            }
        }
    }

    // When the process was created; -1 for one that is gone, or older than its parent: a
    // process whose parent's number was given to another one.
    long Assign(uint pid, long notBefore)
    {
        IntPtr process = OpenProcess(Terminate | SetQuota | QueryLimited | Synchronize, false, pid);
        if (process == IntPtr.Zero)
        {
            if (Marshal.GetLastWin32Error() == 87) return -1;
            throw new Win32Exception();
        }
        try
        {
            long created, exited, kernel, user;
            if (!GetProcessTimes(process, out created, out exited, out kernel, out user)) throw new Win32Exception();
            if (created < notBefore) return -1;
            if (!AssignProcessToJobObject(job, process))
            {
                Win32Exception error = new Win32Exception();
                if (WaitForSingleObject(process, 0) != 0) throw error;
            }
            return created;
        }
        finally { CloseHandle(process); }
    }

    static List<KeyValuePair<uint, uint>> ParentsByProcess()
    {
        List<KeyValuePair<uint, uint>> found = new List<KeyValuePair<uint, uint>>();
        IntPtr snapshot = CreateToolhelp32Snapshot(SnapshotProcesses, 0);
        if (snapshot == new IntPtr(-1)) throw new Win32Exception();
        try
        {
            ProcessEntry entry = new ProcessEntry();
            entry.Size = (uint)Marshal.SizeOf(entry);
            for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry))
                found.Add(new KeyValuePair<uint, uint>(entry.Id, entry.Parent));
        }
        finally { CloseHandle(snapshot); }
        return found;
    }

    // The program has a console of its own, which only its tree shares; this process joins it to
    // send the event and ignores it.
    public void Break()
    {
        FreeConsole();
        if (!AttachConsole(program)) throw new Win32Exception();
        if (!SetConsoleCtrlHandler(Ignore, true)) throw new Win32Exception();
        if (!GenerateConsoleCtrlEvent(CtrlBreak, 0)) throw new Win32Exception();
    }

    public bool End()
    {
        if (!TerminateJobObject(job, 1)) throw new Win32Exception();
        for (int tries = 0; tries < 100; tries++)
        {
            AccountingInformation accounting;
            if (!QueryInformationJobObject(job, BasicAccounting, out accounting, Marshal.SizeOf(typeof(AccountingInformation)), IntPtr.Zero))
                throw new Win32Exception();
            if (accounting.ActiveProcesses == 0) return true;
            Thread.Sleep(100);
        }
        return false;
    }
}
'@

$tree = New-Object ProcessTree
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
    $words = $line.Split(' ')
    if ($words[0] -eq 'adopt') {
        $tree.Adopt([uint32]$words[1])
        [Console]::Out.WriteLine('adopted')
    }
    elseif ($words[0] -eq 'break') {
        # A program with no console takes no break; its owner ends it once its time is up.
        try { $tree.Break(); [Console]::Out.WriteLine('broken') }
        catch { [Console]::Out.WriteLine('refused ' + $_.Exception.Message) }
    }
}
if (-not $tree.End()) {
    [Console]::Error.WriteLine('some of its processes could not be ended')
    exit 1
}
exit 0
