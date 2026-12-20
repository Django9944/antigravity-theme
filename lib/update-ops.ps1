function Invoke-CheckUpdateAction {
    Info (Get-Msg 'info_checking_update' $Script:Repo)
    try {
        $remoteTag = ''
        $publishedAt = Get-Msg 'label_recent'
        $htmlUrl = $Script:ReleasesUrl
        $hasUpdate = $false
        $summary = ''
        $usedUpdater = $false

        $optRuntime = if (Test-Path -LiteralPath $Script:UpdaterScript) { Find-UpdaterRuntime } else { $null }
        if ($optRuntime) {
            $chk = Invoke-ProcessCaptured -FilePath $optRuntime.Binary -Arguments @($Script:UpdaterScript, 'check', '--platform', 'windows', '--format', 'env') -Environment $optRuntime.Env
            if ($chk.ExitCode -eq 0 -and $chk.Stdout) {
                $summaryLines = @()
                foreach ($line in ($chk.Stdout -split "`r?`n")) {
                    $eq = $line.IndexOf('=')
                    if ($eq -le 0) { continue }
                    $k = $line.Substring(0, $eq)
                    $v = $line.Substring($eq + 1)
                    switch ($k) {
                        'REMOTE_TAG'   { $remoteTag = $v }
                        'PUBLISHED_AT' { if ($v) { $publishedAt = $v } }
                        'HTML_URL'     { if ($v -and ($v -match '^https://github\.com/')) { $htmlUrl = $v } }
                        'HAS_UPDATE'   { $hasUpdate = ($v -eq '1') }
                        'SUMMARY_LINE' { if ($v) { $summaryLines += $v } }
                    }
                }
                if (@($summaryLines).Count -gt 0) { $summary = $summaryLines -join "`n" }
                if ($remoteTag) { $usedUpdater = $true }
            }
        }

        if (-not $usedUpdater) {
            try {
                $proto = [Net.ServicePointManager]::SecurityProtocol
                if ($proto -ne [Net.SecurityProtocolType]::SystemDefault) {
                    [Net.ServicePointManager]::SecurityProtocol = $proto -bor [Net.SecurityProtocolType]::Tls12
                }
            } catch { [void]$_ }

            $apiUrl  = "https://api.github.com/repos/$Script:Repo/releases/latest"
            $headers = @{ 'User-Agent' = 'Antigravity-Theme-Updater' }
            $release = Invoke-RestMethod -Uri $apiUrl -Headers $headers -TimeoutSec 10 -ErrorAction Stop
            $remoteTag = [string](Get-JsonProp $release 'tag_name' '')
            $rawPublishedAt = Get-JsonProp $release 'published_at' $null
            if ($rawPublishedAt) {
                if ($rawPublishedAt -is [datetime]) {
                    $publishedAt = $rawPublishedAt.ToString('yyyy-MM-dd')
                } else {
                    $parsedDt = [datetime]::MinValue
                    $rawPub = [string]$rawPublishedAt
                    if ([datetime]::TryParse($rawPub, [ref]$parsedDt)) {
                        $publishedAt = $parsedDt.ToString('yyyy-MM-dd')
                    } elseif ($rawPub.Length -ge 10) {
                        $publishedAt = $rawPub.Substring(0, 10)
                    }
                }
            }
            $rawHtmlUrl = [string](Get-JsonProp $release 'html_url' '')
            if ($rawHtmlUrl -match '^https://github\.com/') { $htmlUrl = $rawHtmlUrl }
            if ($remoteTag) {
                $rClean = ($remoteTag.Trim().TrimStart('v', 'V') -split '-')[0]
                $cClean = ($Script:CurrentVersion.Trim().TrimStart('v', 'V') -split '-')[0]
                $rVer = $null; $cVer = $null
                if ([version]::TryParse($rClean, [ref]$rVer) -and [version]::TryParse($cClean, [ref]$cVer)) {
                    $hasUpdate = ($rVer -gt $cVer)
                } else {
                    $hasUpdate = ($remoteTag.Trim().ToLower() -ne $Script:CurrentVersion.Trim().ToLower())
                }
            }
            $releaseBody = [string](Get-JsonProp $release 'body' '')
            if ($releaseBody) {
                $summary = ($releaseBody -split "`r?`n" | Where-Object { $_ -match '^(?:###\s+(?!🚀|🔒)|[-*]\s+|\d+\.\s+)' -and $_ -notmatch '^\*\*Full Changelog\*\*' } | Select-Object -First 8) -join "`n"
            }
        }

        Write-Host ""
        if ($hasUpdate) {
            Ok (Get-Msg 'ok_new_version' $remoteTag $Script:CurrentVersion)
            Write-Host (Get-Msg 'label_published_at' $publishedAt) -ForegroundColor Gray
            if ($summary) {
                Write-Host (Get-Msg 'label_release_notes') -ForegroundColor Yellow
                Write-Host $summary -ForegroundColor Gray
            }
            Write-Host ""
            if (-not $Script:NonInteractive) {
                $open = Read-Host (Get-Msg 'prompt_update_choice')
                if ($open -eq '' -or $open -match '^[Yy]') {
                    $reArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Script:InstallerSelfPath, '-Update')
                    if ($Script:AppPath) { $reArgs += @('-AppPath', $Script:AppPath) }
                    & (Get-CurrentPowerShellExe) @reArgs
                    exit $LASTEXITCODE
                } elseif ($open -match '^[Bb]') {
                    Start-Process $htmlUrl
                    Ok (Get-Msg 'ok_browser_opened')
                }
            }
        } else {
            Ok (Get-Msg 'ok_up_to_date' $Script:CurrentVersion)
        }
    } catch {
        Warn (Get-Msg 'warn_check_update_failed' $_.Exception.Message)
        Write-Host (Get-Msg 'hint_open_browser') -ForegroundColor Gray
        Write-Host "    $Script:ReleasesUrl" -ForegroundColor Cyan
    }
    Invoke-NotifyPendingCheck -Trigger 'check-update'
    exit 0
}

