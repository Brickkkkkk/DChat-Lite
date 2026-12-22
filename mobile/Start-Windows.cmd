@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22 or later, then try again.
  pause
  exit /b 1
)
node start.mjs --setup
if errorlevel 1 pause
