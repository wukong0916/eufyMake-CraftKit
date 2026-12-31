@echo off
chcp 65001 >nul
title Create Desktop Shortcut - eufyMake CraftKit
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $desk = [Environment]::GetFolderPath('Desktop'); $lnk = Join-Path $desk 'eufyMake Studio (CraftKit).lnk'; $sc = $ws.CreateShortcut($lnk); $sc.TargetPath = (Join-Path '%~dp0' 'Start-CraftKit.cmd'); $sc.WorkingDirectory = '%~dp0'; $ico = Join-Path '%~dp0' 'craftkit.ico'; if (Test-Path $ico) { $sc.IconLocation = $ico + ',0' }; $sc.WindowStyle = 7; $sc.Description = '启动带 CraftKit 插件的 eufyMake Studio（后台静默守护）'; $sc.Save(); Write-Host ('[CraftKit] ✓ 已在桌面创建快捷方式：' + $lnk) -ForegroundColor Green"
timeout /t 2 >nul
