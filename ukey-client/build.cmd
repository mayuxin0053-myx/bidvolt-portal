@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ========================================
echo  ECP Desktop Client Build Script
echo ========================================
echo.

REM ---------- Check Python ----------
python --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python not found. Please install Python and add to PATH.
    pause
    exit /b 1
)

REM ---------- Create / Reuse venv ----------
set VENV_DIR=.venv

if not exist "%VENV_DIR%\Scripts\activate.bat" (
    echo [1/5] Creating venv %VENV_DIR% ...
    python -m venv "%VENV_DIR%"
    if errorlevel 1 (
        echo [ERROR] Failed to create venv.
        pause
        exit /b 1
    )
) else (
    echo [1/5] Reusing existing venv %VENV_DIR%
)

REM ---------- Activate venv ----------
call "%VENV_DIR%\Scripts\activate.bat"

echo [2/5] Installing dependencies + PyInstaller ...
pip install --upgrade pip
pip install -r requirements.txt pyinstaller
if errorlevel 1 (
    echo [ERROR] Failed to install dependencies.
    pause
    exit /b 1
)

echo [3/5] Cleaning old build artifacts ...
if exist "build" rmdir /s /q "build"
if exist "dist" rmdir /s /q "dist"

echo [4/5] Building onedir package ...
pyinstaller --clean ECPDesktopClient.spec

if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
)

echo.
echo [5/5] Done!
echo ========================================
echo  Output: dist\BidCopilot\
echo ========================================
echo.

REM ---------- Read version from version.cfg ----------
for /f "tokens=1,2 delims== " %%a in ('findstr /b "version" version.cfg') do set APP_VERSION=%%b
for /f "tokens=1,2 delims== " %%a in ('findstr /b "app_name_en" version.cfg') do set APP_NAME=%%b
for /f "tokens=1,2 delims== " %%a in ('findstr /b "publisher" version.cfg') do set APP_PUBLISHER=%%b
for /f "tokens=1,2 delims== " %%a in ('findstr /b "copyright" version.cfg') do set APP_COPYRIGHT=%%b
echo Version: %APP_VERSION%  Name: %APP_NAME%

REM ---------- Optional: Build installer ----------
set ISCC="C:\Users\SUN\AppData\Local\Programs\Inno Setup 6\ISCC.exe"
if not exist %ISCC% (
    echo Inno Setup not found, skipping installer.
    echo Install from: https://jrsoftware.org/isdl.php
    pause
    exit /b 0
)

echo [6/6] Building installer ...
%ISCC% /DAppVersion=%APP_VERSION% /DAppName=%APP_NAME% /DAppPublisher=%APP_PUBLISHER% /DAppCopyright=%APP_COPYRIGHT% setup.iss
if errorlevel 1 (
    echo [ERROR] Installer build failed.
    pause
    exit /b 1
)

echo.
echo ========================================
echo  Installer: installer\BidCopilot_Setup_%APP_VERSION%.exe
echo ========================================
echo.

pause
