@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting Flow Veo Studio (Local Web) at http://127.0.0.1:3838 ...
start "" "http://127.0.0.1:3838"
node server.js
pause
