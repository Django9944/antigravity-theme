function Get-Sha256Hex([string]$Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $fs = [System.IO.File]::OpenRead($Path)
    try {
        return ([System.BitConverter]::ToString($sha.ComputeHash($fs))).Replace('-', '').ToLowerInvariant()
    } finally {
        $fs.Dispose()
        $sha.Dispose()
    }
}

function Set-ThemeDirOwnerOnlyAcl([string]$DirPath) {
    if (-not $DirPath -or -not (Test-Path -LiteralPath $DirPath -PathType Container)) { return }
    if ($env:USERNAME) {
        try {
            $null = Invoke-ProcessCaptured -FilePath 'icacls.exe' -Arguments @($DirPath, '/inheritance:r', '/grant:r', "$($env:USERNAME):(OI)(CI)F") -UseOemEncoding
        } catch { [void]$_ }
    }
}

function Read-PrefsOrderedMap([string]$PrefsPath) {
    $data = [ordered]@{}
    if (Test-Path -LiteralPath $PrefsPath -PathType Leaf) {
        try {
            $existing = Get-Content -LiteralPath $PrefsPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($existing) {
                foreach ($prop in $existing.PSObject.Properties) {
                    $data[$prop.Name] = $prop.Value
                }
            }
        } catch { [void]$_ }
    }
    if (-not $data.Contains('schema') -or -not ($data['schema'] -is [int] -or $data['schema'] -is [long])) {
        $data['schema'] = 1
    }
    return $data
}

function Write-PrefsOrderedMap([string]$ThemeDir, [System.Collections.IDictionary]$Data) {
    if (-not (Test-Path -LiteralPath $ThemeDir -PathType Container)) {
        New-Item -ItemType Directory -Path $ThemeDir -Force | Out-Null
    }
    Set-ThemeDirOwnerOnlyAcl $ThemeDir
    $prefsPath = Join-Path $ThemeDir 'prefs.json'
    $tmpPrefs = Join-Path $ThemeDir ".prefs.$PID.tmp"
    $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
    [System.IO.File]::WriteAllText($tmpPrefs, (($Data | ConvertTo-Json -Depth 10) + "`n"), $utf8NoBom)
    Move-FileAtomically -SourceTmp $tmpPrefs -TargetPath $prefsPath
}

function Read-PrefsPayloadPolicy([string]$ThemeDir) {
    $prefsPath = Join-Path $ThemeDir 'prefs.json'
    if (-not (Test-Path -LiteralPath $prefsPath -PathType Leaf)) { return 'record' }
    try {
        $obj = Get-Content -LiteralPath $prefsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $pl = Get-JsonProp $obj 'payload' $null
        $pol = Get-JsonProp $pl 'policy' 'record'
        if ([string]$pol -eq 'block') { return 'block' }
    } catch { [void]$_ }
    return 'record'
}

function Write-PrefsPayloadPolicy([string]$ThemeDir, [string]$Policy) {
    $data = Read-PrefsOrderedMap (Join-Path $ThemeDir 'prefs.json')
    $plData = [ordered]@{}
    if ($data.Contains('payload') -and $null -ne $data['payload']) {
        foreach ($prop in $data['payload'].PSObject.Properties) {
            $plData[$prop.Name] = $prop.Value
        }
    }
    $plData['policy'] = $Policy
    $data['payload'] = $plData
    Write-PrefsOrderedMap -ThemeDir $ThemeDir -Data $data
}

function Read-PrefsAutoHeal([string]$ThemeDir) {
    $result = [pscustomobject]@{ Mode = ''; DisabledByUser = $null; AppPath = '' }
    $prefsPath = Join-Path $ThemeDir 'prefs.json'
    if (-not (Test-Path -LiteralPath $prefsPath -PathType Leaf)) { return $result }
    try {
        $obj = Get-Content -LiteralPath $prefsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $ah = Get-JsonProp $obj 'autoheal' $null
        if ($null -eq $ah) { return $result }
        $mode = [string](Get-JsonProp $ah 'mode' '')
        if ($mode -in @('auto', 'notify')) { $result.Mode = $mode }
        $dis = Get-JsonProp $ah 'disabledByUser' $null
        if ($dis -is [bool]) { $result.DisabledByUser = [bool]$dis }
        $appPath = [string](Get-JsonProp $ah 'appPath' '')
        if ($appPath) { $result.AppPath = $appPath }
    } catch { [void]$_ }
    return $result
}

