function Invoke-NotifyPendingCheck {
    param([string]$Trigger)
    if ((Get-EffectiveAutoHealMode) -ne 'notify') { return }
    try {
        $resDir = $Script:ResDir
        if (-not $resDir) {
            $locs = @(Get-ClientResources)
            if (@($locs).Count -gt 0) { $resDir = $locs[0] }
        }
        if (-not $resDir) { return }
        $asarPath = Join-Path $resDir 'app.asar'
        if (-not (Test-Path -LiteralPath $asarPath -PathType Leaf)) { return }
        $rt = if ($Script:Runtime) { $Script:Runtime } else { Select-AsarRuntime -ResourcesDir $resDir }
        if (-not $rt) { return }
        $Script:ResDir = $resDir
        $insp = Invoke-AsarEngine -Runtime $rt -Action 'inspect' -TargetAsar $asarPath
        if ($insp.ExitCode -eq 0 -and ($insp.Stdout -in @('CLEAN', 'PATCHED_LEGACY'))) {
            Write-AutoHealPendingLog -State $insp.Stdout -Trigger $Trigger
        }
    } catch { [void]$_ }
}

function Invoke-DisableAutoHealAction {
    Enter-WriteLock -Entry 'disable-auto-heal'
    try {
        foreach ($d in $Script:ThemeDirs) { Write-PrefsAutoHeal -ThemeDir $d -Mode 'notify' -DisabledByUser $true -AppPathAction 'keep' }
        if ($Script:IsSandbox) {
            Ok (Get-Msg 'ok_sandbox_skip_disable')
            exit 0
        }
        $removed = Remove-ScheduledTaskIfExists $Script:AutoHealTaskName
        $removedPeriodic = Remove-ScheduledTaskIfExists $Script:AutoHealPeriodicTask
        $removedLegacy = Remove-ScheduledTaskIfExists $Script:LegacyAutoHealTask
        if ($removed -or $removedPeriodic -or $removedLegacy) {
            Ok (Get-Msg 'ok_tasks_removed' $Script:AutoHealTaskName $Script:AutoHealPeriodicTask)
        } else {
            Ok (Get-Msg 'ok_tasks_not_enabled')
        }
        exit 0
    } finally {
        Exit-WriteLock
    }
}

function Invoke-DoctorAction {
    $appExe = Join-Path (Split-Path -Parent $Script:ResDir) 'Antigravity.exe'
    $appVer = 'unknown'
    if (Test-Path -LiteralPath $appExe) {
        try { $appVer = (Get-Item -LiteralPath $appExe).VersionInfo.ProductVersion } catch { [void]$_ }
    }
    Info (Get-Msg 'info_doctor_header' $appVer $Script:Runtime.Binary)
    $res = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'doctor' -TargetAsar $Script:AsarPath -ExtraArgs @('--user-data-dir', $Script:UserDataDir)
    if ($res.Stdout) { Write-Host $res.Stdout }
    if ($res.Stderr) { Write-Host $res.Stderr -ForegroundColor Yellow }
    $insp = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'inspect' -TargetAsar $Script:AsarPath
    $asarState = if ($insp.ExitCode -eq 0) { $insp.Stdout } else { '' }
    try { Write-AutoHealDoctorReport -AsarState $asarState } catch { Warn (Get-Msg 'warn_doctor_autoheal_failed' $_.Exception.Message) }
    $ap = Read-PrefsAppearance $Script:ThemeDirs[0]
    if (-not $ap.Explicit) {
        Info (Get-Msg 'info_doctor_appearance_host')
    } else {
        $apFollow = if ($ap.FollowSystem) { 'true' } else { 'false' }
        Info (Get-Msg 'info_doctor_appearance' $apFollow $ap.GlassIntensity)
    }
    exit $res.ExitCode
}

