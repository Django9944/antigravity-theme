$Script:AutoHealLogged = $false

function Add-AutoHealLogText([string]$Text) {
    try {
        $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
        if (-not (Test-Path -LiteralPath $Script:UserDataDir)) {
            New-Item -ItemType Directory -Path $Script:UserDataDir -Force | Out-Null
        }
        if (Test-Path -LiteralPath $Script:AutoHealLog) {
            $item = Get-Item -LiteralPath $Script:AutoHealLog -ErrorAction SilentlyContinue
            if ($item -and $item.Length -gt 262144) {
                $tail = @(Get-Content -LiteralPath $Script:AutoHealLog -Tail 200 -Encoding UTF8 -ErrorAction SilentlyContinue)
                [System.IO.File]::WriteAllText($Script:AutoHealLog, (($tail -join "`n") + "`n"), $utf8NoBom)
            }
        }
        [System.IO.File]::AppendAllText($Script:AutoHealLog, $Text, $utf8NoBom)
    } catch { [void]$_ }
}

function Write-AutoHealLog {
    param([string]$Result, [string]$Detail = '')
    if (-not $Script:AutoHealMode -or $Script:AutoHealLogged) { return }
    $Script:AutoHealLogged = $true
    $hostVersion = 'unknown'
    try { $hostVersion = Get-HostVersion } catch { $hostVersion = 'unknown' }
    $text = ''
    if ($Detail) {
        $prefix = if ($Result -eq 'ERROR') { '[X]' } else { '[!]' }
        $text += $prefix + ' ' + ($Detail -replace '\s*\r?\n\s*', ' ').Trim() + "`n"
    }
    $ts = (Get-Date).ToString("yyyy-MM-dd'T'HH:mm:sszzz", [System.Globalization.CultureInfo]::InvariantCulture)
    $text += "$ts $Result host=$hostVersion hook=$(ConvertTo-SafeVersionToken $Script:HookVersion) theme=$(ConvertTo-SafeVersionToken $Script:CurrentVersion)`n"
    Add-AutoHealLogText $text
    try {
        if ($Script:AutoHealState) {
            $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
            if ($Result -in @('ANCHOR_MISSING', 'PERMISSION_DENIED', 'ERROR')) {
                [System.IO.File]::WriteAllText($Script:AutoHealState, "$Result host=$hostVersion`n", $utf8NoBom)
            } elseif ($Result -in @('OK', 'HEALED')) {
                if (Test-Path -LiteralPath $Script:AutoHealState) { Remove-Item -LiteralPath $Script:AutoHealState -Force -ErrorAction SilentlyContinue }
                $legState = Join-Path $Script:UserDataDir 'custom-theme-autoheal.state'
                if (Test-Path -LiteralPath $legState) { Remove-Item -LiteralPath $legState -Force -ErrorAction SilentlyContinue }
            }
        }
    } catch { [void]$_ }
}

function Write-AutoHealPendingLog {
    param([string]$State, [string]$Trigger)
    $hostVersion = 'unknown'
    try { $hostVersion = Get-HostVersion } catch { $hostVersion = 'unknown' }
    $ts = (Get-Date).ToString("yyyy-MM-dd'T'HH:mm:sszzz", [System.Globalization.CultureInfo]::InvariantCulture)
    $line = "$ts event=autoheal.pending state=$State trigger=$Trigger host=$hostVersion hook=$(ConvertTo-SafeVersionToken $Script:HookVersion) theme=$(ConvertTo-SafeVersionToken $Script:CurrentVersion)`n"
    Add-AutoHealLogText $line
    Warn (Get-Msg 'warn_ah_pending_notify' $State)
}

function Remove-ScheduledTaskIfExists([string]$TaskName) {
    try {
        $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($existing) {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
            return $true
        }
    } catch { [void]$_ }
    $q = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Query', '/TN', $TaskName) -UseOemEncoding
    if ($q.ExitCode -eq 0) {
        $del = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Delete', '/TN', $TaskName, '/F') -UseOemEncoding
        return ($del.ExitCode -eq 0)
    }
    return $false
}

function Get-ScheduledTaskXml([string]$TaskName) {
    try {
        $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($task) {
            $exported = Export-ScheduledTask -TaskName $TaskName -ErrorAction Stop
            if ($exported) { return $exported }
        }
    } catch { [void]$_ }
    $q = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Query', '/TN', $TaskName, '/XML') -UseOemEncoding
    if ($q.ExitCode -ne 0 -or -not $q.Stdout) { return $null }
    return $q.Stdout
}

