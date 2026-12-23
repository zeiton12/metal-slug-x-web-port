@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18+ is required to run Metal Slug X.
  echo Install it from https://nodejs.org/ then run this file again.
  pause
  exit /b 1
)
title Metal Slug X - Web Port
echo Starting Metal Slug X in your browser...
echo Keep this window open while playing. Press Ctrl+C to stop.
node "%~dp0serve.mjs" 8080 --open
if errorlevel 1 pause
