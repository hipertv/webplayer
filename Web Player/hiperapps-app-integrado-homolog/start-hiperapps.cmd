@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if not errorlevel 1 (
  py -3 server.py --desktop
) else (
  python server.py --desktop
)
if errorlevel 1 (
  echo.
  echo Confira se o Python 3.10 ou superior esta instalado e se a porta esta disponivel.
  pause
)
