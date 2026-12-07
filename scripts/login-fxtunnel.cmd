@echo off
chcp 65001 >nul
cd /d "%~dp0.."
set "YORU_FX_BINARY=%LOCALAPPDATA%\fxTunnel\fxtunnel.exe"
if not exist "%YORU_FX_BINARY%" (
  echo Установите клиент fxTunnel с https://fxtun.ru/docs/install
  pause
  exit /b 1
)
"%YORU_FX_BINARY%" login
if errorlevel 1 (
  pause
  exit /b 1
)
node scripts\launch.mjs
if errorlevel 1 pause