#region AutoHealTaskTarget
function Get-AutoHealTaskScriptPath {
    param([string]$TaskXml)
    if (-not $TaskXml) { return $null }
    $doc = New-Object System.Xml.XmlDocument
    $doc.XmlResolver = $null
    try {
        $doc.LoadXml((($TaskXml.TrimStart([char]0xFEFF)) -replace '^\s*<\?xml[^>]*\?>', ''))
    } catch {
        return $null
    }
    foreach ($exec in @($doc.GetElementsByTagName('Exec'))) {
        foreach ($child in @($exec.ChildNodes)) {
            if ($child.LocalName -ne 'Arguments') { continue }
            $m = [regex]::Match([string]$child.InnerText, '(?i)(?:^|\s)-File\s+(?:"([^"]+)"|(\S+))')
            if ($m.Success) {
                if ($m.Groups[1].Success) { return $m.Groups[1].Value }
                return $m.Groups[2].Value
            }
        }
    }
    return $null
}

function Test-AutoHealTaskTargetsEngine {
    param([string]$TaskXml, [string]$EngineScript)
    $target = Get-AutoHealTaskScriptPath -TaskXml $TaskXml
    if (-not $target -or -not $EngineScript) { return $false }
    try {
        $actual = [System.IO.Path]::GetFullPath($target)
        $expected = [System.IO.Path]::GetFullPath($EngineScript)
    } catch {
        return $false
    }
    return [string]::Equals($actual, $expected, [System.StringComparison]::OrdinalIgnoreCase)
}
#endregion AutoHealTaskTarget

#region AutoHealTaskRegistration
function Test-SupportsHeadlessConhost {
    param(
        [int]$OsBuild = [System.Environment]::OSVersion.Version.Build,
        [string]$ConhostPath = (Join-Path ([System.Environment]::GetFolderPath('System')) 'conhost.exe')
    )
    return ($OsBuild -ge 22621) -and (Test-Path -LiteralPath $ConhostPath -PathType Leaf)
}

function Test-AutoHealTaskNeedsMigration {
    param([string]$TaskXml, [string]$EngineScript)
    if (-not (Test-AutoHealTaskTargetsEngine -TaskXml $TaskXml -EngineScript $EngineScript)) {
        return $true
    }
    if ($TaskXml -match '(?i)<DisallowStartIfOnBatteries>\s*true\s*</DisallowStartIfOnBatteries>') {
        return $true
    }
    return $false
}

function New-AutoHealTaskSpec {
    param(
        [Parameter(Mandatory = $true)][string]$EngineScript,
        [string]$AppPath = '',
        [string]$UserId = $env:USERNAME,
        [string]$TaskName = 'AntigravityTheme-AutoHeal',
        [Nullable[bool]]$UseConhostHeadless = $null
    )
    $psArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$EngineScript`" -AutoHeal"
    if ($AppPath) {
        $cleanAppPath = $AppPath.Trim().Trim('"').TrimEnd('\', '/')
        if ($cleanAppPath) {
            $psArgs += " -AppPath `"$cleanAppPath`""
        }
    }
    $useHeadless = if ($null -ne $UseConhostHeadless) { [bool]$UseConhostHeadless } else { Test-SupportsHeadlessConhost }
    $execute = if ($useHeadless) { 'conhost.exe' } else { 'powershell.exe' }
    $argument = if ($useHeadless) { "--headless powershell.exe $psArgs" } else { $psArgs }

    $action = New-ScheduledTaskAction -Execute $execute -Argument $argument
    $logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $UserId
    $periodicTrigger = New-ScheduledTaskTrigger -Once -At ([DateTime]::Now.AddMinutes(5)) -RepetitionInterval (New-TimeSpan -Hours 4)
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -StartWhenAvailable
    $principal = New-ScheduledTaskPrincipal -UserId $UserId -LogonType Interactive -RunLevel Limited

    return [pscustomobject]@{
        TaskName = $TaskName
        Action = $action
        Triggers = @($logonTrigger, $periodicTrigger)
        Settings = $settings
        Principal = $principal
        UseConhostHeadless = $useHeadless
    }
}

