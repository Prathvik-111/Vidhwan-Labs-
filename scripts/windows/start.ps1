# Vidhwan Labs: one command to run everything on Windows (website + learning app + API + database + email).
# Needs: Docker Desktop (running) and Node.js 20+. No Python needed on this PC.
# Run:   double-click START-VIDHWAN.cmd in the project folder
#   or:  powershell -ExecutionPolicy Bypass -File scripts\windows\start.ps1
# Safe to run again: it keeps your settings and secrets, and only asks for what is missing.

$ErrorActionPreference = "Continue"   # native tools write progress to stderr; we check exit codes ourselves
$Root    = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Backend = Join-Path $Root "backend"
$Mail    = Join-Path $Root "mail-service"
$Utf8    = New-Object System.Text.UTF8Encoding $false

function Say([string]$m)  { Write-Host ""; Write-Host "==> $m" -ForegroundColor Cyan }
function Ok([string]$m)   { Write-Host "    OK  $m" -ForegroundColor Green }
function Warn([string]$m) { Write-Host "    !!  $m" -ForegroundColor Yellow }
function Fail([string]$m) { Write-Host ""; Write-Host "ERROR: $m" -ForegroundColor Red; Read-Host "Press Enter to close"; exit 1 }

function New-Token([int]$bytes) {
  $b = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return [Convert]::ToBase64String($b).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}
function New-FernetKey {   # 32 random bytes, url-safe base64 WITH padding (Fernet format)
  $b = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return [Convert]::ToBase64String($b).Replace("+", "-").Replace("/", "_")
}
function Read-EnvFile([string]$path) {
  $h = @{}
  if (Test-Path $path) {
    foreach ($l in [IO.File]::ReadAllLines($path)) {
      if ($l -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $h[$Matches[1]] = $Matches[2] }
    }
  }
  return $h
}
function Write-EnvFile([string]$path, [string]$template, [hashtable]$values) {
  if (Test-Path $path) { $lines = [IO.File]::ReadAllLines($path) }
  elseif (Test-Path $template) { $lines = [IO.File]::ReadAllLines($template) }
  else { $lines = @() }
  $out = New-Object System.Collections.Generic.List[string]
  $done = @{}
  foreach ($l in $lines) {
    if ($l -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=' -and $values.ContainsKey($Matches[1])) {
      $k = $Matches[1]; $out.Add("$k=$($values[$k])"); $done[$k] = $true
    } else { $out.Add($l) }
  }
  foreach ($k in $values.Keys) { if (-not $done.ContainsKey($k)) { $out.Add("$k=$($values[$k])") } }
  [IO.File]::WriteAllText($path, (($out -join "`n") + "`n"), $Utf8)
}
function Read-Secret([string]$prompt) {
  $s = Read-Host -Prompt $prompt -AsSecureString
  $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}
function Usable([string]$v) { return ($v -and $v.Trim() -ne "" -and $v -notmatch "^(replace|change-me)") }
# Docker is always called as a plain statement (never piped or captured) so it keeps the real console:
# its build display needs one ("failed to get console: The handle is invalid" otherwise).

Write-Host "Vidhwan Labs - local setup" -ForegroundColor White

# ---------------------------------------------------------------- 1. prerequisites
Say "Checking Node.js and Docker"
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail "Node.js is not installed. Install Node.js 20 LTS or newer from https://nodejs.org and run this again." }
$nodeMajor = [int]((& node -v).TrimStart("v").Split(".")[0])
if ($nodeMajor -lt 20) { Fail "Node.js $(& node -v) is too old. Install Node.js 20 LTS or newer from https://nodejs.org." }
Ok "Node.js $(& node -v)"
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail "Docker is not installed. Install Docker Desktop from https://www.docker.com/products/docker-desktop and run this again." }
& docker info *> $null
if ($LASTEXITCODE -ne 0) { Fail "Docker Desktop is not running. Start it, wait until it says 'Engine running', then run this again." }
Ok "Docker is running"

# ---------------------------------------------------------------- 2. settings (asked once, kept afterwards)
$beEnvPath = Join-Path $Backend ".env"
$mailEnvPath = Join-Path $Mail ".env"
$be = Read-EnvFile $beEnvPath
$ml = Read-EnvFile $mailEnvPath