function Invoke-UpdateAction {
    if (-not (Test-Path -LiteralPath $Script:UpdaterScript)) {
        Die (Get-Msg 'err_missing_updater')
    }
    Enter-WriteLock -Entry 'update'
    try {
        if ($Script:PayloadPolicyArg) {
            foreach ($d in $Script:ThemeDirs) { Write-PrefsPayloadPolicy $d $Script:PayloadPolicyArg }
        }
        $effectiveUpdPolicy = if ($Script:PayloadPolicyArg) { $Script:PayloadPolicyArg } else { Read-PrefsPayloadPolicy $Script:ThemeDirs[0] }
        Info (Get-Msg 'info_upd_checking' $Script:Repo)
        $chk = Invoke-ProcessCaptured -FilePath $Script:Runtime.Binary -Arguments @($Script:UpdaterScript, 'check', '--platform', 'windows', '--format', 'env') -Environment $Script:Runtime.Env
        if ($chk.ExitCode -ne 0) { Die (Get-Msg 'err_upd_check_failed' $chk.Stderr) }
        $chkRemoteTag = ''; $chkHasUpdate = $false; $chkSummaryLines = @()
        foreach ($line in ($chk.Stdout -split "`r?`n")) {
            $eq = $line.IndexOf('='); if ($eq -le 0) { continue }
            $k = $line.Substring(0, $eq); $v = $line.Substring($eq + 1)
            switch ($k) {
                'REMOTE_TAG'   { $chkRemoteTag = $v }
                'HAS_UPDATE'   { $chkHasUpdate = ($v -eq '1') }
                'SUMMARY_LINE' { if ($v) { $chkSummaryLines += $v } }
            }
        }
        if (-not $chkHasUpdate) {
            Ok (Get-Msg 'ok_up_to_date' $Script:CurrentVersion)
            exit 0
        }
        if (@($chkSummaryLines).Count -gt 0) {
            Write-Host (Get-Msg 'label_upd_notes' $chkRemoteTag) -ForegroundColor Yellow
            Write-Host ($chkSummaryLines -join "`n") -ForegroundColor Gray
            Write-Host ""
        }
        $dirsToCheck = @($Script:ScriptDir) + @($Script:ThemeDirs)
        if ($Script:EngineOpsAllowed) { $dirsToCheck += $Script:EngineDir }
        foreach ($d in $dirsToCheck) {
            if (-not (Test-DirectoryWritable -DirPath $d)) {
                Write-Host (Get-Msg 'err_upd_dir_readonly' $d) -ForegroundColor Red
                exit 3
            }
        }
        Info (Get-Msg 'info_upd_downloading' $chkRemoteTag)
        $tmpUpdDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ag-theme-update-" + [System.Guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            $dl = Invoke-ProcessCaptured -FilePath $Script:Runtime.Binary -Arguments @($Script:UpdaterScript, 'download', $tmpUpdDir, '--platform', 'windows', '--format', 'env') -Environment $Script:Runtime.Env
            if ($dl.ExitCode -ne 0) {
                if ($dl.ExitCode -eq 4) { Write-Host "[X] $(Get-Msg 'err_upd_dl_failed' $dl.Stderr)" -ForegroundColor Red; exit 4 }
                Die (Get-Msg 'err_upd_dl_failed' $dl.Stderr)
            }
            $dlRemoteTag = ''; $dlStagingDir = ''; $dlHookChanged = $false; $dlSigOk = $false; $dlSigKeyId = ''; $dlChecksumOk = $false
            foreach ($line in ($dl.Stdout -split "`r?`n")) {
                $eq = $line.IndexOf('='); if ($eq -le 0) { continue }
                $k = $line.Substring(0, $eq); $v = $line.Substring($eq + 1)
                switch ($k) {
                    'REMOTE_TAG'         { $dlRemoteTag = $v }
                    'STAGING_DIR'        { $dlStagingDir = $v }
                    'HOOK_CHANGED'       { $dlHookChanged = ($v -eq '1') }
                    'SIGNATURE_VERIFIED' { $dlSigOk = ($v -eq '1') }
                    'SIGNING_KEY_ID'     { $dlSigKeyId = $v }
                    'CHECKSUM_VERIFIED'  { $dlChecksumOk = ($v -eq '1') }
                }
            }
            if ((-not $dlSigOk) -or (-not $dlChecksumOk)) { Write-Host "[X] $(Get-Msg 'err_upd_sig_failed')" -ForegroundColor Red; exit 4 }
            $sigKeyLabel = if ($dlSigKeyId) { $dlSigKeyId } else { 'unknown' }
            Ok (Get-Msg 'ok_upd_verified' $sigKeyLabel)

            $curStateRes = Invoke-AsarEngine -Runtime $Script:Runtime -Action 'inspect' -TargetAsar $Script:AsarPath
            $curState = if ($curStateRes.ExitCode -eq 0) { $curStateRes.Stdout } else { 'UNKNOWN' }
            $applyEnv = @{}
            foreach ($kv in $Script:Runtime.Env.GetEnumerator()) { $applyEnv[$kv.Key] = $kv.Value }
            $applyEnv['AGT_PAYLOAD_POLICY'] = $effectiveUpdPolicy

            if ((-not $dlHookChanged) -and ($curState -eq $Script:ExpectedPatchState)) {
                Info (Get-Msg 'info_upd_hot')
                $applyArgs = @($Script:UpdaterScript, 'apply', '--platform', 'windows', $dlStagingDir, $Script:ScriptDir) + $Script:ThemeDirs
                $ap = Invoke-ProcessCaptured -FilePath $Script:Runtime.Binary -Arguments $applyArgs -Environment $applyEnv
                if ($ap.ExitCode -ne 0) {
                    if ($ap.ExitCode -eq 4 -or $ap.ExitCode -eq 6) { Write-Host "[X] $(Get-Msg 'err_upd_hot_apply' $ap.Stderr)" -ForegroundColor Red; exit $ap.ExitCode }
                    Die (Get-Msg 'err_upd_hot_apply' $ap.Stderr)
                }
                foreach ($d in $Script:ThemeDirs) { Set-ThemeDirOwnerOnlyAcl $d }
                $prevVersion = $Script:CurrentVersion
                $newEf = Join-Path $Script:ScriptDir 'lib\engine-files.ps1'
                $newEng = Join-Path $Script:ScriptDir 'lib\engine.ps1'
                if (Test-Path -LiteralPath $newEf -PathType Leaf) { . $newEf }
                if (Test-Path -LiteralPath $newEng -PathType Leaf) { . $newEng }
                if ($dlRemoteTag) { $Script:CurrentVersion = $dlRemoteTag }
                Update-EngineAndTasks -AutoHealMode (Get-EffectiveAutoHealMode)
                Ok (Get-Msg 'ok_upd_hot_done' $prevVersion $dlRemoteTag)
                exit 0
            }
            Info (Get-Msg 'info_upd_reinject' $dlHookChanged $curState)
            $ap = Invoke-ProcessCaptured -FilePath $Script:Runtime.Binary -Arguments @($Script:UpdaterScript, 'apply', '--platform', 'windows', $dlStagingDir, $Script:ScriptDir) -Environment $applyEnv
            if ($ap.ExitCode -ne 0) {
                if ($ap.ExitCode -eq 4 -or $ap.ExitCode -eq 6) { Write-Host "[X] $(Get-Msg 'err_upd_apply' $ap.Stderr)" -ForegroundColor Red; exit $ap.ExitCode }
                Die (Get-Msg 'err_upd_apply' $ap.Stderr)
            }
        } finally {
            if (Test-Path -LiteralPath $tmpUpdDir) { Remove-Item -LiteralPath $tmpUpdDir -Recurse -Force -ErrorAction SilentlyContinue }
        }
        Exit-WriteLock
        $reArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Script:InstallerSelfPath, '-AppPath', (Split-Path -Parent $Script:ResDir), '-PayloadPolicy', $effectiveUpdPolicy)
        if ($Script:NonInteractive) { $reArgs += '-NonInteractive' }
        & (Get-CurrentPowerShellExe) @reArgs
        exit $LASTEXITCODE
    } finally {
        Exit-WriteLock
    }
}
