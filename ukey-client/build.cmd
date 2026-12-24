@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

set NO_PAUSE=0
if /i "%~1"=="--no-pause" set NO_PAUSE=1

echo ========================================
echo  BidCopilot Desktop Installer Build
echo ========================================
echo.

REM ---------- Create / Reuse venv ----------
set VENV_DIR=.venv

if not exist "%VENV_DIR%\Scripts\python.exe" (
    python --version >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] Python not found. Please install Python and add to PATH.
        goto :fail
    )
    echo [1/6] Creating venv %VENV_DIR% ...
    python -m venv "%VENV_DIR%"
    if errorlevel 1 (
        echo [ERROR] Failed to create venv.
        goto :fail
    )
) else (
    echo [1/6] Reusing existing venv %VENV_DIR%
)

set PY_EXE=%VENV_DIR%\Scripts\python.exe
set PIP_EXE=%VENV_DIR%\Scripts\pip.exe

echo [2/6] Ensuring dependencies and PyInstaller ...
"%PY_EXE%" -m PyInstaller --version >nul 2>&1
if errorlevel 1 (
    "%PIP_EXE%" install -r requirements.txt pyinstaller
    if errorlevel 1 (
        echo [ERROR] Failed to install dependencies.
        goto :fail
    )
)

echo [3/6] Cleaning old build artifacts ...
if exist "build" rmdir /s /q "build"
if exist "dist" rmdir /s /q "dist"

echo [4/6] Building PyInstaller onedir package ...
"%PY_EXE%" -m PyInstaller --clean --noconfirm ECPDesktopClient.spec
if errorlevel 1 (
    echo [ERROR] PyInstaller build failed.
    goto :fail
)

echo [5/6] Reading metadata from version.cfg ...
for /f "usebackq tokens=1,* delims==" %%a in (`findstr /b "version app_name_en publisher copyright" version.cfg`) do (
    for /f "tokens=* delims= " %%k in ("%%a") do set "_KEY=%%k"
    for /f "tokens=* delims= " %%v in ("%%b") do set "_VAL=%%v"
    if /i "!_KEY!"=="version" set "APP_VERSION=!_VAL!"
    if /i "!_KEY!"=="app_name_en" set "APP_NAME=!_VAL!"
    if /i "!_KEY!"=="publisher" set "APP_PUBLISHER=!_VAL!"
    if /i "!_KEY!"=="copyright" set "APP_COPYRIGHT=!_VAL!"
)
if "!APP_VERSION!"=="" set "APP_VERSION=1.1.2"
if "!APP_NAME!"=="" set "APP_NAME=BidCopilot"
if "!APP_PUBLISHER!"=="" set "APP_PUBLISHER=BidVolt"
if "!APP_COPYRIGHT!"=="" set "APP_COPYRIGHT=Copyright (C) 2026 BidVolt"
echo Version: !APP_VERSION!  Name: !APP_NAME!  Publisher: !APP_PUBLISHER!

REM ---------- Auto-detect Inno Setup 6 ISCC.exe ----------
set "ISCC_EXE="
if exist "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" set "ISCC_EXE=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe"
if not defined ISCC_EXE if exist "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" set "ISCC_EXE=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
if not defined ISCC_EXE if exist "%ProgramFiles%\Inno Setup 6\ISCC.exe" set "ISCC_EXE=%ProgramFiles%\Inno Setup 6\ISCC.exe"
if not defined ISCC_EXE (
    for /f "delims=" %%p in ('where iscc 2^>nul') do (
        if not defined ISCC_EXE set "ISCC_EXE=%%p"
    )
)

if not defined ISCC_EXE (
    echo [WARN] Inno Setup 6 (ISCC.exe) not found, skipping installer build.
    echo        Install via: winget install --id JRSoftware.InnoSetup --scope user
    goto :done_no_setup
)

echo [6/6] Building Inno Setup installer with "!ISCC_EXE!" ...
"!ISCC_EXE!" "/DAppVersion=!APP_VERSION!" "/DAppName=!APP_NAME!" "/DAppPublisher=!APP_PUBLISHER!" "/DAppCopyright=!APP_COPYRIGHT!" setup.iss
if errorlevel 1 (
    echo [ERROR] Installer build failed.
    goto :fail
)

set "OUT_EXE=installer\BidCopilot_Setup_!APP_VERSION!.exe"
echo.
echo ========================================
echo  Installer: !OUT_EXE!
for %%F in ("!OUT_EXE!") do echo  Size:      %%~zF bytes
echo ========================================
certutil -hashfile "!OUT_EXE!" SHA256
echo.

:done_no_setup
if "%NO_PAUSE%"=="0" pause
exit /b 0

:fail
if "%NO_PAUSE%"=="0" pause
exit /b 1
