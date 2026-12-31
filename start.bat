@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>&1

:: Move into repository root
cd /d "%~dp0"

set "MODE=dev"
if /I "%~1"=="--prod" set "MODE=prod"
if /I "%~1"=="prod" set "MODE=prod"

echo.
echo ============================================================
echo   NoesisFlow — One-Click Setup ^& Launch (Windows)
echo   AI-Native ePub / PDF / E-Ink / WASM SIMD128 / Local RAG
echo ============================================================
echo.

:: 1. Verify Node.js >= 18
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] Node.js not found!
    echo Please install Node.js 18+ ^(Node 22 LTS recommended^) from:
    echo   https://nodejs.org/
    echo.
    pause
    exit /b 1
)

node -e "const m=parseInt(process.versions.node.split('.')[0],10); process.exit(m>=18?0:1)"
if %errorlevel% neq 0 (
    for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
    echo [ERROR] Node.js %NODE_VER% is too old. Node.js 18+ ^(22 LTS recommended^) is required.
    echo Download from: https://nodejs.org/
    echo.
    pause
    exit /b 1
)
for /f "delims=" %%v in ('node -v') do echo [OK] Node.js %%v

:: 2. Verify or bootstrap pnpm (prefer Corepack built into Node 18+)
where pnpm >nul 2>&1
if %errorlevel% neq 0 (
    echo [INFO] pnpm not found — bootstrapping via Corepack...
    where corepack >nul 2>&1
    if %errorlevel% equ 0 (
        call corepack enable >nul 2>&1
        call corepack prepare pnpm@10.6.4 --activate
    )
)
where pnpm >nul 2>&1
if %errorlevel% neq 0 (
    echo [INFO] Falling back to global npm install pnpm@10...
    call npm install -g pnpm@10
    if %errorlevel% neq 0 (
        echo [ERROR] Failed to install pnpm automatically.
        echo Please run: npm install -g pnpm
        pause
        exit /b 1
    )
)
for /f "delims=" %%v in ('pnpm -v') do echo [OK] pnpm %%v

:: 3. Initialize optional .env.local from template (never overwrite personal config)
if not exist "apps\reader\.env.local" (
    if exist "apps\reader\.env.local.example" (
        copy /Y "apps\reader\.env.local.example" "apps\reader\.env.local" >nul
        echo [OK] Created apps\reader\.env.local from example template ^(gitignored^)
    )
) else (
    echo [OK] Existing apps\reader\.env.local preserved
)

:: 4. Install workspace dependencies
echo.
echo [INFO] Installing / verifying dependencies...
call pnpm install
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] pnpm install failed. Please check your network connection and retry.
    pause
    exit /b 1
)
echo [OK] Dependencies ready

:: 5. Production build if --prod requested
if "%MODE%"=="prod" (
    echo.
    echo [INFO] Building optimized production bundle...
    call pnpm --filter @flow/reader build
    if %errorlevel% neq 0 (
        echo [ERROR] Production build failed.
        pause
        exit /b 1
    )
)

echo.
echo ============================================================
echo   Starting NoesisFlow [%MODE% mode]
echo   URL : http://localhost:7127
echo   Stop: Press Ctrl+C
echo ============================================================
echo.

:: Poll http://localhost:7127 in background and open browser once ready
start /B powershell -NoProfile -WindowStyle Hidden -Command "for ($i=0; $i -lt 90; $i++) { try { $r = Invoke-WebRequest -Uri 'http://localhost:7127' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500) { Start-Process 'http://localhost:7127'; break } } catch {} ; Start-Sleep -Seconds 1 }"

if "%MODE%"=="prod" (
    call pnpm --filter @flow/reader start
) else (
    call pnpm --filter @flow/reader dev
)

echo.
echo NoesisFlow stopped.
pause
