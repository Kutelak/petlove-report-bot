@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
echo ==============================
echo  POSICAO MANUAL - PETLOVE
 echo ==============================
set /p "PLACA=Digite a placa do cavalo: "
set /p "POSICAO=Cole o link Google Maps ou coordenadas: "
echo.
node "%~dp0tools\informar-posicao.js" "%PLACA%" "%POSICAO%"
echo.
pause
endlocal
