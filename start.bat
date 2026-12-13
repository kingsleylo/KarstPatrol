@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
if exist ".venv\Scripts\python.exe" goto ready
py -3.11 -V >nul 2>&1
if not errorlevel 1 (
    py -3.11 -m venv .venv
) else (
    python -m venv .venv
)
if not exist ".venv\Scripts\python.exe" goto fail
:ready
if exist ".venv\installed-v1" goto launch
".venv\Scripts\python.exe" -c "import sys,platform;sys.exit(0 if sys.version_info[:2]==(3,11) and platform.machine().upper() in ('AMD64','X86_64') and sys.maxsize>2**32 else 1)"
if errorlevel 1 goto online
if not exist "wheels\numpy-*.whl" goto online
echo Installing bundled offline packages for Python 3.11 x64...
".venv\Scripts\python.exe" -m pip install --no-index --find-links=wheels -r requirements.txt
if errorlevel 1 goto fail
goto done
:online
echo Installing dependencies via pip. Internet access is required...
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto fail
:done
".venv\Scripts\python.exe" -c "from app.server import api"
if errorlevel 1 goto fail
echo OK>.venv\installed-v1
:launch
".venv\Scripts\python.exe" run.py
if errorlevel 1 goto fail
exit /b 0
:fail
echo Please check the errors above. Python 3.11 x64 with pip is recommended.
echo See README.md for help.
pause
exit /b 1
