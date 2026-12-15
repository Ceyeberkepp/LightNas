@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
set "NODE_PATH="
if "%~1"=="--smoke-test" if "%~2"=="" goto smoke
if not "%~1"=="" exit /b 2
"%~dp0runtime\electron.exe" "%~dp0app\desktop\window\main.mjs"
exit /b %ERRORLEVEL%
:smoke
"%~dp0runtime\electron.exe" --disable-gpu "%~dp0app\desktop\window\smoke.mjs"
exit /b %ERRORLEVEL%