function Register-AutoHealScheduledTask {
    param(
        [Parameter(Mandatory = $true)]$TaskSpec,
        [scriptblock]$RegisterFn = $null
    )
    if ($null -eq $RegisterFn) {
        Register-ScheduledTask `
            -TaskName $TaskSpec.TaskName `
            -Action $TaskSpec.Action `
            -Trigger $TaskSpec.Triggers `
            -Settings $TaskSpec.Settings `
            -Principal $TaskSpec.Principal `
            -Force `
            -ErrorAction Stop | Out-Null
    } else {
        & $RegisterFn $TaskSpec
    }
}
#endregion AutoHealTaskRegistration

function Register-AutoHealTasks {
    $spec = New-AutoHealTaskSpec -TaskName $Script:AutoHealTaskName -EngineScript $Script:EngineScript -AppPath $Script:AppPath -UserId $env:USERNAME
    try {
        Register-AutoHealScheduledTask -TaskSpec $spec
    } catch {
        throw (Get-Msg 'err_create_task_failed' $_.Exception.Message)
    }
    [void](Remove-ScheduledTaskIfExists $Script:AutoHealPeriodicTask)
}

function Update-AutoHealTasks {
    $needRegister = $false
    $mainXml = Get-ScheduledTaskXml $Script:AutoHealTaskName
    if ($mainXml -and (Test-AutoHealTaskNeedsMigration -TaskXml $mainXml -EngineScript $Script:EngineScript)) {
        $needRegister = $true
    }
    $hasPeriodic = ($null -ne (Get-ScheduledTaskXml $Script:AutoHealPeriodicTask))
    $hasLegacy = ($null -ne (Get-ScheduledTaskXml $Script:LegacyAutoHealTask))
    if ($hasPeriodic) { $needRegister = $true }
    if (-not $needRegister -and -not $hasLegacy) { return }
    try {
        Register-AutoHealTasks
        Ok (Get-Msg 'ok_task_migrated' $Script:EngineScript)
    } catch {
        Warn (Get-Msg 'warn_task_migrate_failed' $_.Exception.Message)
        return
    }
    if ($hasLegacy -and (Remove-ScheduledTaskIfExists $Script:LegacyAutoHealTask)) {
        Ok (Get-Msg 'ok_legacy_task_removed' $Script:LegacyAutoHealTask)
    }
}

function Test-HasAnyAutoHealTask {
    if ($Script:IsSandbox) { return ($env:AG_TEST_HAS_AUTOHEAL_TASK -eq '1') }
    foreach ($name in @($Script:AutoHealTaskName, $Script:AutoHealPeriodicTask, $Script:LegacyAutoHealTask)) {
        if ($null -ne (Get-ScheduledTaskXml $name)) { return $true }
    }
    return $false
}

function Get-EffectiveAutoHealMode {
    $ah = Read-PrefsAutoHeal $Script:ThemeDirs[0]
    if ($ah.Mode -in @('auto', 'notify')) { return $ah.Mode }
    if (Test-HasAnyAutoHealTask) { return 'auto' }
    return 'notify'
}

function Get-DisplayAutoHealMode {
    $ah = Read-PrefsAutoHeal $Script:ThemeDirs[0]
    if ($ah.Mode -eq 'auto') { return 'auto' }
    if ($ah.Mode -eq 'notify') {
        if ($ah.DisabledByUser -eq $true) { return 'notify (legacy-off)' }
        return 'notify'
    }
    if (Test-HasAnyAutoHealTask) { return 'auto' }
    return 'notify (on-demand)'
}

function Write-AutoHealDoctorReport {
    param([string]$AsarState = '')
    Write-Host '--- Auto-Heal Status ---'
    $engineState = if (Test-Path -LiteralPath $Script:EngineScript -PathType Leaf) { 'install.ps1 present' } else { 'install.ps1 missing' }
    Write-Host ("{0,-15}: {1} ({2})" -f 'Engine Dir', $Script:EngineDir, $engineState)
    Write-Host ("{0,-15}: {1}" -f 'Auto-Heal Mode', (Get-DisplayAutoHealMode))
    if (((Get-EffectiveAutoHealMode) -eq 'notify') -and ($AsarState -in @('CLEAN', 'PATCHED_LEGACY'))) {
        Write-Host ("{0,-15}: yes ({1}; run install.ps1 -Install)" -f 'Pending Heal', $AsarState)
    }
    foreach ($name in @($Script:AutoHealTaskName, $Script:AutoHealPeriodicTask, $Script:LegacyAutoHealTask)) {
        $xml = Get-ScheduledTaskXml $name
        if (-not $xml) {
            Write-Host ("{0,-15}: {1} (not installed)" -f 'Task', $name)
            continue
        }
        Write-Host ("{0,-15}: {1} (installed)" -f 'Task', $name)
        $target = Get-AutoHealTaskScriptPath -TaskXml $xml
        if ($target) {
            $targetState = if (Test-Path -LiteralPath $target -PathType Leaf) { 'exists' } else { 'missing' }
            Write-Host ("{0,-15}: {1} ({2})" -f '  Script', $target, $targetState)
        } else {
            Write-Host ("{0,-15}: <unreadable task action>" -f '  Script')
        }
        $lastResult = 'unavailable'
        try {
            $taskInfo = Get-ScheduledTaskInfo -TaskName $name -ErrorAction Stop
            $lastResult = '{0} (0x{0:X8})' -f [int64]$taskInfo.LastTaskResult
        } catch { [void]$_ }
        Write-Host ("{0,-15}: {1}" -f '  Last Result', $lastResult)
    }
    if (Test-Path -LiteralPath $Script:AutoHealLog -PathType Leaf) {
        Write-Host ("{0,-15}: {1} (last 5 lines)" -f 'Auto-Heal Log', $Script:AutoHealLog)
        foreach ($line in @(Get-Content -LiteralPath $Script:AutoHealLog -Tail 5 -Encoding UTF8)) {
            Write-Host "    $line"
        }
    } else {
        Write-Host ("{0,-15}: {1} (not found)" -f 'Auto-Heal Log', $Script:AutoHealLog)
    }
    Write-Host '------------------------'
}
