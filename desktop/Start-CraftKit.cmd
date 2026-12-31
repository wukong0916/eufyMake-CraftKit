@echo off
chcp 65001 >nul
title eufyMake CraftKit Launcher
cd /d "%~dp0"
echo [CraftKit] Launching eufyMake Studio with CraftKit plugins...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-studio.ps1" %*
if errorlevel 1 (
  echo.
  echo [CraftKit] Launch exited with an error. Check the message above.
  pause
)
