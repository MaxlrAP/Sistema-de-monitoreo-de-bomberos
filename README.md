# Monitor de Bomberos: panel web del prototipo

Panel en tiempo real del sistema de monitoreo fisiológico para bomberos (Instrumentación Biomédica, UPC).

Los nodos ESP32 que llevan los bomberos envían sus datos por ESP-NOW a un **gateway ESP32**. El gateway va conectado por USB a la estación base: una laptop que hace de Raspberry Pi 5 en el prototipo. En la estación base corre este servidor, que:

1. lee las tramas del gateway por el puerto serie (por ejemplo, `COM4` o `/dev/ttyUSB0`);
2. calcula el estado de cada bombero (normal, FC alta, caída o sin señal) y genera eventos;
3. guarda un registro CSV por día en `datos/`;
4. sirve el panel liquid glass y le envía los datos en vivo por WebSocket.

El ECG del panel es **simulado**: se dibuja con una forma de onda P-QRS-T que late al BPM real que llega de cada nodo.

```
[Nodos ESP32] --ESP-NOW--> [Gateway ESP32] --USB serie--> [servidor/app.py] --WebSocket--> [Navegador]
```

## Estructura

```
monitor-bomberos/
├── servidor/app.py          Servidor (FastAPI): serie, estados, sesiones, API y WebSocket
├── servidor/basedatos.py    Base de datos SQLite: usuarios, bomberos, operaciones y lecturas
├── static/                  Páginas web: panel, login, historial, detalle, bomberos y usuarios
├── config.json              Puerto serie, baudios, umbrales de alerta
├── requirements.txt
├── scripts/
│   ├── iniciar_windows.bat  Arranque en la laptop con Windows
│   ├── iniciar_linux.sh     Arranque manual en Linux o en la Raspberry Pi
│   ├── instalar_rpi.sh      Instalación como servicio en la Raspberry Pi 5 (+ modo kiosko)
│   └── monitor-bomberos.service
├── firmware/gateway_ejemplo/ Ejemplo de gateway que imprime el formato esperado
└── datos/                   Se crea solo: monitor.db (base de datos) y registro_AAAAMMDD.csv
```

## Primer ingreso y usuarios

La primera vez que arranca, el servidor crea el usuario **`admin`** con una contraseña temporal. La muestra en la ventana negra y la guarda en `datos\primer_acceso.txt`. Al entrar, pide crear una contraseña nueva de al menos 8 caracteres, con letras y números. Después borra ese archivo.

Nadie crea su propia cuenta: el administrador la crea en **Usuarios** y entrega la contraseña temporal en persona.

| Rol | Puede |
|---|---|
| Administrador | Todo, incluida la gestión de usuarios |
| Jefe de brigada | Panel, reconocer alertas, iniciar y finalizar operaciones, lista de bomberos, historial y exportar |
| Operador | Panel en vivo y reconocer alertas |
| Observador | Solo ver el panel en vivo |

La sesión dura 12 horas. Si olvidas la contraseña de `admin`, cierra el servidor y ejecuta:
```bat
.venv\Scripts\python servidor\app.py --restablecer-admin
```

## Operaciones

1. En el panel, el jefe aprieta **Iniciar operación**. Escribe el nombre, el lugar y el tipo, y arma el equipo de hoy: quién lleva cada chaleco y cuáles participan. Los nombres se eligen de la lista o se escriben; si el bombero es nuevo, queda registrado solo.
2. Mientras la operación está en curso, todos los datos de los chalecos que participan se guardan en `datos\monitor.db`, junto con los eventos y quién reconoció cada alerta. Los chalecos que no participan se ignoran.
3. Al apretar **Finalizar operación** se ve un resumen y se pueden escribir notas. La operación queda en el **Historial**, donde se abre su detalle: gráficas de FC y temperatura de cada bombero, resumen, cronología, exportación a CSV e informe para imprimir o guardar como PDF.

Sin operación activa, el panel muestra los datos en vivo pero no los guarda en la base de datos.

La lista de **Bomberos** permite agregar personas por adelantado, corregir nombres, unir registros duplicados por errores de tipeo y dar de baja a quien ya no está en la compañía, sin perder su historial.

