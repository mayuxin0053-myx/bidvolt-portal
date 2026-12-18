@echo off
setlocal EnableDelayedExpansion

:: =============================================================================
:: Copilot Service Manager (CMD/Batch)
:: Usage: run.bat [command] [service]
:: Commands: start, debug (default)
:: Services: app, scheduler
:: =============================================================================

set "CMD=%~1"
if "%CMD%"=="" set "CMD=debug"
set "SERVICE=%~2"
if "%SERVICE%"=="" set "SERVICE=all"

:: -- Paths --
set "APP_DIR=%~dp0"
cd /d "%APP_DIR%"

:: -- Load .env --
if exist .env (
    echo Loading .env file...
    for /f "usebackq tokens=1* delims==" %%A in (".env") do (
        set "KEY=%%A"
        set "VAL=%%B"
        :: Simple trim and quote removal (basic implementation)
        if not "!KEY:~0,1!"=="#" (
            set "!KEY!=!VAL!"
        )
    )
)

:: -- Defaults --
if "%PORT%"=="" set PORT=8080
if "%FLASK_APP%"=="" set FLASK_APP=app:create_app()

:: -- Dispatch --

if "%CMD%"=="debug" goto :start_app_debug
if "%CMD%"=="start" (
    if "%SERVICE%"=="app" goto :start_app_debug
    if "%SERVICE%"=="scheduler" goto :start_scheduler
    if "%SERVICE%"=="all" (
        echo Warning: Starting App only. Open another CMD for scheduler.
        goto :start_app_debug
    )
)

echo Usage: run.bat {start^|debug} [service]
exit /b 1

:start_app_debug
echo Starting Flask in debug mode (0.0.0.0:%PORT%)...
set FLASK_DEBUG=1
flask run --host 0.0.0.0 --port %PORT%
exit /b 0

:start_scheduler
echo Starting Scheduler...
python -m scraper.scheduler
exit /b 0