Say "Settings (press Enter to keep a value already saved)"
$gmail = $ml["SMTP_USER"]; if (-not (Usable $gmail)) { $gmail = "vidhwanlab@gmail.com" }
$in = Read-Host "Gmail address that sends the emails [$gmail]"
if ($in.Trim()) { $gmail = $in.Trim() }
$appPw = $ml["SMTP_PASS"]
$label = "Gmail APP password (16 letters, from myaccount.google.com/apppasswords)"
if (Usable $appPw) { $label += " [saved - Enter to keep]" }
$in = Read-Secret $label
if ($in) { $appPw = $in }
$appPw = ($appPw -replace "\s", "")
if (-not (Usable $appPw)) { Warn "No Gmail app password: the site will run, but sign-up and OTP emails will NOT be sent." }

$groq = $be["AI_API_KEY"]
$label = "Groq API key for the AI coach (optional)"
if (Usable $groq) { $label += " [saved - Enter to keep]" } else { $label += " [Enter to skip]" }
$in = Read-Secret $label
if ($in) { $groq = $in.Trim() }

$adminEmail = Read-Host "Admin login email [admin@vidhwanlabs.com]"
if (-not $adminEmail.Trim()) { $adminEmail = "admin@vidhwanlabs.com" } else { $adminEmail = $adminEmail.Trim() }
$adminPw = ""
while ($true) {
  $adminPw = Read-Secret "Admin password (at least 10 characters; Enter to skip if already created)"
  if (-not $adminPw -or $adminPw.Length -ge 10) { break }
  Warn "Too short, try again."
}

# Secrets are generated once and reused on every run.
$mailSecret = $be["MAIL_SERVICE_SECRET"]; if (-not (Usable $mailSecret)) { $mailSecret = New-Token 36 }
$jwt        = $be["JWT_SECRET"];          if (-not (Usable $jwt) -or $jwt.Length -lt 32) { $jwt = New-Token 48 }
$pseudo     = $be["PSEUDONYM_KEY"];       if (-not (Usable $pseudo) -or $pseudo.Length -lt 16) { $pseudo = New-Token 24 }
$dataKey    = $be["DATA_ENCRYPTION_KEY"]; if (-not (Usable $dataKey)) { $dataKey = New-FernetKey }

