# Starts the API and the UI in two PowerShell windows.
#
#     .\start.ps1
#
# Run .\start.ps1 -Setup the first time, or whenever you want to reset the
# database and reseed the demo users.

param([switch]$Setup)

$root = $PSScriptRoot

if (-not (Test-Path "$root\server\node_modules")) {
    Write-Host "Installing server dependencies..." -ForegroundColor Cyan
    Push-Location "$root\server"; npm install; Pop-Location
}

if (-not (Test-Path "$root\client\node_modules")) {
    Write-Host "Installing client dependencies..." -ForegroundColor Cyan
    Push-Location "$root\client"; npm install; Pop-Location
}

if ($Setup) {
    Write-Host "Resetting the database and seeding demo users..." -ForegroundColor Cyan
    Push-Location "$root\server"
    npm run db:setup
    Pop-Location
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Database setup failed - check DB_USER / DB_PASSWORD in server\.env" -ForegroundColor Red
        exit 1
    }
}

Write-Host "Starting API on http://localhost:4000 ..." -ForegroundColor Green
Start-Process powershell -ArgumentList '-NoExit', '-Command', "Set-Location '$root\server'; npm start"

Start-Sleep -Seconds 2

Write-Host "Starting UI on http://localhost:5173 ..." -ForegroundColor Green
Start-Process powershell -ArgumentList '-NoExit', '-Command', "Set-Location '$root\client'; npm run dev"

Write-Host ""
Write-Host "  UI:  http://localhost:5173" -ForegroundColor Yellow
Write-Host "  API: http://localhost:4000/api/health" -ForegroundColor Yellow
Write-Host ""
Write-Host "  Demo logins (password123): alice@demo.local, bob@demo.local, admin@demo.local"
Write-Host "  Open Alice in a normal window and Bob in an incognito window, side by side."
Write-Host ""