function Read-PrefsAppearance([string]$ThemeDir) {
    $result = [pscustomobject]@{ Explicit = $false; FollowSystem = $false; GlassIntensity = 'default' }
    $prefsPath = Join-Path $ThemeDir 'prefs.json'
    if (-not (Test-Path -LiteralPath $prefsPath -PathType Leaf)) { return $result }
    try {
        $obj = Get-Content -LiteralPath $prefsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $ap = Get-JsonProp $obj 'appearance' $null
        if ($null -eq $ap) { return $result }
        $result.Explicit = $true
        $fs = Get-JsonProp $ap 'followSystemColorScheme' $false
        if ($fs -is [bool]) { $result.FollowSystem = [bool]$fs }
        $glass = [string](Get-JsonProp $ap 'glassIntensity' 'default')
        if ($glass -in @('default', 'subtle', 'solid')) { $result.GlassIntensity = $glass }
    } catch { [void]$_ }
    return $result
}

function Write-PrefsAutoHeal {
    param(
        [Parameter(Mandatory = $true)][string]$ThemeDir,
        [string]$Mode = '',
        [Nullable[bool]]$DisabledByUser = $null,
        [ValidateSet('keep', 'set', 'clear')][string]$AppPathAction = 'keep',
        [string]$AppPathValue = ''
    )
    $data = Read-PrefsOrderedMap (Join-Path $ThemeDir 'prefs.json')
    $ahData = [ordered]@{}
    if ($data.Contains('autoheal') -and $null -ne $data['autoheal']) {
        foreach ($prop in $data['autoheal'].PSObject.Properties) {
            $ahData[$prop.Name] = $prop.Value
        }
    }
    if ($Mode) { $ahData['mode'] = $Mode }
    if ($null -ne $DisabledByUser) { $ahData['disabledByUser'] = [bool]$DisabledByUser }
    if ($AppPathAction -eq 'set' -and $AppPathValue) {
        $ahData['appPath'] = $AppPathValue
    } elseif ($AppPathAction -eq 'clear') {
        $ahData['appPath'] = $null
    }
    $data['autoheal'] = $ahData
    Write-PrefsOrderedMap -ThemeDir $ThemeDir -Data $data
}

