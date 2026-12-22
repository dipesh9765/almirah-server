# Installs everything Almirah needs on a Windows laptop, then starts it at every logon.
# -CheckOnly reports what is missing and changes nothing.
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$configFile = Join-Path $HOME '.almirah\config.json'
$defaultTesseract = 'C:\Program Files\Tesseract-OCR\tesseract.exe'
$languages = 'eng', 'hin', 'mar'

function Find-Node {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node -and [int]((& $node.Source --version) -replace '^v(\d+).*', '$1') -ge 22) { $node.Source }
}
function Find-Ffmpeg { (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source }
function Find-Tesseract { if (Test-Path $defaultTesseract) { $defaultTesseract } }
# Only used if the user ticks "Let my phone connect from anywhere"; installing it turns nothing on.
function Find-Cloudflared {
  $c = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
  if ($c) { return $c }
  $fixed = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
  if (Test-Path $fixed) { $fixed }
}

function Install-IfMissing($name, $find, $wingetId) {
  if (& $find) { Write-Host "OK       $name"; return }
  if ($CheckOnly) { Write-Host "MISSING  $name (winget install $wingetId)"; return }
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw "$name is missing and winget is not available. Install $name, then run setup again."
  }
  Write-Host "Installing $name..."
  winget install --id $wingetId -e --accept-source-agreements --accept-package-agreements
  # A new program is not on this window's PATH until PATH is read again.
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
    [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (& $find)) { throw "$name did not install. Install it by hand, then run setup again." }
}

Install-IfMissing 'Node.js 22+' { Find-Node } 'OpenJS.NodeJS.LTS'
Install-IfMissing 'FFmpeg' { Find-Ffmpeg } 'Gyan.FFmpeg'
Install-IfMissing 'Tesseract OCR' { Find-Tesseract } 'UB-Mannheim.TesseractOCR'
Install-IfMissing 'Cloudflare Tunnel (for use away from home)' { Find-Cloudflared } 'Cloudflare.cloudflared'

# Backups that already exist must stay where the app looks for them, so only a laptop that has never had
# Almirah gets to choose a folder.
$fresh = -not ((Test-Path (Join-Path $HOME '.almirah')) -or (Test-Path 'D:\Almirah') -or
  (Get-ScheduledTask -TaskName 'Almirah' -ErrorAction SilentlyContinue))
$root = 'D:\Almirah'
$port = 47322
if (Test-Path $configFile) {
  Write-Host "OK       settings ($configFile)"
  # Written without a byte-order mark, which PowerShell 5.1 would otherwise read as ANSI.
  $config = Get-Content $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($config.root) { $root = $config.root }
  if ($config.port) { $port = $config.port }
} elseif (-not $fresh) {
  Write-Host "OK       settings (existing install, backups in $root)"
} else {
  $d = [IO.DriveInfo]::new('D')
  if (-not ($d.IsReady -and $d.DriveType -eq 'Fixed')) { $root = Join-Path $HOME 'Almirah' }
  if ($CheckOnly) {
    Write-Host "MISSING  settings (backups would go to $root)"
  } else {
    $tools = @{}
    # Full path: the logon task may start before it has seen the new PATH.
    if (Find-Ffmpeg) { $tools.ffmpeg = Find-Ffmpeg }
    New-Item -ItemType Directory -Force (Split-Path $configFile) | Out-Null
    $json = @{ root = $root; tools = $tools } | ConvertTo-Json
    # Without a byte-order mark, which the JSON reader rejects.
    [IO.File]::WriteAllText($configFile, $json, (New-Object Text.UTF8Encoding($false)))
    Write-Host "Backups will be stored in $root"
  }
}

$tessdata = Join-Path $root 'tessdata'
if (-not $fresh -and -not (Test-Path $root)) {
  Write-Host "NOTE     $root is not there right now, so text-reading models were not checked."
  $languages = @()
}
foreach ($lang in $languages) {
  $file = Join-Path $tessdata "$lang.traineddata"
  if (Test-Path $file) { Write-Host "OK       text reading: $lang"; continue }
  if ($CheckOnly) { Write-Host "MISSING  text reading: $lang"; continue }
  New-Item -ItemType Directory -Force $tessdata | Out-Null
  Write-Host "Downloading the $lang text-reading model..."
  # To a temporary name first, so an interrupted download is not mistaken for a model next time.
  Invoke-WebRequest "https://github.com/tesseract-ocr/tessdata_fast/raw/main/$lang.traineddata" -OutFile "$file.part" -UseBasicParsing
  Move-Item "$file.part" $file
}

if ($CheckOnly) { return }

# Reinstalling under a running copy would leave it half deleted.
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
  throw 'Almirah is running. Quit it from its tray icon, then run setup again.'
}

Write-Host 'Building Almirah (a few minutes the first time)...'
# --ignore-scripts: npm would otherwise compile better-sqlite3 (needing Visual Studio) although it ships ready
# binaries. No other Windows package here has an install script.
npm ci --ignore-scripts
if ($LASTEXITCODE) { throw 'npm ci failed. If Almirah is running, quit it from the tray and run setup again.' }
npm run build
if ($LASTEXITCODE) { throw 'The build failed.' }

Write-Host 'Windows will now ask for permission to start Almirah at logon and let your phone reach it.'
cmd /c '"install-autostart.bat"'

# 127.0.0.1, not localhost: the latter tries ::1 first and uses up the timeout.
foreach ($i in 1..60) {
  try {
    Invoke-WebRequest "http://127.0.0.1:$port/pairing" -UseBasicParsing -TimeoutSec 2 | Out-Null
    Start-Process "http://127.0.0.1:$port/pairing"
    Write-Host 'Done. Scan the code in the browser with the Almirah phone app.'
    Write-Host 'Keep this folder where it is: Almirah runs from here.'
    return
  } catch { Start-Sleep -Seconds 2 }
}
Write-Host "Almirah has not answered yet. See $HOME\.almirah\almirah-startup.log, or run check-autostart.bat."
