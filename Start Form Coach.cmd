@echo off
cd /d "%~dp0"
if not exist "node_modules\ffmpeg-static\" (
  call npm install
  if errorlevel 1 goto failed
)
if not exist "node_modules\ffmpeg-static\ffmpeg.exe" (
  call npm rebuild ffmpeg-static
  if errorlevel 1 goto failed
)
node server.js
if not errorlevel 1 exit /b 0
:failed
pause
exit /b 1
