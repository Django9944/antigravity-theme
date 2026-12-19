#region UninstallCleanup
function Invoke-UninstallCleanup {
    param(
        [string]$LegacyAppDir,
        [string[]]$UserThemeDirs,
        [string]$AutoHealEngineDir
    )
    if (-not $Script:IsSandbox) {
        if (Remove-ScheduledTaskIfExists $Script:AutoHealTaskName) {
            Ok (Get-Msg 'ok_uninst_task_removed' $Script:AutoHealTaskName)
        }
        if (Remove-ScheduledTaskIfExists $Script:AutoHealPeriodicTask) {
            Ok (Get-Msg 'ok_uninst_periodic_removed' $Script:AutoHealPeriodicTask)
        }
        if (Remove-ScheduledTaskIfExists $Script:LegacyAutoHealTask) {
            Ok (Get-Msg 'ok_legacy_task_removed' $Script:LegacyAutoHealTask)
        }
    }
    if ($Script:EngineOpsAllowed -and (Remove-EngineDir)) {
        Ok (Get-Msg 'ok_deleted_engine' $AutoHealEngineDir)
    }
    if ($LegacyAppDir -and (Test-Path -LiteralPath $LegacyAppDir)) {
        try {
            Remove-Item -LiteralPath $LegacyAppDir -Recurse -Force
            Ok (Get-Msg 'ok_deleted_legacy_theme' $LegacyAppDir)
        } catch {
            Warn (Get-Msg 'warn_delete_dir_failed' $LegacyAppDir $_.Exception.Message)
        }
    }
    foreach ($d in @($UserThemeDirs)) {
        if ($d -and (Test-Path -LiteralPath $d)) {
            try {
                foreach ($fname in @('current.css', 'current.js', 'integrity.json')) {
                    $fp = Join-Path $d $fname
                    if (Test-Path -LiteralPath $fp -PathType Leaf) {
                        Remove-Item -LiteralPath $fp -Force
                    }
                }
                foreach ($tmpSub in @(Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '.staging.*' -or $_.Name -like '.rollback.*' })) {
                    Remove-Item -LiteralPath $tmpSub.FullName -Recurse -Force -ErrorAction SilentlyContinue
                }
                if (@(Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue).Count -eq 0) {
                    Remove-Item -LiteralPath $d -Force
                }
                Ok (Get-Msg 'ok_deleted_path' $d)
            } catch {
                Warn (Get-Msg 'warn_delete_dir_failed' $d $_.Exception.Message)
            }
        }
    }
}
#endregion UninstallCleanup

