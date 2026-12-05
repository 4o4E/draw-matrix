@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node -e "fetch('http://127.0.0.1:4198/api/health',{signal:AbortSignal.timeout(1200)}).then(r=>r.json()).then(v=>process.exit(v.service==='draw-matrix'?(v.login==='required'?0:2):1)).catch(()=>process.exit(1))"
if errorlevel 2 (
  echo Stop the running legacy draw-matrix instance before starting the login-enabled version.
  pause
  exit /b 2
)
if not errorlevel 1 (
  start "" "http://127.0.0.1:4198/"
  exit /b 0
)
if not exist ".env" copy /-y ".env.example" ".env" >nul
if not exist "source\web\package.json" goto run
cd source\web || exit /b 1
call npm install --prefer-offline --no-audit --no-fund || exit /b 1
call npm run build || exit /b 1
cd ..\server || exit /b 1
call npm install --prefer-offline --no-audit --no-fund || exit /b 1
cd /d "%~dp0" || exit /b 1
:run
cd source\server || exit /b 1
node --use-system-ca start.mjs --open
if errorlevel 1 pause
