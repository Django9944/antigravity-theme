function Write-StockBackupMetadata {
    $tmpMeta = "$Script:BackupMetaPath.tmp"
    try {
        $backupItem = Get-Item -LiteralPath $Script:BackupPath -ErrorAction Stop
        $createdAt = [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
        $lines = @(
            '{',
            ('  "hostVersion": "' + (Get-HostVersion) + '",'),
            ('  "asarSha256": "' + (Get-Sha256Hex $Script:BackupPath) + '",'),
            ('  "sizeBytes": ' + [string]$backupItem.Length + ','),
            ('  "createdAt": "' + $createdAt + '",'),
            ('  "themeVersion": "' + (ConvertTo-SafeVersionToken $Script:CurrentVersion) + '",'),
            ('  "hookVersion": "' + (ConvertTo-SafeVersionToken $Script:HookVersion) + '"'),
            '}'
        )
        $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
        [System.IO.File]::WriteAllText($tmpMeta, (($lines -join "`n") + "`n"), $utf8NoBom)
        Move-Item -LiteralPath $tmpMeta -Destination $Script:BackupMetaPath -Force
    } catch {
        if (Test-Path -LiteralPath $tmpMeta) { Remove-Item -LiteralPath $tmpMeta -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $Script:BackupMetaPath) { Remove-Item -LiteralPath $Script:BackupMetaPath -Force -ErrorAction SilentlyContinue }
        Warn (Get-Msg 'warn_meta_write_failed' $_.Exception.Message)
    }
}

function Clear-StockBackup {
    foreach ($p in @($Script:BackupPath, $Script:BackupMetaPath)) {
        if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }
    }
}

function Test-StockBackupMatchesHost {
    if (-not (Test-Path -LiteralPath $Script:BackupPath -PathType Leaf)) {
        Warn (Get-Msg 'warn_bak_missing' $Script:BackupPath)
        return $false
    }
    if (-not (Test-Path -LiteralPath $Script:BackupMetaPath -PathType Leaf)) {
        Warn (Get-Msg 'warn_bak_meta_missing' $Script:BackupMetaPath)
        return $false
    }
    $metaVersion = ''
    $metaSha = ''
    try {
        $meta = Get-Content -LiteralPath $Script:BackupMetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($meta) {
            $metaVersion = [string](Get-JsonProp $meta 'hostVersion' '')
            $metaSha = [string](Get-JsonProp $meta 'asarSha256' '')
        }
    } catch {
        $metaVersion = ''
        $metaSha = ''
    }
    $curHostVersion = Get-HostVersion
    if (($metaVersion -cnotmatch '^[0-9A-Za-z.+-]+\z') -or ($metaVersion -ceq 'unknown') -or ($metaVersion -cne $curHostVersion)) {
        Warn (Get-Msg 'warn_bak_ver_mismatch' $metaVersion $curHostVersion)
        return $false
    }
    $backupSha = ''
    try { $backupSha = Get-Sha256Hex $Script:BackupPath } catch { $backupSha = '' }
    if (($metaSha -cnotmatch '^[0-9a-f]{64}\z') -or ($backupSha -cne $metaSha)) {
        Warn (Get-Msg 'warn_bak_sha_mismatch')
        return $false
    }
    $vBackup = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'verify-clean' -TargetAsar $Script:BackupPath
    if ($vBackup.ExitCode -ne 0) {
        Warn (Get-Msg 'warn_bak_verify_clean' $vBackup.Stderr)
        return $false
    }
    return $true
}

function Move-FileAtomically([string]$SourceTmp, [string]$TargetPath) {
    if (Test-Path -LiteralPath $TargetPath -PathType Leaf) {
        try {
            [System.IO.File]::Replace($SourceTmp, $TargetPath, $null, $true)
            return
        } catch {
            Move-Item -LiteralPath $SourceTmp -Destination $TargetPath -Force -ErrorAction Stop
            return
        }
    }
    Move-Item -LiteralPath $SourceTmp -Destination $TargetPath -Force -ErrorAction Stop
}

function Copy-StockBackupAtomically([string]$SourcePath) {
    $tmpBak = "$Script:BackupPath.tmp.$PID"
    try {
        if (Test-Path -LiteralPath $tmpBak) { Remove-Item -LiteralPath $tmpBak -Force -ErrorAction SilentlyContinue }
        $srcHash = Get-Sha256Hex $SourcePath
        Copy-Item -LiteralPath $SourcePath -Destination $tmpBak -Force -ErrorAction Stop
        if ((Get-Sha256Hex $tmpBak) -cne $srcHash) {
            throw (Get-Msg 'err_tmp_bak_sha_mismatch')
        }
        Move-FileAtomically -SourceTmp $tmpBak -TargetPath $Script:BackupPath
    } catch {
        if (Test-Path -LiteralPath $tmpBak) { Remove-Item -LiteralPath $tmpBak -Force -ErrorAction SilentlyContinue }
        Die (Get-Msg 'err_write_bak_failed' $_.Exception.Message)
    }
    Write-StockBackupMetadata
}

function Restore-AsarFromBackup {
    $tmpRollback = "$Script:AsarPath.rollback.tmp.$PID"
    try {
        if (Test-Path -LiteralPath $tmpRollback) { Remove-Item -LiteralPath $tmpRollback -Force -ErrorAction SilentlyContinue }
        $bakHash = Get-Sha256Hex $Script:BackupPath
        Copy-Item -LiteralPath $Script:BackupPath -Destination $tmpRollback -Force -ErrorAction Stop
        if ((Get-Sha256Hex $tmpRollback) -cne $bakHash) {
            throw (Get-Msg 'err_rollback_tmp_sha_mismatch')
        }
        Move-FileAtomically -SourceTmp $tmpRollback -TargetPath $Script:AsarPath
    } finally {
        if (Test-Path -LiteralPath $tmpRollback) { Remove-Item -LiteralPath $tmpRollback -Force -ErrorAction SilentlyContinue }
    }
}

function Move-CleanAsarIntoPlace([string]$CleanTmp) {
    $expectedHash = Get-Sha256Hex $CleanTmp
    Move-FileAtomically -SourceTmp $CleanTmp -TargetPath $Script:AsarPath
    if ((Get-Sha256Hex $Script:AsarPath) -ne $expectedHash) {
        throw (Get-Msg 'err_replace_asar_hash')
    }
}
