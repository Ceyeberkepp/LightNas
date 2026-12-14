@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
set "NODE_PATH="
"%~dp0runtime\electron.exe" "%~dp0app\desktop\window\main.mjs"
exit /b %ERRORLEVEL%
