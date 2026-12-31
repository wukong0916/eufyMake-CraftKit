@echo off
chcp 65001 >nul
title Stop eufyMake CraftKit Daemon
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Test-Path '.\.craftkit.pid') { $raw = [string](Get-Content '.\.craftkit.pid' -Raw -ErrorAction SilentlyContinue); $p = $raw.Trim(); if ($p -match '^[1-9]\d{0,7}$') { $pidNum = [int]$p; $exp = [System.IO.Path]::GetFullPath('.\host\em_inject.mjs'); $w = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $pidNum) -ErrorAction SilentlyContinue; if ($w -and $w.Name -match '^node' -and $w.CommandLine -and $w.CommandLine.IndexOf($exp, [StringComparison]::OrdinalIgnoreCase) -ge 0) { Stop-Process -Id $pidNum -Force -ErrorAction SilentlyContinue; Write-Host '[CraftKit] 已停止后台插件守护进程 (PID ' $pidNum ').' -ForegroundColor Green } else { Write-Host '[CraftKit] PID ' $pidNum ' 已不是本目录 CraftKit 守护进程，已跳过并清理残留 PID 文件。' -ForegroundColor Yellow } }; Remove-Item '.\.craftkit.pid' -Force -ErrorAction SilentlyContinue } else { Write-Host '[CraftKit] 当前没有运行中的后台守护进程。' -ForegroundColor Yellow }"
timeout /t 2 >nul
