#!/usr/bin/env bash
# Instala el Monitor de Bomberos como servicio en una Raspberry Pi 5
# (Raspberry Pi OS Bookworm de 64 bits). También sirve en una laptop con Debian/Ubuntu.
#
#   ./scripts/instalar_rpi.sh            instala y arranca con el gateway real (puerto "auto")
#   ./scripts/instalar_rpi.sh --kiosko   además abre el panel a pantalla completa al iniciar sesión
#
# Desinstalar:  sudo systemctl disable --now monitor-bomberos && sudo rm /etc/systemd/system/monitor-bomberos.service
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
USUARIO="$(id -un)"
KIOSKO=0
[ "${1:-}" = "--kiosko" ] && KIOSKO=1

echo "==> Paquetes del sistema"
sudo apt-get update -y
sudo apt-get install -y python3-venv python3-pip

echo "==> Entorno de Python en $DIR/.venv"
python3 -m venv "$DIR/.venv"
"$DIR/.venv/bin/pip" install --upgrade pip
"$DIR/.venv/bin/pip" install -r "$DIR/requirements.txt"

echo "==> Permiso para leer el puerto serie (grupo dialout)"
sudo usermod -aG dialout "$USUARIO"

echo "==> Servicio systemd"
sed -e "s|__DIR__|$DIR|g" -e "s|__USUARIO__|$USUARIO|g" "$DIR/scripts/monitor-bomberos.service" \
  | sudo tee /etc/systemd/system/monitor-bomberos.service > /dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now monitor-bomberos

if [ "$KIOSKO" = "1" ]; then
  echo "==> Modo kiosko (Chromium a pantalla completa al iniciar sesión)"
  sudo apt-get install -y chromium-browser || sudo apt-get install -y chromium
  NAVEGADOR="$(command -v chromium-browser || command -v chromium)"
  mkdir -p "$HOME/.config/autostart"
  cat > "$HOME/.config/autostart/monitor-bomberos-kiosko.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Monitor de Bomberos (kiosko)
Exec=sh -c 'sleep 8; $NAVEGADOR --kiosk --noerrdialogs --disable-infobars --incognito --check-for-update-interval=31536000 http://localhost:8000'
X-GNOME-Autostart-enabled=true
EOF
fi

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo
echo "Listo. El servicio ya está corriendo."
echo "  Panel en este equipo:   http://localhost:8000"
echo "  Panel desde la red:     http://${IP:-<IP>}:8000"
echo "  Ver registros:          journalctl -u monitor-bomberos -f"
echo "Si es la primera vez, reinicia la sesión para que el permiso del puerto serie tenga efecto."