**Respaldo:** toda la información está en `datos\monitor.db`. Para respaldarla, copia ese archivo con el servidor cerrado.

## Probar sin hardware (modo simulador)

Requiere Python 3.10 o superior.

**Windows (laptop):**
```bat
scripts\iniciar_windows.bat simular
```
**Linux o Raspberry Pi:**
```bash
chmod +x scripts/*.sh
./scripts/iniciar_linux.sh simular
```
Abre `http://localhost:8000`. El simulador repite un guion de 2 minutos: el chaleco 2 supera los 150 BPM, el chaleco 3 sufre una caída a los 20 s, el chaleco 5 deja de transmitir a los 35 s y el chaleco 6 queda sin movimiento entre los 50 y 90 s.

Para ver solo el diseño del panel, sin servidor, abre `static/index.html` con doble clic: entra en **modo demostración** con datos de ejemplo (sin inicio de sesión ni operaciones).

## Usar con el gateway real

1. Conecta el gateway por USB y averigua su puerto:
   ```bash
   python servidor/app.py --listar-puertos
   ```
2. Arranca indicando el puerto, o deja `"puerto_serie": "auto"` en `config.json`, que elige el adaptador USB-serie más probable (CP210x o CH340):
   ```bat
   scripts\iniciar_windows.bat COM4
   ```
   ```bash
   ./scripts/iniciar_linux.sh /dev/ttyUSB0
   ```
3. Cierra el monitor serie del IDE de Arduino: el puerto solo lo puede usar un programa a la vez.

Si el gateway se desconecta, el servidor reintenta cada 2 s, y el panel muestra "Gateway desconectado" hasta que vuelve.

### Formato de las tramas (gateway → servidor)

El gateway envía una línea por lectura, terminada en `\n`, a 115200 baudios. Se aceptan tres formatos:

**Formato actual de la central del grupo** (no hace falta cambiar el firmware)
```
Bombero 3 | FC: 131.0 | Temp: 37.9 | Alerta: 1
```
Códigos de `Alerta`:

| Código | Significado | En el panel |
|---|---|---|
| `0` | Normal | Sin aviso |
| `1` | Caída (caída libre + impacto + quietud posterior) | Aviso crítico "Caída detectada" |
| `2` | Sin movimiento por más de 30 s, sin caída detectada | Aviso crítico "Sin movimiento" |

Las alertas 1 y 2 son críticas: aparece el aviso grande, suena el pitido y hay que reconocerlas en el panel. Si un código desconocido distinto de 0 llega, se trata como caída. `FC: 0` se muestra como "sin lectura de pulso" y `Temp: 0` como temperatura sin dato (sensor desconectado).

**JSON (recomendado)**
```json
{"id":3,"bpm":131,"temp":37.9,"caida":1,"bat":72,"rssi":-61}
```
**CSV**: `id,bpm,temp,caida[,bat[,rssi]]`
```
3,131,37.9,1,72,-61
```

| Campo | Tipo | Obligatorio | Descripción |
|---|---|---|---|
| `id` | entero | sí | ID del nodo o bombero |
| `bpm` | número | sí | Frecuencia cardiaca en latidos por minuto (0 a 260) |
| `temp` | número | sí | Temperatura en °C (vacía, `nan` o `0` = sin dato) |
| `caida` | 0/1/2 | sí | 0 = normal, 1 = caída, 2 = sin movimiento 30 s (en JSON también se acepta como `alerta`) |
| `bat` | entero | no | Batería del nodo en % |
| `rssi` | entero | no | Intensidad de señal en dBm |

Las líneas que no tienen ese formato, como los mensajes de depuración que empiezan con `#`, se ignoran. En `firmware/gateway_ejemplo/` hay un sketch (programa de Arduino) de ejemplo para el núcleo ESP32 de Arduino 3.x.

### Reglas de alerta (`config.json`)

