@echo off
setlocal
cd /d "%~dp0"

start "Hello World Server" python server.py
timeout /t 1 /nobreak >nul
start "" http://127.0.0.1:3000/
