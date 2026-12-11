@echo off
setlocal
where node >nul 2>nul
if errorlevel 1 (
    echo Node.js 22 or later is required. Install Node.js and reopen Mural Studio.
    pause
    exit /b 1
)
set "MURAL_PORT=4260"
start "" powershell -NoProfile -WindowStyle Hidden -Command "for ($a=0; $a -lt 30; $a++) { try { $r = Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:4260' -TimeoutSec 1; if ($r.Content -match 'Mural Studio') { Start-Process 'http://127.0.0.1:4260'; break } } catch {}; Start-Sleep -Milliseconds 300 }"
node "%~dp0server.mjs"
if errorlevel 1 pause
