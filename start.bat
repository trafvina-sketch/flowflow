@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting Flow Veo Studio...
start "" cmd /c "npm start"
