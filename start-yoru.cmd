@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Нужен Node.js 22.13 или новее: https://nodejs.org/
  pause
  exit /b 1
)
if not exist node_modules\selfsigned (
  call npm.cmd install --omit=dev
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
if not exist data\home.json (
  call npm.cmd run sync
)
title YORU — время для аниме
node scripts\launch.mjs
if errorlevel 1 pause
