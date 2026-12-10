@echo off
REM Jarvis Studio startup - voice + chat + real system tools.
REM No Python or OpenJarvis needed. Double-click to start.

title J.A.R.V.I.S. - Danavam Studio
color 0A

echo.
echo  ==============================================================
echo    J.A.R.V.I.S.  -  Danavam Studio
echo  ==============================================================
echo.

REM Check Node.js
node --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found. Please install Node.js 22 or newer.
    pause
    exit /b 1
)
for /f "tokens=*" %%i in ('node --version') do echo [OK] Node.js: %%i

REM Warn when no provider key has been saved yet.
set "HASKEY="
if exist "%USERPROFILE%\.claude\nvidia-key.txt" set "HASKEY=1"
if exist "%USERPROFILE%\.claude\groq-key.txt" set "HASKEY=1"
if exist "%USERPROFILE%\.claude\openrouter-key.txt" set "HASKEY=1"
if exist "%USERPROFILE%\.claude\openai-key.txt" set "HASKEY=1"
if exist "%USERPROFILE%\.claude\anthropic-key.txt" set "HASKEY=1"
if exist "%USERPROFILE%\.danavam\claude-settings.json" set "HASKEY=1"
if not defined HASKEY (
    echo [WARN] No saved provider key found. Run "danavam setup" first.
) else (
    echo [OK] Provider key found
)

echo.
echo Starting Jarvis Studio on port 8084...
echo.

cd /d "%~dp0"
node bin\cli.js jarvis studio --port 8084

echo.
echo Jarvis Studio stopped.
pause