| Estado | Condición |
|---|---|
| Sin señal | No llegan tramas del nodo en `segundos_sin_senal` (5 s) |
| Caída | `caida = 1` en la última trama; aviso crítico que se reconoce en el panel |
| Sin movimiento | `caida = 2` en la última trama; aviso crítico que se reconoce en el panel |
| FC alta / fuera de rango | BPM > `bpm_alto` (150), BPM < `bpm_bajo` (50) o temperatura > `temp_alta` (38.5 °C) |
| Normal | Ninguna de las anteriores |

Al aparecer una caída o una alerta de sin movimiento nueva, el panel emite tres pitidos. Si un mismo bombero pasa de "sin movimiento" a "caída" (o al revés), el aviso vuelve a aparecer aunque ya se hubiera reconocido. En los registros CSV y en la base de datos, la columna `caida` guarda el código 0/1/2. El navegador solo deja sonar audio después de un primer toque o clic en la página.

## Desplegar en la Raspberry Pi 5

1. Copia la carpeta a la Raspberry (con USB, `scp` o `git clone`).
2. Instala el servicio:
   ```bash
   cd monitor-bomberos
   chmod +x scripts/*.sh
   ./scripts/instalar_rpi.sh --kiosko
   ```
   Esto crea el entorno de Python y da permiso al puerto serie (grupo `dialout`). También registra el servicio `monitor-bomberos`, que arranca solo al encender la Raspberry. Con `--kiosko`, además, abre Chromium a pantalla completa con el panel al iniciar sesión.
3. Reinicia la Raspberry la primera vez.

Comandos útiles:
```bash
sudo systemctl status monitor-bomberos      # estado
journalctl -u monitor-bomberos -f           # registros en vivo
sudo systemctl restart monitor-bomberos     # reiniciar tras cambiar config.json
```

Desde otro dispositivo de la misma red (celular o tablet del jefe de turno), abre `http://<IP-de-la-Raspberry>:8000`. El panel se adapta a laptop, tablet y celular.

> En Windows, la primera vez el Firewall preguntará si permite el acceso a Python en redes privadas. Acéptalo si quieres ver el panel desde otros dispositivos.

## Sin internet en campo

El panel funciona sin internet. Solo las fuentes Inter Tight y JetBrains Mono se descargan de Google Fonts; sin conexión se usan las fuentes del sistema. Para tenerlas siempre, descarga los archivos `.woff2` y guárdalos como `static/fonts/InterTight.woff2` y `static/fonts/JetBrainsMono.woff2`.

## Rendimiento

El efecto liquid glass, con su refracción, usa la GPU. Si la Raspberry va lenta, activa el **modo ligero**: el botón del rayo en la barra lateral, o abre `http://localhost:8000/?ligero=1`. La preferencia se recuerda en ese navegador.

## API

Todas las rutas, salvo `/api/login`, requieren haber iniciado sesión. Entre paréntesis, el permiso necesario.

| Método | Ruta | Uso |
|---|---|---|
| POST | `/api/login`, `/api/logout` | Iniciar y cerrar sesión |
| GET | `/api/yo` · POST `/api/yo/clave` | Usuario actual · cambiar mi contraseña |
| GET · WS | `/api/estado` · `/ws` | Estado en vivo (ver) |
| POST | `/api/alertas/{chaleco}/reconocer` y `/deshacer` | Reconocer una caída (reconocer) |
| POST | `/api/operaciones` | Iniciar operación con su equipo (operaciones) |
| GET · POST | `/api/operaciones/activa` · `/api/operaciones/activa/finalizar` | Resumen y fin de la operación en curso |
| GET | `/api/operaciones`, `/api/operaciones/{id}` | Historial y detalle (historial) |
| GET | `/api/operaciones/{id}/serie/{chaleco}` | Serie de FC y temperatura para graficar |
| GET | `/api/operaciones/{id}/exportar.csv` | Todas las lecturas de una operación |
| GET · POST · PUT | `/api/bomberos`, `/api/bomberos/{id}`, `/api/bomberos/{id}/unir` | Lista de bomberos (bomberos) |
| GET · POST · PUT | `/api/usuarios`, `/api/usuarios/{id}`, `/api/usuarios/{id}/restablecer` | Usuarios (usuarios) |
| GET | `/api/docs` | Documentación interactiva |
