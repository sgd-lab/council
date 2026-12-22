@echo off
setlocal enabledelayedexpansion
title Council Server
cd /d "%~dp0"

set "PORT=3000"
set "HOST=127.0.0.1"
set "APP_URL=http://%HOST%:%PORT%"

echo.
echo  =========================================================
echo   Council - Evidence-Grounded Research Studio
echo   Starting Express Backend + Vite Frontend (%APP_URL%)
echo  =========================================================
echo.

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri '%APP_URL%/api/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 (
  echo  [INFO] Council is already running at %APP_URL%
  start "" "%APP_URL%"
  ping -n 3 127.0.0.1 >nul
  exit /b 0
)

where node >nul 2>&1
if errorlevel 1 (
  echo  [ERROR] Node.js was not found in PATH.
  echo  Install Node.js 24+ from https://nodejs.org/ and try again.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo  [SETUP] Installing dependencies - first run...
  call npm.cmd install
  if errorlevel 1 (
    echo  [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

echo  [START] Booting Council server - first cold start can take 15-90s.
echo  [INFO]  Browser opens automatically when ready.
echo  [INFO]  Double-click stop.bat to stop the server.
echo.

start "" /b powershell -NoProfile -WindowStyle Hidden -Command "$url = '%APP_URL%/api/health'; for ($i = 0; $i -lt 240; $i++) { try { $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { Start-Process '%APP_URL%'; break } } catch {} Start-Sleep -Milliseconds 1000 }"

node --import tsx server.ts

echo.
echo  [INFO] Council server stopped.
pause
endlocal
