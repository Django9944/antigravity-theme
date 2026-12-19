$Script:IsLockOwner = $false
$Script:LockDirPath = ''
$Script:LockToken   = ''

function Enter-WriteLock {
    param([string]$Entry = 'install.ps1')
    if ($Script:IsLockOwner -and $Script:LockToken) { return }
    $lockDir = Join-Path $Script:UserDataDir 'custom-theme.lock'
    $ownerFile = Join-Path $lockDir 'owner.json'
    $Script:LockDirPath = $lockDir

    $envToken = if ($env:AGT_LOCK_TOKEN) { $env:AGT_LOCK_TOKEN.Trim() } else { '' }
    if ($envToken -and (Test-Path -LiteralPath $ownerFile -PathType Leaf)) {
        try {
            $owner = Get-Content -LiteralPath $ownerFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($owner -and [string]$owner.token -eq $envToken) {
                $Script:IsLockOwner = $false
                $Script:LockToken = $envToken
                return
            }
        } catch { [void]$_ }
    }

    if (-not (Test-Path -LiteralPath $Script:UserDataDir -PathType Container)) {
        New-Item -ItemType Directory -Path $Script:UserDataDir -Force | Out-Null
    }
    $timeoutSec = 30.0
    if ($env:AG_LOCK_TIMEOUT_SEC -match '^\d+(?:\.\d+)?$') {
        $timeoutSec = [double]$env:AG_LOCK_TIMEOUT_SEC
    }
    $timeoutMs = [Math]::Max(50, [int]($timeoutSec * 1000))
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $token = [System.Guid]::NewGuid().ToString('N')
    $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false

    while ($true) {
        $created = $false
        try {
            if (-not (Test-Path -LiteralPath $lockDir)) {
                New-Item -ItemType Directory -Path $lockDir -ErrorAction Stop | Out-Null
                $created = $true
            }
        } catch { [void]$_ }

        if ($created) {
            $ownerMeta = [ordered]@{
                pid       = $PID
                token     = $token
                createdAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
                entry     = $Entry
            }
            $tmpOwner = Join-Path $lockDir ".owner.$PID.tmp"
            [System.IO.File]::WriteAllText($tmpOwner, ($ownerMeta | ConvertTo-Json), $utf8NoBom)
            Move-Item -LiteralPath $tmpOwner -Destination $ownerFile -Force
            $Script:IsLockOwner = $true
            $Script:LockToken = $token
            $env:AGT_LOCK_TOKEN = $token
            return
        }

        $shouldReclaim = $false
        $stalePid = 'unknown'
        if (Test-Path -LiteralPath $ownerFile -PathType Leaf) {
            try {
                $owner = Get-Content -LiteralPath $ownerFile -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($owner -and $null -ne $owner.pid) {
                    $opid = [int]$owner.pid
                    $stalePid = [string]$opid
                    $alive = $null -ne (Get-Process -Id $opid -ErrorAction SilentlyContinue)
                    if (-not $alive) {
                        $shouldReclaim = $true
                    } else {
                        $rawCreated = [string](Get-JsonProp $owner 'createdAt' '')
                        $createdDto = [DateTimeOffset]::MinValue
                        if ($rawCreated -and [DateTimeOffset]::TryParse($rawCreated, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal, [ref]$createdDto)) {
                            if (([DateTimeOffset]::UtcNow - $createdDto.ToUniversalTime()).TotalSeconds -gt 600) {
                                $shouldReclaim = $true
                            }
                        }
                    }
                }
            } catch { [void]$_ }
        } elseif (Test-Path -LiteralPath $lockDir -PathType Container) {
            try {
                $dirInfo = Get-Item -LiteralPath $lockDir -Force
                if (((Get-Date) - $dirInfo.LastWriteTime).TotalSeconds -gt 5) {
                    $shouldReclaim = $true
                }
            } catch { [void]$_ }
        }

        if ($shouldReclaim) {
            $staleTmp = "$lockDir.stale.$PID.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
            try {
                Move-Item -LiteralPath $lockDir -Destination $staleTmp -ErrorAction Stop
                Remove-Item -LiteralPath $staleTmp -Recurse -Force -ErrorAction SilentlyContinue
                $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
                [System.IO.File]::AppendAllText((Join-Path $Script:UserDataDir 'custom-theme-runtime.log'), "$ts event=lock.stale.reclaimed pid=$stalePid entry=$Entry`n", $utf8NoBom)
                continue
            } catch { [void]$_ }
        }

        if ($sw.ElapsedMilliseconds -ge $timeoutMs) {
            Die (Get-Msg 'err_write_lock_timeout' $lockDir)
        }
        Start-Sleep -Milliseconds 100
    }
}

function Exit-WriteLock {
    if (-not $Script:IsLockOwner -or -not $Script:LockToken -or -not $Script:LockDirPath) { return }
    try {
        if (Test-Path -LiteralPath $Script:LockDirPath -PathType Container) {
            $ownerFile = Join-Path $Script:LockDirPath 'owner.json'
            $canRemove = $true
            if (Test-Path -LiteralPath $ownerFile -PathType Leaf) {
                try {
                    $owner = Get-Content -LiteralPath $ownerFile -Raw -Encoding UTF8 | ConvertFrom-Json
                    if ($owner -and [string]$owner.token -ne $Script:LockToken) { $canRemove = $false }
                } catch { [void]$_ }
            }
            if ($canRemove) {
                Remove-Item -LiteralPath $Script:LockDirPath -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    } finally {
        $Script:IsLockOwner = $false
        $Script:LockToken = ''
        Remove-Item Env:\AGT_LOCK_TOKEN -ErrorAction SilentlyContinue
    }
}

#region UpdatePermissionHelpers
function Test-DirectoryWritable {
    param([Parameter(Mandatory = $true)][string]$DirPath)
    $probeDir = $DirPath
    while ($probeDir -and -not (Test-Path -LiteralPath $probeDir -PathType Container)) {
        $parent = Split-Path -Parent $probeDir
        if (-not $parent -or ($parent -eq $probeDir)) {
            $probeDir = $null
            break
        }
        $probeDir = $parent
    }
    if (-not $probeDir) { return $false }
    $probeFile = Join-Path $probeDir ('.agt-write-probe-' + [System.Guid]::NewGuid().ToString('N'))
    try {
        $stream = [System.IO.File]::Open($probeFile, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        $stream.Dispose()
        Remove-Item -LiteralPath $probeFile -Force -ErrorAction SilentlyContinue
        return $true
    } catch {
        if (Test-Path -LiteralPath $probeFile) { Remove-Item -LiteralPath $probeFile -Force -ErrorAction SilentlyContinue }
        return $false
    }
}
#endregion UpdatePermissionHelpers
