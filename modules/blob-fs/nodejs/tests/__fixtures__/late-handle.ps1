# A process stopped inside its rename: it has opened the entry it is about to rename, and does the
# rename by that handle when it is told to. Opens $env:TELO_LATE_ENTRY and writes `opened`, then
# answers each line it reads:
#   rename <path>   renames the entry, replacing what may be replaced; answers the Win32 error, or 0
#   close           closes the handle; answers `closed`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public sealed class LateHandle
{
    const uint Delete = 0x10000, Synchronize = 0x100000;
    const uint ShareReadWriteDelete = 7;
    const uint OpenExisting = 3;
    const uint BackupSemantics = 0x02000000;
    const int RenameInfo = 3;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool SetFileInformationByHandle(SafeFileHandle file, int infoClass, IntPtr info, uint size);

    readonly SafeFileHandle handle;

    public LateHandle(string entry)
    {
        handle = CreateFileW(entry, Delete | Synchronize, ShareReadWriteDelete, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);
        if (handle.IsInvalid) throw new Win32Exception();
    }

    public int Rename(string target)
    {
        // FILE_RENAME_INFO: ReplaceIfExists padded to a handle, RootDirectory, FileNameLength, FileName.
        byte[] name = Encoding.Unicode.GetBytes(target);
        int lengthAt = 2 * IntPtr.Size, nameAt = lengthAt + 4;
        byte[] info = new byte[nameAt + name.Length + 2];
        info[0] = 1;
        BitConverter.GetBytes(name.Length).CopyTo(info, lengthAt);
        name.CopyTo(info, nameAt);
        GCHandle pinned = GCHandle.Alloc(info, GCHandleType.Pinned);
        try
        {
            if (SetFileInformationByHandle(handle, RenameInfo, pinned.AddrOfPinnedObject(), (uint)info.Length)) return 0;
            return Marshal.GetLastWin32Error();
        }
        finally { pinned.Free(); }
    }

    public void Close() { handle.Dispose(); }
}
'@

$late = New-Object LateHandle $env:TELO_LATE_ENTRY
[Console]::Out.WriteLine('opened')
while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ($line -eq 'close') {
        $late.Close()
        [Console]::Out.WriteLine('closed')
    }
    elseif ($line.StartsWith('rename ')) {
        [Console]::Out.WriteLine($late.Rename($line.Substring(7)))
    }
}
