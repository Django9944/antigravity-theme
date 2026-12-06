function Resolve-InstallerLang {
    if (-not [string]::IsNullOrWhiteSpace($env:AGT_LANG)) {
        if ($env:AGT_LANG.Trim() -imatch '^zh') { return 'zh' }
        return 'en'
    }
    foreach ($loc in @($env:LC_ALL, $env:LC_MESSAGES, $env:LANG)) {
        if (-not [string]::IsNullOrWhiteSpace($loc)) {
            if ($loc.Trim() -imatch '^zh') { return 'zh' }
            if ($loc.Trim() -imatch '^(c|posix)(\.|$)|^en') { return 'en' }
        }
    }
    $uiCulture = [System.Globalization.CultureInfo]::CurrentUICulture.Name
    if ($uiCulture -imatch '^zh') { return 'zh' }
    return 'en'
}

$Script:InstallerLang = Resolve-InstallerLang
$Script:MessagesEn = Get-MsgTableEn
$Script:MessagesZh = Get-MsgTableZh

function Get-Msg {
    param(
        [Parameter(Mandatory = $true)][string]$Key,
        [Parameter(ValueFromRemainingArguments = $true)][object[]]$Values
    )
    $table = if ($Script:InstallerLang -eq 'zh') { $Script:MessagesZh } else { $Script:MessagesEn }
    $template = if ($table.ContainsKey($Key)) { [string]$table[$Key] } elseif ($Script:MessagesEn.ContainsKey($Key)) { [string]$Script:MessagesEn[$Key] } else { $Key }
    if ($null -ne $Values -and @($Values).Count -gt 0) {
        return ($template -f $Values)
    }
    return $template
}

function Die([string]$msg) {
    Write-Host "[X] $msg" -ForegroundColor Red
    Write-AutoHealLog -Result 'ERROR' -Detail $msg
    Exit-WriteLock
    exit 1
}
function Ok([string]$msg)   { Write-Host "[OK] $msg" -ForegroundColor Green }
function Warn([string]$msg) { Write-Host "[!] $msg" -ForegroundColor Yellow }
function Info([string]$msg) { Write-Host "[*] $msg" -ForegroundColor Cyan }
