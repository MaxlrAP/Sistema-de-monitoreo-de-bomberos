#!/usr/bin/env bash
# Monitor de Bomberos - arranque manual en Linux (laptop con Linux o Raspberry Pi 5).
# Uso: ./scripts/iniciar_linux.sh            -> usa config.json
#      ./scripts/iniciar_linux.sh /dev/ttyUSB0
#      ./scripts/iniciar_linux.sh simular
set -e
cd "$(dirname "$0")/.."

if [ ! -d .venv ]; then
  echo "Creando entorno virtual..."
  python3 -m venv .venv
  .venv/bin/pip install --upgrade pip
  .venv/bin/pip install -r requirements.txt
fi

if [ "$1" = "simular" ]; then
  exec .venv/bin/python servidor/app.py --simular
elif [ -n "$1" ]; then
  exec .venv/bin/python servidor/app.py --puerto "$1"
else
  exec .venv/bin/python servidor/app.py
fi
