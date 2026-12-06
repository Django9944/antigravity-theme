function Test-EngineDirIsOurs {
    if (-not (Test-Path -LiteralPath $Script:EngineDir -PathType Container)) { return $false }
    $item = Get-Item -LiteralPath $Script:EngineDir -Force
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return $false }
    if (Test-Path -LiteralPath (Join-Path $Script:EngineDir $Script:EngineMarker) -PathType Leaf) { return $true }
    return (@(Get-ChildItem -LiteralPath $Script:EngineDir -Force).Count -eq 0)
}

function Test-EngineExemptRelativePath([string]$RelPosix, [string[]]$ExemptRules) {
    $base = [System.IO.Path]::GetFileName($RelPosix)
    foreach ($rule in $ExemptRules) {
        if (-not $rule) { continue }
        if ($rule.EndsWith('/')) {
            $prefix = $rule.TrimEnd('/')
            if ($RelPosix -eq $prefix -or $RelPosix.StartsWith("$prefix/", [System.StringComparison]::OrdinalIgnoreCase)) {
                return $true
            }
        } elseif ($rule.Contains('*')) {
            if ($base -like $rule) { return $true }
        } else {
            if ($RelPosix -eq $rule -or $base -eq $rule) { return $true }
        }
    }
    return $false
}

