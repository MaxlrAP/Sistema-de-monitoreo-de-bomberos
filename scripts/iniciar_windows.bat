@echo off
REM Monitor de Bomberos - arranque en la laptop con Windows.
REM Uso: doble clic (usa config.json) o desde CMD:  scripts\iniciar_windows.bat COM4
REM      scripts\iniciar_windows.bat simular   (sin gateway, datos de prueba)
cd /d "%~dp0.."

if not exist .venv (
  echo Creando entorno virtual...
  py -3 -m venv .venv || python -m venv .venv
  .venv\Scripts\python -m pip install --upgrade pip
  .venv\Scripts\python -m pip install -r requirements.txt || (
    echo No se pudieron instalar las dependencias. Revisa tu conexion a internet.
    rmdir /s /q .venv
    pause
    exit /b 1
  )
)

if /I "%~1"=="simular" (
  .venv\Scripts\python servidor\app.py --simular --abrir
) else if not "%~1"=="" (
  .venv\Scripts\python servidor\app.py --puerto %1 --abrir
) else (
  .venv\Scripts\python servidor\app.py --abrir
)
pause
