function Get-JsonProp {
    param(
        $Object,
        [Parameter(Mandatory = $true)][string]$Name,
        $Default = $null
    )
    if ($null -eq $Object) { return $Default }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -ne $prop -and $null -ne $prop.Value) { return $prop.Value }
    return $Default
}

function Get-CurrentPowerShellExe {
    try {
        $proc = Get-Process -Id $PID -ErrorAction SilentlyContinue
        if ($null -ne $proc -and $null -ne $proc.PSObject.Properties['Path'] -and -not [string]::IsNullOrWhiteSpace([string]$proc.Path)) {
            if (Test-Path -LiteralPath ([string]$proc.Path) -PathType Leaf) {
                return [string]$proc.Path
            }
        }
    } catch { [void]$_ }
    return 'powershell.exe'
}

function ConvertTo-SafeVersionToken([string]$Value) {
    if ($Value -cmatch '^[0-9A-Za-z.+-]+\z') { return $Value }
    return 'unknown'
}

function Get-HostVersion {
    if (-not $Script:ResDir) { return 'unknown' }
    $appExe = Join-Path (Split-Path -Parent $Script:ResDir) 'Antigravity.exe'
    $ver = ''
    if (Test-Path -LiteralPath $appExe -PathType Leaf) {
        try { $ver = [string]((Get-Item -LiteralPath $appExe).VersionInfo.ProductVersion) } catch { $ver = '' }
    }
    return (ConvertTo-SafeVersionToken ($ver.Trim()))
}

function Test-IsSandboxPath([string]$PathValue) {
    if (-not $PathValue) { return $false }
    $norm = $PathValue.Replace('/', '\').ToLowerInvariant()
    $sysTemp = ([System.IO.Path]::GetTempPath()).TrimEnd('\').Replace('/', '\').ToLowerInvariant()
    if ($sysTemp -and $norm.StartsWith($sysTemp)) { return $true }
    if ($env:TEMP) {
        $envTemp = ($env:TEMP).TrimEnd('\').Replace('/', '\').ToLowerInvariant()
        if ($envTemp -and $norm.StartsWith($envTemp)) { return $true }
    }
    if ($norm -match '^[a-z]:\\(tmp|temp)\\' -or $norm.StartsWith('\tmp\')) { return $true }
    return $false
}

function Resolve-PayloadFile([string]$FileName) {
    $candidates = @(
        (Join-Path $Script:ScriptDir (Join-Path $Script:PayloadDir $FileName)),
        (Join-Path $Script:ScriptDir (Join-Path 'dist\runtime' $FileName)),
        (Join-Path $Script:ScriptDir $FileName)
    )
    foreach ($p in $candidates) {
        if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) {
            return $p
        }
    }
    return $null
}

function Resolve-CustomResources([string]$InputPath) {
    $clean = $InputPath.Trim().Trim('"').TrimEnd('\', '/')
    if (-not $clean) { return $null }
    if ((Test-Path -LiteralPath $clean -PathType Leaf) -and ((Split-Path -Leaf $clean) -ieq 'app.asar')) {
        return (Split-Path -Parent $clean)
    }
    if (Test-Path -LiteralPath (Join-Path $clean 'app.asar')) {
        return $clean
    }
    if (Test-Path -LiteralPath (Join-Path $clean 'resources\app.asar')) {
        return (Join-Path $clean 'resources')
    }
    return $null
}

function Get-ClientResources {
    if ($Script:AppPath) {
        $resolved = Resolve-CustomResources $Script:AppPath
        if ($resolved) { return @($resolved) }
        Die (Get-Msg 'err_custom_path_missing' $Script:AppPath)
    }

    $found = @()
    $default = Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\resources'
    if (Test-Path -LiteralPath (Join-Path $default 'app.asar')) { $found += $default }

    $regPaths = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    $props = Get-ItemProperty $regPaths -ErrorAction SilentlyContinue
    foreach ($prop in @($props)) {
        if ($null -eq $prop) { continue }
        $displayName = [string](Get-JsonProp $prop 'DisplayName' '')
        if (-not $displayName -or $displayName -notlike 'Antigravity*') { continue }
        if ($displayName -like '*IDE*') { continue }
        try {
            $candidates = @()
            $displayIcon = [string](Get-JsonProp $prop 'DisplayIcon' '')
            if ($displayIcon) {
                $exe = (($displayIcon -split ',')[0]).Trim().Trim('"')
                if ($exe) {
                    $parent = Split-Path -Parent $exe
                    if ($parent) { $candidates += (Join-Path $parent 'resources') }
                }
            }
            $installLoc = [string](Get-JsonProp $prop 'InstallLocation' '')
            if ($installLoc) {
                $loc = $installLoc.Trim().Trim('"')
                if ($loc) { $candidates += (Join-Path $loc 'resources') }
            }
            foreach ($res in $candidates) {
                if ((Test-Path -LiteralPath (Join-Path $res 'app.asar')) -and ($found -notcontains $res)) {
                    $found += $res
                }
            }
        } catch {
            continue
        }
    }
    return $found
}