function Invoke-UninstallAction {
    $curInspect = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'inspect' -TargetAsar $Script:AsarPath -OutputAsar '--json'
    $inspectObj = $null
    if ($curInspect.ExitCode -eq 0) {
        try { $inspectObj = $curInspect.Stdout | ConvertFrom-Json } catch { $inspectObj = $null }
    }
    $hookFlags = @('hasCurrentHook', 'hasOutdatedHook', 'hasLegacyHook')
    $inspectOk = ($null -ne $inspectObj)
    if ($inspectOk) {
        foreach ($flag in $hookFlags) {
            $flagVal = Get-JsonProp $inspectObj $flag $null
            if (-not ($flagVal -is [bool])) { $inspectOk = $false }
        }
    }
    if (-not $inspectOk) { Die (Get-Msg 'err_uninst_unparseable' $curInspect.Stderr) }
    $hasHook = $false
    foreach ($flag in $hookFlags) {
        if ([bool](Get-JsonProp $inspectObj $flag $false)) { $hasHook = $true }
    }

    if ((-not (Test-Path -LiteralPath $Script:BackupPath)) -and (Test-Path -LiteralPath $Script:LegacyBackupPath)) {
        if (-not (Test-Path -LiteralPath $Script:BackupDir)) { New-Item -ItemType Directory -Path $Script:BackupDir -Force | Out-Null }
        Move-Item -LiteralPath $Script:LegacyBackupPath -Destination $Script:BackupPath -Force -ErrorAction SilentlyContinue
    }

    if ($hasHook) {
        $tmpRestore = "$Script:AsarPath.restore.tmp"
        if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
        $stripped = $false
        $stripRes = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'strip' -TargetAsar $Script:AsarPath -OutputAsar $tmpRestore
        if ($stripRes.ExitCode -eq 5) {
            if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
            Write-Host "[X] $(Get-Msg 'err_protocol_mismatch')" -ForegroundColor Red
            exit 5
        }
        if ($stripRes.ExitCode -eq 0) {
            $vStrip = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'verify-clean' -TargetAsar $tmpRestore
            if ($vStrip.ExitCode -eq 0) { $stripped = $true } else { Warn (Get-Msg 'warn_uninst_strip_verify' $vStrip.Stderr) }
        } else {
            Warn (Get-Msg 'warn_uninst_strip_failed' $stripRes.Stderr)
        }
        if ($stripped) {
            try { Move-CleanAsarIntoPlace $tmpRestore } catch {
                if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
                Die (Get-Msg 'err_replace_asar' $_.Exception.Message)
            }
            Clear-StockBackup
            Ok (Get-Msg 'ok_uninst_stripped')
        } else {
            if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
            Warn (Get-Msg 'warn_uninst_checking_bak')
            if (-not (Test-StockBackupMatchesHost)) { Die (Get-Msg 'err_uninst_no_safe_bak') }
            try {
                Copy-Item -LiteralPath $Script:BackupPath -Destination $tmpRestore -Force
                $vCopy = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'verify-clean' -TargetAsar $tmpRestore
                if ($vCopy.ExitCode -ne 0) { throw (Get-Msg 'err_bak_copy_verify' $vCopy.Stderr) }
                if ((Get-Sha256Hex $tmpRestore) -ne (Get-Sha256Hex $Script:BackupPath)) { throw (Get-Msg 'err_bak_copy_hash') }
                Move-CleanAsarIntoPlace $tmpRestore
            } catch {
                if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
                Die (Get-Msg 'err_uninst_restore_failed' $_.Exception.Message)
            }
            Clear-StockBackup
            Ok (Get-Msg 'ok_uninst_restored_bak')
        }
    } elseif ((Test-Path -LiteralPath $Script:BackupPath) -or (Test-Path -LiteralPath $Script:BackupMetaPath)) {
        Clear-StockBackup
        Warn (Get-Msg 'warn_uninst_no_hook_stale')
        Write-Host (Get-Msg 'warn_uninst_no_hook_detail') -ForegroundColor Yellow
    } else {
        Ok (Get-Msg 'ok_uninst_already_clean')
    }
    if (Test-Path -LiteralPath $Script:LegacyBackupPath) {
        Remove-Item -LiteralPath $Script:LegacyBackupPath -Force -ErrorAction SilentlyContinue
    }
    Enter-WriteLock -Entry 'uninstall'
    try {
        foreach ($cleanupName in @('custom-theme-health.json', 'autoheal-notify.state', 'custom-theme-autoheal.state')) {
            $cleanupFile = Join-Path $Script:UserDataDir $cleanupName
            if (Test-Path -LiteralPath $cleanupFile -PathType Leaf) { Remove-Item -LiteralPath $cleanupFile -Force -ErrorAction SilentlyContinue }
        }
        Invoke-UninstallCleanup -LegacyAppDir $Script:LegacyAppThemeDir -UserThemeDirs $Script:ThemeDirs -AutoHealEngineDir $Script:EngineDir
        Write-Host (Get-Msg 'ok_uninst_done')
        exit 0
    } finally {
        Exit-WriteLock
    }
}

