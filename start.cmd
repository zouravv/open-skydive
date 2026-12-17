@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 22.13 or newer from https://nodejs.org first. & pause & exit /b 1)
if not exist node_modules (call npm ci || (echo Install failed. Copy the error above. & pause & exit /b 1))
call npm start
if errorlevel 1 pause
