@echo off
setlocal enabledelayedexpansion
title Stop Council Server
cd /d "%~dp0"

set "PORT=3000"
set "STOPPED=0"

echo.
echo  =========================================================
echo   Council - Stopping Local Server (Port %PORT%)
echo  =========================================================
echo.

for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do (
  if not "%%P"=="0" (
    echo  [STOP] Terminating Council server process tree - PID %%P
    taskkill /PID %%P /T /F >nul 2>&1
    set "STOPPED=1"
  )
)

ping -n 2 127.0.0.1 >nul
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo  [WARN] Port %PORT% still busy, forcing cleanup...
  powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }" >nul 2>&1
  set "STOPPED=1"
)

if "!STOPPED!"=="1" (
  echo.
  echo  [OK] Council server stopped.
) else (
  echo  [INFO] Council server is not running on port %PORT%.
)

echo.
ping -n 3 127.0.0.1 >nul
endlocal
exit /b 0