function Initialize-WinStockBackup {
    $inspectRes = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'inspect' -TargetAsar $Script:AsarPath
    if ($inspectRes.ExitCode -ne 0) { Die (Get-Msg 'err_inst_unparseable' $inspectRes.Stderr) }
    $asarState = $inspectRes.Stdout
    if (-not (Test-Path -LiteralPath $Script:BackupDir)) { New-Item -ItemType Directory -Path $Script:BackupDir -Force | Out-Null }
    if ((-not (Test-Path -LiteralPath $Script:BackupPath)) -and (Test-Path -LiteralPath $Script:LegacyBackupPath)) {
        Move-Item -LiteralPath $Script:LegacyBackupPath -Destination $Script:BackupPath -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $Script:LegacyBackupPath) { Remove-Item -LiteralPath $Script:LegacyBackupPath -Force -ErrorAction SilentlyContinue }

    if ($asarState -eq 'CLEAN') {
        if (Test-Path -LiteralPath $Script:BackupPath) {
            if ((Get-Sha256Hex $Script:AsarPath) -ne (Get-Sha256Hex $Script:BackupPath)) {
                Copy-StockBackupAtomically -SourcePath $Script:AsarPath
                Ok (Get-Msg 'ok_bak_refreshed' $Script:BackupPath)
            } else {
                if (-not (Test-Path -LiteralPath $Script:BackupMetaPath -PathType Leaf)) { Write-StockBackupMetadata }
                Ok (Get-Msg 'ok_bak_verified' $Script:BackupPath)
            }
        } else {
            Copy-StockBackupAtomically -SourcePath $Script:AsarPath
            Ok (Get-Msg 'ok_bak_created' $Script:BackupPath)
        }
        return
    }
    $needHeal = (-not (Test-Path -LiteralPath $Script:BackupPath))
    if (-not $needHeal) {
        $bakCheck = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'inspect' -TargetAsar $Script:BackupPath
        if ($bakCheck.ExitCode -ne 0 -or $bakCheck.Stdout -ne 'CLEAN') { $needHeal = $true }
    }
    if ($needHeal) {
        Info (Get-Msg 'info_bak_healing')
        $tmpStock = "$Script:BackupPath.tmp.$PID"
        if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
        $healRes = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'strip' -TargetAsar $Script:AsarPath -OutputAsar $tmpStock
        if ($healRes.ExitCode -eq 5) {
            if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
            Write-Host "[X] $(Get-Msg 'err_protocol_mismatch')" -ForegroundColor Red
            exit 5
        }
        if ($healRes.ExitCode -eq 0) {
            $vClean = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'verify-clean' -TargetAsar $tmpStock
            if ($vClean.ExitCode -ne 0) {
                if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
                Die (Get-Msg 'err_bak_heal_verify' $vClean.Stderr)
            }
            try { Move-FileAtomically -SourceTmp $tmpStock -TargetPath $Script:BackupPath } catch {
                if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
                Die (Get-Msg 'err_bak_heal_replace' $_.Exception.Message)
            }
            Write-StockBackupMetadata
            Ok (Get-Msg 'ok_bak_healed' $Script:BackupPath)
        } else {
            if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
            Warn (Get-Msg 'warn_bak_heal_skipped' $healRes.Stderr)
        }
    } else {
        if (-not (Test-Path -LiteralPath $Script:BackupMetaPath -PathType Leaf)) { Write-StockBackupMetadata }
        Ok (Get-Msg 'ok_bak_ok' $Script:BackupPath)
    }
}

