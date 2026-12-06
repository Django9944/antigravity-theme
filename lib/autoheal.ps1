$Script:AutoHealLogged = $false

function Write-AutoHealLog {
    param([string]$Result, [string]$Detail = '')
    if (-not $Script:AutoHealMode -or $Script:AutoHealLogged) { return }
    $Script:AutoHealLogged = $true
    try {
        $hostVersion = 'unknown'
        try { $hostVersion = Get-HostVersion } catch { $hostVersion = 'unknown' }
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
        $text = ''
        if ($Detail) {
            $prefix = if ($Result -eq 'ERROR') { '[X]' } else { '[!]' }
            $text += $prefix + ' ' + ($Detail -replace '\s*\r?\n\s*', ' ').Trim() + "`n"
        }
        $ts = (Get-Date).ToString("yyyy-MM-dd'T'HH:mm:sszzz", [System.Globalization.CultureInfo]::InvariantCulture)
        $text += "$ts $Result host=$hostVersion hook=$(ConvertTo-SafeVersionToken $Script:HookVersion) theme=$(ConvertTo-SafeVersionToken $Script:CurrentVersion)`n"
        [System.IO.File]::AppendAllText($Script:AutoHealLog, $text, $utf8NoBom)
    } catch { [void]$_ }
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

function Write-AutoHealDoctorReport {
    Write-Host '--- Auto-Heal Status ---'
    $engineState = if (Test-Path -LiteralPath $Script:EngineScript -PathType Leaf) { 'install.ps1 present' } else { 'install.ps1 missing' }
    Write-Host ("{0,-15}: {1} ({2})" -f 'Engine Dir', $Script:EngineDir, $engineState)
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