$beValues = @{
  "ENV" = "development"; "JWT_SECRET" = $jwt; "PSEUDONYM_KEY" = $pseudo; "DATA_ENCRYPTION_KEY" = $dataKey
  "MAIL_SERVICE_SECRET" = $mailSecret; "COOKIE_SECURE" = "false"; "CORS_ORIGINS" = "http://localhost:5173"
  "APP_PUBLIC_URL" = "http://localhost:5173"; "APP_DB_PASSWORD" = "change-me"
}
if (Usable $groq) { $beValues["AI_PROVIDER"] = "openai_compat"; $beValues["AI_API_KEY"] = $groq }
else { $beValues["AI_PROVIDER"] = "none"; $beValues["AI_API_KEY"] = "" }
Write-EnvFile $beEnvPath (Join-Path $Backend ".env.example") $beValues
Write-EnvFile $mailEnvPath (Join-Path $Mail ".env.example") @{
  "MAIL_SERVICE_SECRET" = $mailSecret; "SMTP_HOST" = "smtp.gmail.com"; "SMTP_PORT" = "587"; "SMTP_SECURE" = "false"
  "SMTP_REQUIRE_TLS" = "true"; "SMTP_USER" = $gmail; "SMTP_PASS" = $appPw
  "MAIL_FROM" = "`"Vidhwan Labs <$gmail>`""; "MAIL_BRAND_NAME" = "Vidhwan Labs"
  "MAIL_LINK_ORIGINS" = "http://localhost:5173"; "PORT" = "8025"
}
Ok "Saved backend\.env and mail-service\.env (secrets stay on this PC)"

# ---------------------------------------------------------------- 3. website dependencies
Say "Installing website dependencies (first time takes a few minutes)"
Set-Location $Root
if (-not (Test-Path (Join-Path $Root "node_modules\.bin\vite.cmd"))) {
  & npm.cmd ci
  if ($LASTEXITCODE -ne 0) { & npm.cmd install; if ($LASTEXITCODE -ne 0) { Fail "npm install failed (see the messages above)." } }
}
Ok "Website dependencies ready"

# ---------------------------------------------------------------- 4. database, API and email in Docker
$env:DB_PORT = "5433"           # keeps clear of any PostgreSQL already installed on this PC (port 5432)
Set-Location $Backend
Say "Building the API and email service (first time takes several minutes)"
& docker compose --profile setup build migrate app mail
if ($LASTEXITCODE -ne 0) { Fail "Docker build failed (see the messages above)." }
Ok "Built"

Say "Starting the database"
& docker compose up -d db
if ($LASTEXITCODE -ne 0) { Fail "Could not start the database container." }
$healthy = $false
for ($i = 0; $i -lt 60; $i++) {
  $h = (& docker compose ps db --format "{{.Health}}") 2>$null
  if ("$h" -match "healthy" -and "$h" -notmatch "unhealthy") { $healthy = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $healthy) { Fail "The database did not become healthy. Run 'docker compose logs db' in the backend folder to see why." }
Ok "Database ready (localhost:5433)"

Say "Preparing the database and learning packs"
& docker compose --profile setup run --rm -T migrate
if ($LASTEXITCODE -ne 0) { Fail "Database migration failed (see above)." }
foreach ($p in @("placement", "school", "adult_english")) {
  $out = (& docker compose --profile setup run --rm -T migrate python scripts/load_pack.py "/packs/$p" 2>&1) | Out-String
  if ($out -match "published:") { Ok "Pack '$p' published" }
  elseif ($out -match "already published") { Ok "Pack '$p' already loaded" }
  else { Write-Host $out; Fail "Loading pack '$p' failed (see above)." }
}
if ($adminPw) {
  $env:ADMIN_PASSWORD = $adminPw   # passed by name only, never on the command line
  $out = (& docker compose --profile setup run --rm -T -e ADMIN_PASSWORD migrate python scripts/create_platform_admin.py $adminEmail 2>&1) | Out-String
  Remove-Item Env:ADMIN_PASSWORD
  if ($out -match "created platform admin") { Ok "Admin $adminEmail created" }
  elseif ($out -match "already exists") { Ok "Admin $adminEmail already exists" }
  else { Write-Host $out; Fail "Creating the admin failed (see above)." }
}

Say "Starting the API and the email service"
& docker compose up -d --force-recreate app mail
if ($LASTEXITCODE -ne 0) { Fail "Could not start the API (see above)." }
$up = $false
for ($i = 0; $i -lt 60; $i++) {
  try { $r = Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:8000/docs" -TimeoutSec 3; if ($r.StatusCode -eq 200) { $up = $true; break } } catch { }
  Start-Sleep -Seconds 2
}
if (-not $up) { & docker compose logs --tail 30 app; Fail "The API did not start (log above)." }
Ok "API running at http://localhost:8000/docs"
Start-Sleep -Seconds 3
$mailLog = (& docker compose logs --tail 20 mail 2>&1) | Out-String
if ($mailLog -match "smtp_ready") { Ok "Email: connected to Gmail" }
elseif (Usable $appPw) { Warn "Email: Gmail rejected the login. Check the app password (2-Step Verification must be on), then run this again." }

# ---------------------------------------------------------------- 5. website
Set-Location $Root
$env:VITE_API_BASE_URL = "http://localhost:8000"
Say "Starting the website"
Write-Host ""
Write-Host "  Website      http://localhost:5173" -ForegroundColor White
Write-Host "  Sign up      http://localhost:5173/signup" -ForegroundColor White
Write-Host "  OTP sign-in  http://localhost:5173/login/code" -ForegroundColor White
Write-Host "  Admin        $adminEmail" -ForegroundColor White
Write-Host ""
Write-Host "  Keep this window open. Press Ctrl+C to stop the website." -ForegroundColor Gray
Write-Host "  To stop the API and database too: double-click STOP-VIDHWAN.cmd" -ForegroundColor Gray
Start-Job -ScriptBlock { Start-Sleep -Seconds 6; Start-Process "http://localhost:5173" } | Out-Null
& npm.cmd run dev
