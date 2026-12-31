@echo off
title CodeGraph Sentinel Live Map
set "TARGET_DIR=%~1"
if "%TARGET_DIR%"=="" set "TARGET_DIR=%CD%"
echo Starting CodeGraph Sentinel Live Viewer for: %TARGET_DIR%
node "%~dp0dist-plugin\dist\cli.js" "%TARGET_DIR%"
pause
