@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
where node >nul 2>nul || (echo Instala Node.js 24.5 o posterior para abrir Connect. & pause & exit /b 1)
if exist node_modules\vite\package.json goto iniciar
call npm.cmd ci
if errorlevel 1 goto fin
:iniciar
if "%~1"=="" goto elegir
node --use-env-proxy scripts/macro-sandbox/dev.mjs "%~f1"
goto fin
:elegir
echo Selecciona el correo original del sandbox de Macro, guardado fuera de la carpeta de Connect.
powershell -NoProfile -STA -Command "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.OpenFileDialog; $d.Filter='Correo de Macro (*.eml;*.txt)|*.eml;*.txt'; if ($d.ShowDialog() -eq 'OK') { & node --use-env-proxy scripts/macro-sandbox/dev.mjs $d.FileName; exit $LASTEXITCODE }"
:fin
pause
