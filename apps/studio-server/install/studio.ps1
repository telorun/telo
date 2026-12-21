# Installs and starts telo-studio-server on Windows:
#
#   irm https://telo.sh/studio.ps1 | iex
#
# It downloads the executable of this release for this machine into <root>\bin, holds it to checksums.txt of the
# same release, and starts it, which opens the browser signed in. Run again, it downloads only a newer release,
# then starts. Everything is written under the root, %LOCALAPPDATA%\telo-studio-server, the directory the server
# itself keeps its state in; there are no PATH edits, no services and no certificates. Arguments go to the server
# unchanged (--port, --no-open, ...); `--state-dir <dir>` (or `--state-dir=<dir>`) is the one setting the script reads
# too: the root is <dir> in place of the per-user one:
#
#   & ([scriptblock]::Create((irm https://telo.sh/studio.ps1))) --port 7601
#
# The release renders the version and the address of its files in below; a copy that still holds a placeholder is a
# template.

function Install-TeloStudioServer {
    param([string[]]$ServerArguments)

    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $version = '@TELO_STUDIO_SERVER_VERSION@'
    $releaseUrl = '@TELO_STUDIO_SERVER_RELEASE_URL@'
    $name = 'telo-studio-server'

    function Stop-Install([string]$Message) {
        [Console]::Error.WriteLine("studio.ps1: $Message")
        $global:LASTEXITCODE = 1
    }

    if ($version.StartsWith('@') -or $releaseUrl.StartsWith('@')) {
        Stop-Install 'this copy is a template; run the one at https://telo.sh/studio.ps1'
        return
    }

    # The machine's value: a process's own names what it was built for, and RuntimeInformation can answer null.
    $arch = ([string][Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'Machine')).ToLowerInvariant()
    if ($arch -ne 'amd64' -and $arch -ne 'arm64') {
        Stop-Install "no $name for windows-$arch. Builds exist for linux, darwin and windows on amd64 and arm64."
        return
    }

    # --state-dir is read here and still passed on, so the server and the install agree on the root.
    $given = $false
    $stateDir = ''
    $wanted = $false
    foreach ($argument in $ServerArguments) {
        if ($wanted) { $stateDir = $argument; $wanted = $false; continue }
        if ($argument -eq '--state-dir') { $given = $true; $wanted = $true }
        elseif ($argument.StartsWith('--state-dir=')) { $given = $true; $stateDir = $argument.Substring(12) }
    }
    if ($given -and ($wanted -or -not $stateDir)) {
        Stop-Install '--state-dir needs a directory; nothing was installed.'
        return
    }
    if ($given) {
        $root = $stateDir
    } elseif ($env:LOCALAPPDATA) {
        $root = Join-Path $env:LOCALAPPDATA $name
    } else {
        Stop-Install 'LOCALAPPDATA is not set; pass --state-dir <directory> to install in.'
        return
    }
    $bin = Join-Path $root 'bin'
    $program = Join-Path $bin "$name.exe"
    $asset = "$name-$version-windows-$arch.exe"
    $url = $releaseUrl

    $current = ''
    if (Test-Path -LiteralPath $program) {
        try { $current = (& $program version 2>$null | Out-String).Trim() } catch { $current = '' }
    }
    # Whether the installed version is no older than this release's, by their numeric parts.
    $core = { param($text) [version]($text -replace '[-+].*$', '') }
    $isCurrent = $false
    if ($current) {
        $isCurrent = ($current -eq $version) -or ((& $core $current) -gt (& $core $version))
    }

    if (-not $isCurrent) {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        New-Item -ItemType Directory -Force -Path $bin | Out-Null
        $work = Join-Path $bin ('.download.' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $work | Out-Null
        try {
            Write-Host -NoNewline "Downloading $name $version (windows-$arch)... "
            try {
                Invoke-WebRequest -UseBasicParsing -Uri "$url/checksums.txt" -OutFile (Join-Path $work 'checksums.txt')
                Invoke-WebRequest -UseBasicParsing -Uri "$url/$asset" -OutFile (Join-Path $work $asset)
            } catch {
                Write-Host ''
                Stop-Install "$url could not be downloaded ($($_.Exception.Message)); nothing was installed."
                return
            }
            $expected = $null
            foreach ($line in Get-Content -LiteralPath (Join-Path $work 'checksums.txt')) {
                $fields = $line -split '\s+', 2
                if ($fields.Count -eq 2 -and $fields[1].Trim() -eq $asset) { $expected = $fields[0].ToLowerInvariant() }
            }
            if (-not $expected) {
                Write-Host ''
                Stop-Install "checksums.txt lists no $asset; nothing was installed."
                return
            }
            $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $work $asset)).Hash.ToLowerInvariant()
            if ($actual -ne $expected) {
                Write-Host ''
                Stop-Install "$asset does not match checksums.txt; nothing was installed."
                return
            }
            try {
                Move-Item -Force -LiteralPath (Join-Path $work $asset) -Destination $program
            } catch {
                Write-Host ''
                Stop-Install "$program could not be replaced ($($_.Exception.Message)); if a telo-studio-server is running from this root, quit it and run this again. Nothing was installed."
                return
            }
            Write-Host 'verified against checksums.txt'
            Write-Host "Installed in $root"
        } finally {
            Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue
        }
    }

    & $program @ServerArguments
}

Install-TeloStudioServer -ServerArguments $args