function Invoke-EnableAutoHealAction {
    Enter-WriteLock -Entry 'enable-auto-heal'
    try {
        $appAction = if ($Script:AppPath) { 'set' } else { 'clear' }
        foreach ($d in $Script:ThemeDirs) {
            Write-PrefsAutoHeal -ThemeDir $d -Mode 'auto' -DisabledByUser $false -AppPathAction $appAction -AppPathValue $Script:AppPath
        }
        if ($Script:EngineOpsAllowed) {
            try { Sync-EngineDir } catch { Die (Get-Msg 'err_engine_sync_failed' $_.Exception.Message) }
        }
        if ($Script:IsSandbox) {
            Ok (Get-Msg 'ok_sandbox_skip_enable')
            exit 0
        }
        if (-not (Test-Path -LiteralPath $Script:EngineScript -PathType Leaf)) {
            Die (Get-Msg 'err_engine_script_missing' $Script:EngineScript)
        }
        try { Register-AutoHealTasks } catch { Die $_.Exception.Message }
        if (Remove-ScheduledTaskIfExists $Script:LegacyAutoHealTask) {
            Ok (Get-Msg 'ok_legacy_task_removed' $Script:LegacyAutoHealTask)
        }
        Ok (Get-Msg 'ok_autoheal_enabled' $Script:AutoHealTaskName)
        Write-Host (Get-Msg 'label_engine_script' $Script:EngineScript) -ForegroundColor Gray
        Write-Host (Get-Msg 'label_disable_cmd') -ForegroundColor Gray
        exit 0
    } finally {
        Exit-WriteLock
    }
}

function Invoke-AutoHealAction {
    $Script:NonInteractive = $true
    Enter-WriteLock -Entry 'auto-heal'
    try {
        $retryDelay = 10
        if ($env:AG_AUTOHEAL_RETRY_DELAY -match '^\d+$') { $retryDelay = [int]$env:AG_AUTOHEAL_RETRY_DELAY }
        $ahCheck = $null
        for ($attempt = 1; $attempt -le 3; $attempt++) {
            $ahCheck = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'inspect' -TargetAsar $Script:AsarPath
            if ($ahCheck.ExitCode -eq 0) { break }
            $reason = if ($ahCheck.ExitCode -eq 2) { Get-Msg 'reason_anchor_missing' } else { Get-Msg 'reason_asar_unparseable' }
            if ($attempt -lt 3) {
                Warn (Get-Msg 'warn_ah_retry' $reason $attempt $retryDelay)
                Start-Sleep -Seconds $retryDelay
            } else {
                Warn (Get-Msg 'warn_ah_retry_done' $reason $attempt)
            }
        }
        if ($ahCheck.ExitCode -eq 0 -and $ahCheck.Stdout -eq $Script:ExpectedPatchState) {
            Write-AutoHealLog -Result 'OK'
            exit 0
        }
        if ($ahCheck.ExitCode -eq 2) {
            Write-AutoHealLog -Result 'ANCHOR_MISSING'
            Warn (Get-Msg 'warn_ah_anchor_skip')
            exit 2
        }
        if ($ahCheck.ExitCode -ne 0) {
            Die (Get-Msg 'err_ah_inspect_failed' $ahCheck.Stderr)
        }
        if ((Get-EffectiveAutoHealMode) -ne 'auto') {
            Write-AutoHealPendingLog -State $ahCheck.Stdout -Trigger 'auto-heal'
            exit 0
        }
        $runningAh = @(Get-RunningClientProcesses -ResourcesDir $Script:ResDir)
        if (@($runningAh).Count -gt 0 -or (-not (Wait-FileUnlocked -FilePath $Script:AsarPath -TimeoutMs 1500))) {
            Write-AutoHealLog -Result 'DEFERRED' -Detail (Get-Msg 'log_ah_deferred' $ahCheck.Stdout)
            Info (Get-Msg 'info_ah_deferred')
            exit 0
        }
        $probePath = Join-Path $Script:ResDir (".agt-write-probe-$PID.tmp")
        try {
            [System.IO.File]::WriteAllBytes($probePath, [byte[]]@())
            Remove-Item -LiteralPath $probePath -Force
        } catch {
            $probeError = $_.Exception.Message
            if (Test-Path -LiteralPath $probePath) { Remove-Item -LiteralPath $probePath -Force -ErrorAction SilentlyContinue }
            Write-AutoHealLog -Result 'PERMISSION_DENIED' -Detail (Get-Msg 'log_ah_perm_denied' $Script:ResDir $probeError)
            Warn (Get-Msg 'warn_ah_perm_denied' $Script:ResDir)
            exit 3
        }
        Info (Get-Msg 'info_ah_restoring' $ahCheck.Stdout)
        Invoke-InstallAction
    } catch {
        Exit-WriteLock
        throw
    }
}