function Move-OrphanedEngineEntries {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$DestDir,
        [Parameter(Mandatory = $true)][string]$Stamp,
        [Parameter(Mandatory = $true)][string[]]$SyncFiles,
        [Parameter(Mandatory = $true)][string[]]$ExemptRules
    )
    if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) { return }
    $srcFull = [System.IO.Path]::GetFullPath($SourceDir).TrimEnd('\')
    $priorOrphan = Join-Path $srcFull '.orphaned'
    $destOrphan = Join-Path $DestDir '.orphaned'
    if ((-not [string]::Equals($srcFull, [System.IO.Path]::GetFullPath($DestDir).TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase)) -and (Test-Path -LiteralPath $priorOrphan -PathType Container)) {
        if (-not (Test-Path -LiteralPath $destOrphan)) { [void][System.IO.Directory]::CreateDirectory($destOrphan) }
        foreach ($item in @(Get-ChildItem -LiteralPath $priorOrphan -Force -ErrorAction SilentlyContinue)) {
            Move-Item -LiteralPath $item.FullName -Destination (Join-Path $destOrphan $item.Name) -Force -ErrorAction SilentlyContinue
        }
    }
    $syncLookup = @{}
    foreach ($s in $SyncFiles) { $syncLookup[$s.Replace('\', '/')] = $true }
    foreach ($file in @(Get-ChildItem -LiteralPath $srcFull -Recurse -File -Force -ErrorAction SilentlyContinue)) {
        $rel = $file.FullName.Substring($srcFull.Length + 1).Replace('\', '/')
        if (Test-EngineExemptRelativePath -RelPosix $rel -ExemptRules $ExemptRules) { continue }
        if ($syncLookup.ContainsKey($rel)) { continue }
        $orphanTarget = Join-Path (Join-Path $destOrphan $Stamp) ($rel.Replace('/', '\'))
        $orphanParent = Split-Path -Parent $orphanTarget
        if (-not (Test-Path -LiteralPath $orphanParent)) { [void][System.IO.Directory]::CreateDirectory($orphanParent) }
        Move-Item -LiteralPath $file.FullName -Destination $orphanTarget -Force
    }
}

function Sync-EngineDir {
    $engineFull = [System.IO.Path]::GetFullPath($Script:EngineDir).TrimEnd('\')
    $scriptFull = [System.IO.Path]::GetFullPath($Script:ScriptDir).TrimEnd('\')
    $syncFiles = @(Get-EngineSyncFilesList)
    $exemptRules = @(Get-EngineRuntimeExemptList)
    $stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss', [System.Globalization.CultureInfo]::InvariantCulture)
    if ([string]::Equals($engineFull, $scriptFull, [System.StringComparison]::OrdinalIgnoreCase)) {
        if (Test-EngineDirIsOurs) {
            Move-OrphanedEngineEntries -SourceDir $engineFull -DestDir $engineFull -Stamp $stamp -SyncFiles $syncFiles -ExemptRules $exemptRules
        }
        return
    }
    if ((Test-Path -LiteralPath $engineFull) -and -not (Test-EngineDirIsOurs)) {
        throw (Get-Msg 'err_engine_foreign' $engineFull)
    }
    $parent = Split-Path -Parent $engineFull
    $leaf = Split-Path -Leaf $engineFull
    $suffix = [System.Guid]::NewGuid().ToString('N').Substring(0, 8)
    $tmp = Join-Path $parent ".$leaf.tmp-$suffix"
    $old = Join-Path $parent ".$leaf.old-$suffix"
    if (-not (Test-Path -LiteralPath $parent)) { [void][System.IO.Directory]::CreateDirectory($parent) }
    try {
        foreach ($rel in $syncFiles) {
            $relWin = $rel.Replace('/', '\')
            $dstPath = Join-Path $tmp $relWin
            $dstParent = Split-Path -Parent $dstPath
            if (-not (Test-Path -LiteralPath $dstParent)) { [void][System.IO.Directory]::CreateDirectory($dstParent) }
            $srcPath = Join-Path $Script:ScriptDir $relWin
            if (-not (Test-Path -LiteralPath $srcPath -PathType Leaf) -and $rel.StartsWith('dist/runtime/', [System.StringComparison]::OrdinalIgnoreCase)) {
                $srcPath = Resolve-PayloadFile (Split-Path -Leaf $relWin)
            }
            if (-not $srcPath -or -not (Test-Path -LiteralPath $srcPath -PathType Leaf)) {
                throw (Get-Msg 'err_missing_payload' $rel)
            }
            Copy-Item -LiteralPath $srcPath -Destination $dstPath -Force
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
        [System.IO.File]::WriteAllText((Join-Path $tmp $Script:EngineMarker), "$Script:CurrentVersion`n", $utf8NoBom)
        foreach ($rel in $syncFiles) {
            $checkPath = Join-Path $tmp ($rel.Replace('/', '\'))
            if (-not (Test-Path -LiteralPath $checkPath -PathType Leaf)) { throw (Get-Msg 'err_engine_copy_missing' $rel) }
        }
        $hadOld = Test-Path -LiteralPath $engineFull
        if ($hadOld) { [System.IO.Directory]::Move($engineFull, $old) }
        try {
            [System.IO.Directory]::Move($tmp, $engineFull)
        } catch {
            if ($hadOld) { try { [System.IO.Directory]::Move($old, $engineFull) } catch { [void]$_ } }
            throw
        }
        if ($hadOld) {
            try { Move-OrphanedEngineEntries -SourceDir $old -DestDir $engineFull -Stamp $stamp -SyncFiles $syncFiles -ExemptRules $exemptRules } catch { [void]$_ }
            Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
        }
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    }
    Set-ThemeDirOwnerOnlyAcl $engineFull
    Ok (Get-Msg 'ok_engine_synced' $engineFull)
}

function Remove-EngineDir {
    if (-not (Test-Path -LiteralPath $Script:EngineDir)) { return $false }
    if (-not (Test-EngineDirIsOurs)) {
        Warn (Get-Msg 'warn_engine_delete_foreign' $Script:EngineDir)
        return $false
    }
    try {
        Remove-Item -LiteralPath $Script:EngineDir -Recurse -Force
    } catch {
        Warn (Get-Msg 'warn_engine_delete_failed' $_.Exception.Message $Script:EngineDir)
        return $false
    }
    if (-not $env:AG_ENGINE_DIR) {
        $engineParent = Split-Path -Parent $Script:EngineDir
        if ((Test-Path -LiteralPath $engineParent) -and (@(Get-ChildItem -LiteralPath $engineParent -Force).Count -eq 0)) {
            Remove-Item -LiteralPath $engineParent -Force -ErrorAction SilentlyContinue
        }
    }
    return $true
}

function Update-EngineAndTasks {
    param([string]$AutoHealMode = (Get-EffectiveAutoHealMode))
    if (-not $Script:EngineOpsAllowed) { return }
    try {
        Sync-EngineDir
    } catch {
        Warn (Get-Msg 'warn_engine_sync_keep_existing' $_.Exception.Message)
        return
    }
    if (($AutoHealMode -eq 'auto') -and (-not $Script:IsSandbox)) { Update-AutoHealTasks }
}
