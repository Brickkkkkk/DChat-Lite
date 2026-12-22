@echo off
setlocal
cd /d "%~dp0"
"plugins\dchat-lite\skills\dchat-lite\bin\dchat-lite.exe" start
if errorlevel 1 (
 echo Could not start DChat Lite. See README.md.
 pause
 exit /b 1
)
echo In the WorkBuddy browser open http://127.0.0.1:17643/
pause