function Invoke-InstallAction {
    Enter-WriteLock -Entry 'install'
    try {
        if ($Script:PayloadPolicyArg) {
            foreach ($d in $Script:ThemeDirs) { Write-PrefsPayloadPolicy $d $Script:PayloadPolicyArg }
        }
        $effectivePayloadPolicy = if ($Script:PayloadPolicyArg) { $Script:PayloadPolicyArg } else { Read-PrefsPayloadPolicy $Script:ThemeDirs[0] }
        $effectiveAutoHealMode = Get-EffectiveAutoHealMode
        if (-not $Script:AutoHealMode) {
            foreach ($d in $Script:ThemeDirs) { Write-PrefsAutoHeal -ThemeDir $d -Mode $effectiveAutoHealMode -AppPathAction 'keep' }
        }
        Initialize-WinStockBackup
        Publish-DeployedPayloads -EffectivePayloadPolicy $effectivePayloadPolicy
        if (Test-Path -LiteralPath $Script:LegacyAppThemeDir) {
            Remove-Item -LiteralPath $Script:LegacyAppThemeDir -Recurse -Force
            Ok (Get-Msg 'ok_legacy_app_theme_cleaned' $Script:LegacyAppThemeDir)
        }
        Ok (Get-Msg 'ok_payloads_deployed' ($Script:ThemeDirs -join ', '))

        $tmpPath = "$Script:AsarPath.tmp.$PID"
        if (Test-Path -LiteralPath $tmpPath) { Remove-Item -LiteralPath $tmpPath -Force }
        $asarTouched = $false
        try {
            $injectRes = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'inject' -TargetAsar $Script:AsarPath -OutputAsar $tmpPath
            if ($injectRes.ExitCode -eq 5) { Write-Host "[X] $(Get-Msg 'err_protocol_mismatch')" -ForegroundColor Red; exit 5 }
            if ($injectRes.ExitCode -ne 0) { throw (Get-Msg 'err_inject_build' $injectRes.Stderr) }
            $verifyTmp = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'verify-patched' -TargetAsar $tmpPath
            if ($verifyTmp.ExitCode -ne 0) { throw (Get-Msg 'err_inject_tmp_verify' $verifyTmp.Stderr) }
            Move-FileAtomically -SourceTmp $tmpPath -TargetPath $Script:AsarPath
            $asarTouched = $true
            $deltaBytes = $injectRes.Stdout -replace '^INJECT_OK:', ''
            Ok (Get-Msg 'ok_injected' $deltaBytes $Script:HookVersion)
        } catch {
            if ($asarTouched) {
                if (Test-Path -LiteralPath $Script:BackupPath -PathType Leaf) {
                    try { Restore-AsarFromBackup; Warn (Get-Msg 'warn_rolled_back') } catch { Write-Host (Get-Msg 'err_auto_rollback_failed' $_.Exception.Message $Script:BackupPath $Script:AsarPath) -ForegroundColor Red }
                } else {
                    Write-Host (Get-Msg 'err_no_backup_rollback') -ForegroundColor Red
                }
            } else {
                Info (Get-Msg 'info_no_rollback_needed')
            }
            $rollbackNote = if ($asarTouched) { '' } else { Get-Msg 'note_no_rollback_needed' }
            Die (Get-Msg 'err_write_verify_asar' $rollbackNote $_.Exception.Message)
        } finally {
            if (Test-Path -LiteralPath $tmpPath) { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue }
        }

        $finalVerify = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'verify-patched' -TargetAsar $Script:AsarPath
        if ($finalVerify.ExitCode -ne 0) {
            if (Test-Path -LiteralPath $Script:BackupPath -PathType Leaf) {
                $rollbackOk = $false; $rollbackErr = ''
                try { Restore-AsarFromBackup; $rollbackOk = $true } catch { $rollbackErr = $_.Exception.Message }
                if ($rollbackOk) { Warn (Get-Msg 'warn_rolled_back'); Die (Get-Msg 'err_final_rolled_back' $finalVerify.Stderr) }
                Write-Host (Get-Msg 'err_auto_rollback_failed' $rollbackErr $Script:BackupPath $Script:AsarPath) -ForegroundColor Red
                Die (Get-Msg 'err_final_rollback_failed' $finalVerify.Stderr)
            }
            Die (Get-Msg 'err_final_no_backup' $finalVerify.Stderr)
        }
        Ok (Get-Msg 'ok_final_verify')
        if (-not $Script:AutoHealMode) { Update-EngineAndTasks -AutoHealMode $effectiveAutoHealMode }
        Write-AutoHealLog -Result 'HEALED'
        foreach ($stateFile in @($Script:AutoHealState, (Join-Path $Script:UserDataDir 'custom-theme-autoheal.state'))) {
            if ($stateFile -and (Test-Path -LiteralPath $stateFile -PathType Leaf)) { Remove-Item -LiteralPath $stateFile -Force -ErrorAction SilentlyContinue }
        }
        Write-Host ""
        Write-Host (Get-Msg 'banner_done_title') -ForegroundColor Cyan
        Write-Host (Get-Msg 'banner_done_body')
        Write-Host (Get-Msg 'banner_done_autoheal')
        Write-Host (Get-Msg 'banner_done_uninstall')
        Write-Host (Get-Msg 'banner_done_doctor')
        Write-Host (Get-Msg 'banner_done_footer')
    } finally {
        Exit-WriteLock
    }
}
