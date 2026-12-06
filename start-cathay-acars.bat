@echo off
title Cathay CrewLink // MSFS 2024 ACARS Bridge
cd /d "%~dp0"

where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
  echo [ERROR] Node.js 20+ is required. Install from https://nodejs.org/ and run this script again.
  pause
  exit /b 1
)

if not exist "node_modules\node-simconnect" (
  echo Installing dependencies ^(node-simconnect^)...
  call npm install
  if %ERRORLEVEL% neq 0 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

echo Starting Cathay CrewLink ACARS Bridge on http://127.0.0.1:3210 ...
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:3210"
node bridge/server.mjs
pause
