#region RuntimeProbeHelpers
function Format-CmdArg([string]$Arg) {
    if ([string]::IsNullOrEmpty($Arg)) { return '""' }
    if ($Arg -notmatch '[\s"]') { return $Arg }
    return '"' + ($Arg -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

function Invoke-ProcessCaptured {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [hashtable]$Environment = @{},
        [int]$TimeoutMs = 0,
        [switch]$UseOemEncoding
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = (($Arguments | ForEach-Object { Format-CmdArg $_ }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $outEncoding = [System.Text.Encoding]::UTF8
    if ($UseOemEncoding) {
        try { [System.Text.Encoding]::RegisterProvider([System.Text.CodePagesEncodingProvider]::Instance) } catch { [void]$_ }
        try {
            $oemCp = [System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage
            $outEncoding = [System.Text.Encoding]::GetEncoding($oemCp)
        } catch {
            try { $outEncoding = [System.Console]::OutputEncoding } catch { $outEncoding = [System.Text.Encoding]::Default }
        }
    }
    $psi.StandardOutputEncoding = $outEncoding
    $psi.StandardErrorEncoding = $outEncoding
    foreach ($k in $Environment.Keys) {
        $psi.EnvironmentVariables[$k] = [string]$Environment[$k]
    }
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $timedOut = $false
    if ($TimeoutMs -gt 0) {
        if (-not $proc.WaitForExit($TimeoutMs)) {
            $timedOut = $true
            try { $proc.Kill() } catch { [void]$_ }
            try { [void]$proc.WaitForExit(1000) } catch { [void]$_ }
        }
    } else {
        $proc.WaitForExit()
    }
    $exitCode = if ($timedOut) { 5 } else { $proc.ExitCode }
    $stdoutText = ''
    $stderrText = ''
    if (-not $timedOut) {
        $stdoutText = $stdoutTask.GetAwaiter().GetResult().Trim()
        $stderrText = $stderrTask.GetAwaiter().GetResult().Trim()
    }
    return [PSCustomObject]@{
        ExitCode = $exitCode
        Stdout   = $stdoutText
        Stderr   = $stderrText
        TimedOut = $timedOut
    }
}

function Test-JsRuntimeBinary {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [hashtable]$Environment = @{},
        [int]$TimeoutMs = 0
    )
    if ($TimeoutMs -le 0) {
        $envTimeout = 0
        if ($env:AG_PROBE_TIMEOUT_MS -and [int]::TryParse($env:AG_PROBE_TIMEOUT_MS, [ref]$envTimeout) -and $envTimeout -gt 0) {
            $TimeoutMs = $envTimeout
        } else {
            $TimeoutMs = 10000
        }
    }
    try {
        $probe = Invoke-ProcessCaptured -FilePath $FilePath -Arguments @('-e', "process.stdout.write('AGT_NODE_OK')") -Environment $Environment -TimeoutMs $TimeoutMs
        return ((-not $probe.TimedOut) -and ($probe.ExitCode -eq 0) -and ($probe.Stdout -ceq 'AGT_NODE_OK'))
    } catch {
        return $false
    }
}
#endregion RuntimeProbeHelpers

function Find-UpdaterRuntime {
    $candidates = @()
    $skipDefaultElectron = $false
    if ($Script:AppPath) {
        $cleanApp = $Script:AppPath.Trim().Trim('"').TrimEnd('\', '/')
        if ($cleanApp) {
            $candidates += (Join-Path $cleanApp 'Antigravity.exe')
            $candidates += (Join-Path (Split-Path -Parent $cleanApp) 'Antigravity.exe')
            if ($cleanApp.StartsWith([System.IO.Path]::GetTempPath().TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase)) {
                $skipDefaultElectron = $true
            }
        }
    }
    if (-not $skipDefaultElectron -and $env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\Antigravity.exe')
    }
    foreach ($exe in $candidates) {
        if ($exe -and (Test-Path -LiteralPath $exe -PathType Leaf)) {
            $envMap = @{ 'ELECTRON_RUN_AS_NODE' = '1'; 'ELECTRON_NO_ASAR' = '1' }
            if (Test-JsRuntimeBinary -FilePath $exe -Environment $envMap) {
                return [PSCustomObject]@{ Binary = $exe; Env = $envMap }
            }
        }
    }
    foreach ($cmd in @(Get-Command node -All -ErrorAction SilentlyContinue)) {
        if ($cmd.Source -and (Test-JsRuntimeBinary -FilePath $cmd.Source -Environment @{ 'ELECTRON_NO_ASAR' = '1' })) {
            return [PSCustomObject]@{ Binary = $cmd.Source; Env = @{ 'ELECTRON_NO_ASAR' = '1' } }
        }
    }
    return $null
}

function Select-AsarRuntime([string]$ResourcesDir) {
    $appRoot = Split-Path -Parent $ResourcesDir
    $electronExe = Join-Path $appRoot 'Antigravity.exe'
    if (Test-Path -LiteralPath $electronExe -PathType Leaf) {
        $envMap = @{ 'ELECTRON_RUN_AS_NODE' = '1'; 'ELECTRON_NO_ASAR' = '1' }
        if (Test-JsRuntimeBinary -FilePath $electronExe -Environment $envMap) {
            return [PSCustomObject]@{ Binary = $electronExe; Env = $envMap }
        }
    }
    foreach ($cmd in @(Get-Command node -All -ErrorAction SilentlyContinue)) {
        if ($cmd.Source -and (Test-JsRuntimeBinary -FilePath $cmd.Source -Environment @{ 'ELECTRON_NO_ASAR' = '1' })) {
            return [PSCustomObject]@{ Binary = $cmd.Source; Env = @{ 'ELECTRON_NO_ASAR' = '1' } }
        }
    }
    Die (Get-Msg 'err_no_runtime')
}

function Invoke-AsarEngine {
    param(
        [Parameter(Mandatory = $true)]$Runtime,
        [Parameter(Mandatory = $true)][string]$Action,
        [Parameter(Mandatory = $true)][string]$TargetAsar,
        [string]$OutputAsar = '',
        [string[]]$ExtraArgs = @()
    )
    $argList = @($Script:PatcherScript, $Action, $TargetAsar)
    if ($OutputAsar) { $argList += $OutputAsar }
    if ($null -ne $ExtraArgs -and @($ExtraArgs).Count -gt 0) {
        $argList += @($ExtraArgs)
    }
    return (Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments $argList -Environment $Runtime.Env)
}

function Get-RunningClientProcesses([string]$ResourcesDir) {
    $appRoot = (Split-Path -Parent $ResourcesDir).TrimEnd('\') + '\'
    $matched = @()
    foreach ($p in (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)) {
        $exePath = $null
        try {
            $exePath = $p.MainModule.FileName
        } catch {
            try {
                $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction SilentlyContinue
                if ($cim) { $exePath = $cim.ExecutablePath }
            } catch { [void]$_ }
        }
        if ($exePath -and $exePath.StartsWith($appRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            $matched += $p
        }
    }
    return $matched
}

function Wait-FileUnlocked([string]$FilePath, [int]$TimeoutMs = 5000) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
        try {
            $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
            $fs.Dispose()
            return $true
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }
    return $false
}

function Stop-RunningClientIfNeeded {
    if ($Script:Uninstall -eq $false) {
        foreach ($f in $Script:Payloads) {
            if (-not (Resolve-PayloadFile $f)) {
                Die (Get-Msg 'err_missing_payload_build' $f)
            }
        }
    }
    $machineRoots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
    $needsAdmin = $false
    foreach ($root in $machineRoots) {
        $prefix = $root.TrimEnd('\') + '\'
        if ($Script:ResDir.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            $needsAdmin = $true
            break
        }
    }
    if ($needsAdmin) {
        $isAdmin = $false
        try {
            $identity  = [System.Security.Principal.WindowsIdentity]::GetCurrent()
            $principal = New-Object System.Security.Principal.WindowsPrincipal -ArgumentList $identity
            $isAdmin   = $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
        } catch { [void]$_ }
        if (-not $isAdmin) {
            $launcherName = if ($Script:Uninstall) { 'uninstall.bat' } else { 'install.bat' }
            Die (Get-Msg 'err_program_files_admin' $Script:ResDir $launcherName)
        }
    }
    $running = @(Get-RunningClientProcesses -ResourcesDir $Script:ResDir)
    if (@($running).Count -eq 0) { return }
    if ($Script:NonInteractive) { Die (Get-Msg 'err_running_noninteractive') }
    Write-Host (Get-Msg 'warn_app_running' @($running).Count)
    $ans = Read-Host (Get-Msg 'prompt_quit_app')
    if (-not ([string]::IsNullOrWhiteSpace($ans) -or ($ans -match '^[Yy]'))) { Die (Get-Msg 'err_quit_manual') }
    foreach ($p in $running) {
        try { if ($p.MainWindowHandle -ne [IntPtr]::Zero) { $null = $p.CloseMainWindow() } } catch { [void]$_ }
    }
    $ids = @($running | ForEach-Object { $_.Id })
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $alive = @($running)
    while ($sw.ElapsedMilliseconds -lt 5000) {
        $alive = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
        if (@($alive).Count -eq 0) { break }
        Start-Sleep -Milliseconds 250
    }
    if (@($alive).Count -gt 0) {
        $alive | Stop-Process -Force -ErrorAction SilentlyContinue
        $sw.Restart()
        while ($sw.ElapsedMilliseconds -lt 5000) {
            $alive = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
            if (@($alive).Count -eq 0) { break }
            Start-Sleep -Milliseconds 250
        }
    }
    if (@($alive).Count -gt 0) {
        foreach ($p in $alive) {
            try { & taskkill.exe /F /T /PID $p.Id 2>$null | Out-Null } catch { [void]$_ }
        }
        $sw.Restart()
        while ($sw.ElapsedMilliseconds -lt 3000) {
            $alive = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
            if (@($alive).Count -eq 0) { break }
            Start-Sleep -Milliseconds 250
        }
    }
    $stillRunning = @(Get-RunningClientProcesses -ResourcesDir $Script:ResDir)
    if (@($stillRunning).Count -gt 0) {
        Die (Get-Msg 'err_quit_failed' (($stillRunning | ForEach-Object { $_.Id }) -join ', '))
    }
    if (-not (Wait-FileUnlocked -FilePath $Script:AsarPath -TimeoutMs 5000)) {
        Die (Get-Msg 'err_asar_locked')
    }
    Ok (Get-Msg 'ok_app_closed')
}