function Restore-WinDeployedPayloads {
    param($Entries)
    foreach ($entry in $Entries) {
        $dir = $entry.Dir
        $rbDir = $entry.RollbackDir
        foreach ($name in (@($Script:Payloads) + @('integrity.json'))) {
            $dst = Join-Path $dir $name
            $bak = Join-Path $rbDir $name
            if (Test-Path -LiteralPath $bak -PathType Leaf) {
                Move-Item -LiteralPath $bak -Destination $dst -Force -ErrorAction SilentlyContinue
            } elseif (Test-Path -LiteralPath $dst -PathType Leaf) {
                Remove-Item -LiteralPath $dst -Force -ErrorAction SilentlyContinue
            }
        }
        if (Test-Path -LiteralPath $entry.StagingDir) { Remove-Item -LiteralPath $entry.StagingDir -Recurse -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $rbDir) { Remove-Item -LiteralPath $rbDir -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

function Publish-DeployedPayloads {
    param([string]$EffectivePayloadPolicy)
    $utf8NoBomPayload = New-Object System.Text.UTF8Encoding -ArgumentList $false
    $pureThemeVer = $Script:CurrentVersion.TrimStart('v', 'V')
    $rollbackEntries = @()

    try {
        foreach ($d in $Script:ThemeDirs) {
            if (-not (Test-Path -LiteralPath $d -PathType Container)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
            Set-ThemeDirOwnerOnlyAcl $d
            $stagingDir = Join-Path $d ".staging.$PID"
            $rbDir = Join-Path $d ".rollback.$PID"
            if (Test-Path -LiteralPath $stagingDir) { Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction SilentlyContinue }
            if (Test-Path -LiteralPath $rbDir) { Remove-Item -LiteralPath $rbDir -Recurse -Force -ErrorAction SilentlyContinue }
            New-Item -ItemType Directory -Path $stagingDir -Force | Out-Null
            New-Item -ItemType Directory -Path $rbDir -Force | Out-Null
            $rollbackEntries += [pscustomobject]@{ Dir = $d; StagingDir = $stagingDir; RollbackDir = $rbDir }

            $stagedHashes = @{}
            foreach ($f in $Script:Payloads) {
                $srcFile = Resolve-PayloadFile $f
                if (-not $srcFile) { throw (Get-Msg 'err_payload_copy_missing' $f) }
                if ($Script:IsSandbox -and ($env:AG_SIMULATE_PAYLOAD_FAIL -eq $f)) { throw "Simulated staging failure for $f" }
                $dstStage = Join-Path $stagingDir $f
                Copy-Item -LiteralPath $srcFile -Destination $dstStage -Force
                $stagedHashes[$f] = 'sha256:' + (Get-Sha256Hex $dstStage)
            }

            $integObj = [ordered]@{
                schema       = 1
                themeVersion = (ConvertTo-SafeVersionToken $pureThemeVer)
                writtenAt    = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
                files        = [ordered]@{
                    'current.js'  = [string]$stagedHashes['current.js']
                    'current.css' = [string]$stagedHashes['current.css']
                }
            }
            $integStage = Join-Path $stagingDir 'integrity.json'
            [System.IO.File]::WriteAllText($integStage, (($integObj | ConvertTo-Json -Depth 5) + "`n"), $utf8NoBomPayload)
            foreach ($item in (@($Script:Payloads) + @('integrity.json'))) {
                $curPath = Join-Path $d $item
                if (Test-Path -LiteralPath $curPath -PathType Leaf) {
                    Move-Item -LiteralPath $curPath -Destination (Join-Path $rbDir $item) -Force
                }
            }
            foreach ($item in (@($Script:Payloads) + @('integrity.json'))) {
                if ($Script:IsSandbox -and ($env:AG_SIMULATE_COMMIT_FAIL -eq $item)) { throw "Simulated commit failure for $item" }
                Move-Item -LiteralPath (Join-Path $stagingDir $item) -Destination (Join-Path $d $item) -Force
            }
            if (Test-Path -LiteralPath $stagingDir) { Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction SilentlyContinue }
            $integFinal = Join-Path $d 'integrity.json'
            $latestPayloadTime = [DateTime]::MinValue
            foreach ($f in $Script:Payloads) {
                $pItem = Get-Item -LiteralPath (Join-Path $d $f)
                if ($pItem.LastWriteTimeUtc -gt $latestPayloadTime) { $latestPayloadTime = $pItem.LastWriteTimeUtc }
            }
            $integItem = Get-Item -LiteralPath $integFinal
            if ($integItem.LastWriteTimeUtc -lt $latestPayloadTime) {
                [System.IO.File]::SetLastWriteTimeUtc($integFinal, $latestPayloadTime)
            }
        }
    } catch {
        Restore-WinDeployedPayloads $rollbackEntries
        Die (Get-Msg 'err_payload_stage_fail' $_.Exception.Message)
    }

    if ($EffectivePayloadPolicy -eq 'block') {
        $blockFailed = $false
        foreach ($d in $Script:ThemeDirs) {
            if ($Script:IsSandbox -and ($env:AG_TEST_SIMULATE_TAMPER -eq '1')) {
                [System.IO.File]::AppendAllText((Join-Path $d 'current.js'), "`n/* tampered */`n", $utf8NoBomPayload)
            }
            try {
                $integ = Get-Content -LiteralPath (Join-Path $d 'integrity.json') -Raw -Encoding UTF8 | ConvertFrom-Json
                foreach ($f in $Script:Payloads) {
                    $exp = ([string](Get-JsonProp $integ.files $f '') -replace '^sha256:', '').ToLowerInvariant()
                    $act = (Get-Sha256Hex (Join-Path $d $f)).ToLowerInvariant()
                    if (-not $exp -or $act -ne $exp) { $blockFailed = $true; break }
                }
            } catch {
                $blockFailed = $true
            }
            if ($blockFailed) { break }
        }
        if ($blockFailed) {
            Restore-WinDeployedPayloads $rollbackEntries
            Write-Host "[X] $(Get-Msg 'err_payload_block_verify')" -ForegroundColor Red
            exit 6
        }
    }

    foreach ($entry in $rollbackEntries) {
        if (Test-Path -LiteralPath $entry.RollbackDir) { Remove-Item -LiteralPath $entry.RollbackDir -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
