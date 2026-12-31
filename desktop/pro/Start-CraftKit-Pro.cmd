@echo off
setlocal
chcp 65001 >nul
title eufyMake CraftKit Pro - 本地显卡与 Photoshop 桥接向导
cd /d "%~dp0"
set "PS_ARGS="
if /I "%~1"=="-RunBridge" set "PS_ARGS=-RunBridge"
if /I "%~1"=="-CheckOnly" set "PS_ARGS=-CheckOnly"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-pro.ps1" %PS_ARGS%
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo [CraftKit Pro] 退出时返回异常 (exit=%RC%)，请查看上方提示。
  pause
)
exit /b %RC%
