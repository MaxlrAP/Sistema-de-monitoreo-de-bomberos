"""
Monitor de Bomberos: servidor del prototipo.

Lee las tramas que la central ESP32 (receptor ESP-NOW) envía por el puerto
serie, calcula el estado de cada chaleco (normal, FC alta, caída, sin señal),
guarda en la base de datos todo lo que ocurre durante una operación y lo
transmite al panel web por WebSocket. El acceso al panel requiere iniciar sesión.

Uso:
    python servidor/app.py                 # usa config.json (puerto "auto")
    python servidor/app.py --puerto COM4   # laptop con Windows
    python servidor/app.py --simular       # sin hardware, datos de prueba
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import io
import json
import math
import random
import re
import sys
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

sys.path.insert(0, str(Path(__file__).resolve().parent))
from basedatos import NOMBRE_ROL, PERMISOS, ROLES, BaseDatos, clave_temporal, clave_valida, verificar_clave  # noqa: E402

RAIZ = Path(__file__).resolve().parent.parent
ESTATICOS = RAIZ / "static"
DATOS = RAIZ / "datos"
ARCHIVO_CONFIG = RAIZ / "config.json"
COOKIE = "sesion_monitor"
TIPOS_OPERACION = ["Incendio estructural", "Incendio forestal", "Rescate", "Materiales peligrosos", "Otro"]

CONFIG_BASE: dict[str, Any] = {
    "puerto_serie": "auto",
    "baudios": 115200,
    "host": "0.0.0.0",
    "puerto_http": 8000,
    "nodos_esperados": [1, 2, 3, 4, 5, 6],
    "umbrales": {"bpm_alto": 150, "bpm_bajo": 50, "temp_alta": 38.5, "segundos_sin_senal": 5},
    "registro_csv": True,
}


def cargar_config() -> dict[str, Any]:
    cfg = json.loads(json.dumps(CONFIG_BASE))
    if ARCHIVO_CONFIG.exists():
        datos = json.loads(ARCHIVO_CONFIG.read_text(encoding="utf-8"))
        umbrales = {**cfg["umbrales"], **datos.get("umbrales", {})}
        cfg.update(datos)
        cfg["umbrales"] = umbrales
    return cfg


# ---------------------------------------------------------------------------
# Lectura de tramas
# ---------------------------------------------------------------------------

# Formato que imprime la central del grupo:
#   Bombero 3 | FC: 131.0 | Temp: 37.9 | Alerta: 1
FORMATO_CENTRAL = re.compile(
    r"bombero\s*(\d+)\s*\|\s*fc\s*:\s*(-?\d+(?:\.\d+)?)\s*\|\s*temp\s*:\s*(-?\d+(?:\.\d+)?|nan)"
    r"\s*(?:\|\s*alerta\s*:\s*(\d+))?",
    re.IGNORECASE,
)


# Códigos de alerta que envía el nodo del bombero (campo "Alerta" / "caida")
ALERTA_NORMAL = 0
ALERTA_CAIDA = 1    # caída libre + impacto + quietud posterior
ALERTA_INMOVIL = 2  # sin movimiento por más de 30 s (tipo PASS)


def codigo_alerta(valor: Any) -> int:
    """Normaliza el código de alerta a 0, 1 o 2. Un código desconocido distinto de 0 se trata como caída."""
    if valor in (None, ""):
        return ALERTA_NORMAL
    c = int(float(valor))
    if c in (ALERTA_NORMAL, ALERTA_CAIDA, ALERTA_INMOVIL):
        return c
    return ALERTA_CAIDA if c else ALERTA_NORMAL


def temperatura(valor: Any) -> float | None:
    """'nan', vacío o 0 (sensor desconectado en el nodo) se toman como sin dato."""
    if valor is None or str(valor).strip().lower() in ("", "nan"):
        return None
    t = float(valor)
    return None if t == 0 else t


def interpretar_trama(linea: str) -> dict[str, Any] | None:
    """Convierte una línea del gateway en un diccionario.

    Acepta el formato de la central: Bombero 3 | FC: 131.0 | Temp: 37.9 | Alerta: 1
    Alerta: 0 = normal, 1 = caída, 2 = inmóvil 30 s. Las alertas 1 y 2 son críticas
    y hay que reconocerlas en el panel. Temp: 0 se toma como "sin dato".

    Acepta JSON  -> {"id":3,"bpm":131,"temp":37.9,"caida":1,"bat":72,"rssi":-61}
    o CSV        -> 3,131,37.9,1,72,-61   (id,bpm,temp,caida[,bat[,rssi]])
    En ambos, "caida" admite el mismo código 0/1/2 (en JSON también se acepta "alerta").
    Devuelve None si la línea no es una trama válida (p. ej. mensajes de depuración).
    """
    linea = linea.strip()
    if not linea:
        return None
    try:
        m = FORMATO_CENTRAL.search(linea)
        if m:
            trama = {
                "id": int(m.group(1)),
                "bpm": float(m.group(2)),
                "temp": temperatura(m.group(3)),
                "caida": codigo_alerta(m.group(4)),
                "bat": None,
                "rssi": None,
            }
        elif linea.startswith("{"):
            d = json.loads(linea)
            trama = {
                "id": int(d["id"]),
                "bpm": float(d["bpm"] if "bpm" in d else d["fc"]),
                "temp": temperatura(d.get("temp")),
                "caida": codigo_alerta(d.get("caida", d.get("alerta", 0))),
                "bat": int(d["bat"]) if d.get("bat") is not None else None,
                "rssi": int(d["rssi"]) if d.get("rssi") is not None else None,
            }
        else:
            p = [x.strip() for x in linea.replace(";", ",").split(",")]
            if len(p) < 4:
                return None
            trama = {
                "id": int(p[0]),
                "bpm": float(p[1]),
                "temp": temperatura(p[2]),
                "caida": codigo_alerta(p[3]),
                "bat": int(float(p[4])) if len(p) > 4 and p[4] else None,
                "rssi": int(float(p[5])) if len(p) > 5 and p[5] else None,
            }
    except (ValueError, KeyError, TypeError, json.JSONDecodeError):
        return None
    if trama["id"] < 0 or not (0 <= trama["bpm"] <= 260):
        return None
    return trama



# ---------------------------------------------------------------------------
# Estado en vivo
# ---------------------------------------------------------------------------

class Monitor:
    def __init__(self, cfg: dict[str, Any], db: BaseDatos):
        self.cfg = cfg
        self.db = db
        self.u = cfg["umbrales"]
        self.candado = threading.Lock()
        self.nodos: dict[int, dict[str, Any]] = {}
        self.eventos: deque[dict[str, Any]] = deque(maxlen=200)
        self.reconocidas: set[int] = set()
        self.estado_previo: dict[int, str] = {}
        self.inicio_caida: dict[int, float] = {}
        self.inicio_alerta: dict[int, float] = {}
        self.pendientes: list[tuple] = []
        self.conexion = {"estado": "desconectada", "puerto": None, "modo": "serie"}
        self.cambios = asyncio.Event()
        self.bucle: asyncio.AbstractEventLoop | None = None
        self.operacion: dict[str, Any] | None = None
        DATOS.mkdir(exist_ok=True)
        for i in cfg.get("nodos_esperados", []):
            self.nodos[int(i)] = self._nodo_vacio(int(i))
        self.cargar_operacion()

    @staticmethod
    def _nodo_vacio(i: int) -> dict[str, Any]:
        return {"id": i, "bpm": None, "temp": None, "caida": ALERTA_NORMAL, "bat": None, "rssi": None, "ultimo": None}

    # --- operación activa -------------------------------------------------
    def cargar_operacion(self) -> None:
        op = self.db.operacion_activa()
        with self.candado:
            if op:
                op["equipo_map"] = {p["chaleco"]: p for p in op["equipo"]}
            self.operacion = op
            self.estado_previo.clear()
            self.reconocidas.clear()
            self.eventos.clear()
            if op:
                for e in reversed(self.db.detalle_operacion(op["id"])["eventos"][:50]):
                    self.eventos.appendleft(self._evento_vista(e))
        self._avisar()

    def participa(self, i: int) -> bool:
        return self.operacion is None or i in self.operacion["equipo_map"]

    def nombre(self, i: int) -> str:
        if self.operacion and i in self.operacion["equipo_map"]:
            return self.operacion["equipo_map"][i]["nombre"]
        return f"Chaleco {i}"

    # --- datos entrantes -------------------------------------------------
    def recibir(self, trama: dict[str, Any]) -> None:
        ahora = time.time()
        i = trama["id"]
        with self.candado:
            nodo = self.nodos.setdefault(i, self._nodo_vacio(i))
            # Alerta crítica nueva, o cambio de tipo (inmóvil <-> caída): empieza a contar y vuelve a pedir reconocimiento
            if trama["caida"] and trama["caida"] != nodo["caida"]:
                self.inicio_caida[i] = ahora
                self.reconocidas.discard(i)
            if not trama["caida"]:
                self.inicio_caida.pop(i, None)
            nodo.update({k: v for k, v in trama.items() if k != "id"})
            nodo["ultimo"] = ahora
            if self.operacion and i in self.operacion["equipo_map"]:
                self.pendientes.append((self.operacion["id"], ahora, i, trama["bpm"], trama["temp"], int(trama["caida"]), trama["bat"], trama["rssi"]))
        if self.cfg.get("registro_csv"):
            self._registrar_csv(trama, ahora)
        self._avisar()

    def _registrar_csv(self, t: dict[str, Any], ahora: float) -> None:
        archivo = DATOS / f"registro_{datetime.now():%Y%m%d}.csv"
        nuevo = not archivo.exists()
        with archivo.open("a", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            if nuevo:
                w.writerow(["fecha_hora", "chaleco", "bpm", "temp", "caida", "bat", "rssi"])
            w.writerow([datetime.fromtimestamp(ahora).isoformat(timespec="seconds"), t["id"], round(t["bpm"]), t["temp"], int(t["caida"]), t["bat"], t["rssi"]])

    def _avisar(self) -> None:
        if self.bucle:
            self.bucle.call_soon_threadsafe(self.cambios.set)

    # --- lógica de estados ----------------------------------------------
    def _sin_senal(self, n: dict[str, Any], ahora: float) -> bool:
        return n["ultimo"] is None or ahora - n["ultimo"] > self.u["segundos_sin_senal"]

    def _estado(self, n: dict[str, Any], ahora: float) -> str:
        # Las alertas críticas siguen activas aunque el nodo deje de transmitir
        if n["caida"] == ALERTA_INMOVIL:
            return "inmovil"
        if n["caida"]:
            return "caida"
        if self._sin_senal(n, ahora):
            return "sin"
        bpm, temp = n["bpm"] or 0, n["temp"]
        if bpm > self.u["bpm_alto"] or (0 < bpm < self.u["bpm_bajo"]) or (temp is not None and temp > self.u["temp_alta"]):
            return "alerta"
        return "normal"

    def _motivo(self, n: dict[str, Any]) -> str:
        bpm, temp = n["bpm"] or 0, n["temp"]
        if bpm > self.u["bpm_alto"]:
            return f"FC alta, {round(bpm)} BPM"
        if 0 < bpm < self.u["bpm_bajo"]:
            return f"FC baja, {round(bpm)} BPM"
        if temp is not None and temp > self.u["temp_alta"]:
            return f"Temperatura alta, {temp:.1f} °C"
        return "Fuera de rango"

    @staticmethod
    def _evento_vista(e: dict[str, Any]) -> dict[str, Any]:
        return {"tipo": e["tipo"], "id": e.get("chaleco"), "texto": e["texto"], "quien": e["quien"],
                "hora": datetime.fromtimestamp(e["ts"]).strftime("%H:%M:%S"), "ts": e["ts"]}

    def _evento(self, tipo: str, i: int | None, texto: str, ahora: float, quien: str | None = None, usuario_id: int | None = None) -> None:
        """Debe llamarse con self.candado tomado."""
        quien = quien if quien is not None else f"{self.nombre(i)}, chaleco {i}"
        e = {"ts": ahora, "tipo": tipo, "chaleco": i, "texto": texto, "quien": quien}
        self.eventos.appendleft(self._evento_vista(e))
        if self.operacion:
            self.db.guardar_evento(self.operacion["id"], ahora, tipo, i, texto, quien, usuario_id)

    def evaluar(self) -> None:
        """Detecta cambios de estado, genera eventos y guarda las lecturas pendientes."""
        ahora = time.time()
        with self.candado:
            filas, self.pendientes = self.pendientes, []
            for i, n in self.nodos.items():
                if not self.participa(i):
                    continue
                est = self._estado(n, ahora)
                prev = self.estado_previo.get(i)
                if est == "alerta" and i not in self.inicio_alerta:
                    self.inicio_alerta[i] = ahora
                if est != "alerta":
                    self.inicio_alerta.pop(i, None)
                if est != prev:
                    if est == "caida":
                        self._evento("caida", i, "Caída detectada", ahora)
                    elif est == "inmovil":
                        self._evento("inmovil", i, "Sin movimiento por más de 30 s", ahora)
                    elif est == "alerta":
                        self._evento("alerta", i, self._motivo(n), ahora)
                    elif est == "sin" and prev is not None:
                        self._evento("sin", i, "Sin señal", ahora)
                    elif est == "normal" and prev in (None, "sin"):
                        self._evento("conectado", i, "Chaleco conectado", ahora)
                    elif est == "normal":
                        self._evento("normal", i, "Signos normales", ahora)
                    self.estado_previo[i] = est
        self.db.guardar_lecturas(filas)

    # --- acciones del panel ---------------------------------------------
    def reconocer(self, i: int, usuario: dict[str, Any]) -> None:
        with self.candado:
            if i not in self.nodos:
                raise KeyError(i)
            self.reconocidas.add(i)
            que = "Inmovilidad" if self.nodos[i]["caida"] == ALERTA_INMOVIL else "Caída"
            self._evento("reconocida", i, f"{que} reconocida por {usuario['nombre']}", time.time(), usuario_id=usuario["id"])
        self._avisar()

    def deshacer(self, i: int, usuario: dict[str, Any]) -> None:
        with self.candado:
            if i in self.reconocidas:
                self.reconocidas.discard(i)
                self._evento("deshecha", i, f"Reconocimiento deshecho por {usuario['nombre']}", time.time(), usuario_id=usuario["id"])
        self._avisar()

    def iniciar(self, datos: dict[str, Any], usuario: dict[str, Any]) -> int:
        equipo = []
        for f in datos.get("equipo", []):
            nombre = " ".join(str(f.get("nombre", "")).split())
            if not nombre:
                raise ValueError(f"Escribe quién lleva el chaleco {f.get('chaleco')} o desmárcalo.")
            equipo.append((int(f["chaleco"]), nombre))
        tipo = datos.get("tipo") if datos.get("tipo") in TIPOS_OPERACION else "Otro"
        op_id = self.db.iniciar_operacion(str(datos.get("nombre", "")), str(datos.get("lugar", "")), tipo, usuario["id"], equipo)
        self.cargar_operacion()
        with self.candado:
            self._evento("operacion", None, f"Operación iniciada por {usuario['nombre']}", time.time(),
                         quien=f"{len(equipo)} chalecos asignados", usuario_id=usuario["id"])
        self._avisar()
        return op_id

    def finalizar(self, notas: str, usuario: dict[str, Any]) -> int:
        with self.candado:
            if not self.operacion:
                raise ValueError("No hay una operación en curso.")
            op_id = self.operacion["id"]
            filas, self.pendientes = self.pendientes, []
        self.db.guardar_lecturas(filas)
        with self.candado:
            self._evento("operacion", None, f"Operación finalizada por {usuario['nombre']}", time.time(), quien=notas[:80] or "Sin notas", usuario_id=usuario["id"])
        self.db.finalizar_operacion(op_id, notas)
        self.cargar_operacion()
        return op_id

    # --- instantánea para el panel --------------------------------------
    def instantanea(self) -> dict[str, Any]:
        ahora = time.time()
        with self.candado:
            nodos = []
            visibles = sorted(self.operacion["equipo_map"]) if self.operacion else sorted(self.nodos)
            for i in visibles:
                n = self.nodos.get(i) or self._nodo_vacio(i)
                est = self._estado(n, ahora)
                nodos.append({
                    "id": i,
                    "nombre": self.nombre(i),
                    "estado": est,
                    "bpm": None if not n["bpm"] or self._sin_senal(n, ahora) else round(n["bpm"]),
                    "temp": n["temp"],
                    "bat": n["bat"],
                    "rssi": n["rssi"],
                    "hace": None if n["ultimo"] is None else round(ahora - n["ultimo"]),
                    "caida_hace": round(ahora - self.inicio_caida[i]) if i in self.inicio_caida else None,
                    "alerta_hace": round(ahora - self.inicio_alerta[i]) if i in self.inicio_alerta else None,
                    "reconocida": i in self.reconocidas,
                    "motivo": self._motivo(n) if est == "alerta" else None,
                })
            chalecos = [{"chaleco": i, "en_linea": not self._sin_senal(self.nodos[i], ahora), "bat": self.nodos[i]["bat"]} for i in sorted(self.nodos)]
            op = None
            if self.operacion:
                op = {k: self.operacion[k] for k in ("id", "nombre", "lugar", "tipo", "inicio", "jefe")}
                op["duracion"] = round(ahora - self.operacion["inicio"])
                op["equipo"] = [{"chaleco": p["chaleco"], "nombre": p["nombre"]} for p in self.operacion["equipo"]]
            return {
                "tipo": "estado",
                "hora": datetime.fromtimestamp(ahora).isoformat(timespec="seconds"),
                "conexion": dict(self.conexion),
                "umbrales": self.u,
                "operacion": op,
                "chalecos": chalecos,
                "nodos": nodos,
                "eventos": list(self.eventos)[:30],
            }


# ---------------------------------------------------------------------------
# Fuentes de datos: puerto serie real o simulador
# ---------------------------------------------------------------------------

def elegir_puerto(preferido: str) -> str | None:
    from serial.tools import list_ports

    if preferido and preferido.lower() != "auto":
        return preferido
    candidatos = []
    for p in list_ports.comports():
        texto = f"{p.device} {p.description} {p.manufacturer or ''}".lower()
        puntaje = 0
        if any(c in texto for c in ("cp210", "ch340", "ch910", "usb serial", "uart", "esp32", "silicon labs", "wch")):
            puntaje += 2
        if "usb" in texto or "acm" in texto:
            puntaje += 1
        candidatos.append((puntaje, p.device))
    candidatos.sort(reverse=True)
    return candidatos[0][1] if candidatos else None


def hilo_serie(monitor: Monitor, puerto_pref: str, baudios: int, parar: threading.Event) -> None:
    import serial

    while not parar.is_set():
        puerto = elegir_puerto(puerto_pref)
        if not puerto:
            monitor.conexion.update(estado="desconectada", puerto=None)
            monitor._avisar()
            parar.wait(2)
            continue
        try:
            with serial.Serial(puerto, baudios, timeout=1) as s:
                monitor.conexion.update(estado="conectada", puerto=puerto)
                monitor._avisar()
                print(f"[serie] Conectado a {puerto} a {baudios} baudios")
                while not parar.is_set():
                    crudo = s.readline()
                    if not crudo:
                        continue
                    trama = interpretar_trama(crudo.decode("utf-8", errors="ignore"))
                    if trama:
                        monitor.recibir(trama)
        except Exception as e:  # puerto ocupado, cable desconectado, etc.
            print(f"[serie] {puerto}: {e}. Reintento en 2 s")
            monitor.conexion.update(estado="desconectada", puerto=puerto)
            monitor._avisar()
            parar.wait(2)


def hilo_simulador(monitor: Monitor, parar: threading.Event) -> None:
    """Genera datos parecidos a los de la central para probar sin hardware.

    Guion (se repite cada 120 s): el chaleco 2 sube su FC sobre 150 BPM, el
    chaleco 3 cae a los 20 s, el chaleco 5 deja de transmitir a los 35 s y el
    chaleco 6 queda inmóvil entre los 50 y 90 s.
    """
    monitor.conexion.update(estado="conectada", puerto="SIMULADOR", modo="simulador")
    base = {1: (110, 37.3), 2: (130, 38.1), 3: (115, 37.8), 4: (95, 37.1), 5: (118, 37.5), 6: (102, 37.2)}
    t0 = time.time()
    while not parar.is_set():
        t = (time.time() - t0) % 120
        for i, (bpm0, temp0) in base.items():
            if i == 5 and 35 < t < 95:
                continue  # sin señal
            bpm = bpm0 + 3 * math.sin(time.time() / 3 + i) + random.uniform(-1.5, 1.5)
            temp = temp0 + 0.05 * math.sin(time.time() / 20 + i)
            caida = ALERTA_NORMAL
            if i == 2:
                bpm = bpm0 + min(t, 60) * 0.5 + random.uniform(-1, 1)
                temp = temp0 + min(t, 60) * 0.009
            if i == 3 and 20 < t < 100:
                caida = ALERTA_CAIDA
                bpm = 131 + (25 * math.exp(-(t - 20) / 4)) + random.uniform(-1, 1)
            if i == 6 and 50 < t < 90:
                caida = ALERTA_INMOVIL
            monitor.recibir({"id": i, "bpm": bpm, "temp": round(temp, 1), "caida": caida,
                             "bat": 72 if i == 2 else 80 - i * 3, "rssi": -55 - i * 3})
        parar.wait(1)


# ---------------------------------------------------------------------------
# Aplicación web
# ---------------------------------------------------------------------------

def vista_usuario(u: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": u["id"], "nombre": u["nombre"], "usuario": u["usuario"], "rol": u["rol"], "rol_nombre": NOMBRE_ROL[u["rol"]],
        "debe_cambiar": bool(u["debe_cambiar"]), "permisos": sorted(p for p, roles in PERMISOS.items() if u["rol"] in roles),
    }


def crear_app(monitor: Monitor, db: BaseDatos) -> FastAPI:
    clientes: set[WebSocket] = set()

    async def difundir() -> None:
        while True:
            try:
                await asyncio.wait_for(monitor.cambios.wait(), timeout=1.0)
            except asyncio.TimeoutError:
                pass
            monitor.cambios.clear()
            try:
                await asyncio.to_thread(monitor.evaluar)
            except Exception as e:  # que un error puntual no detenga el panel
                print(f"[evaluar] {e}")
            if clientes:
                msg = json.dumps(monitor.instantanea(), ensure_ascii=False)
                for ws in list(clientes):
                    try:
                        await ws.send_text(msg)
                    except Exception:
                        clientes.discard(ws)
            await asyncio.sleep(0.25)  # máximo 4 envíos por segundo

    @asynccontextmanager
    async def ciclo_de_vida(_app: FastAPI):
        monitor.bucle = asyncio.get_running_loop()
        monitor.cambios = asyncio.Event()
        tarea = asyncio.create_task(difundir())
        yield
        tarea.cancel()

    app = FastAPI(title="Monitor de Bomberos", docs_url="/api/docs", lifespan=ciclo_de_vida)

    # --- sesión y permisos --------------------------------------------------
    def usuario_actual(request: Request) -> dict[str, Any]:
        u = db.usuario_de_sesion(request.cookies.get(COOKIE))
        if not u:
            raise HTTPException(401, "Inicia sesión para continuar.")
        return u

    def requiere(permiso: str):
        def dep(request: Request) -> dict[str, Any]:
            u = usuario_actual(request)
            if u["debe_cambiar"]:
                raise HTTPException(403, "Debes cambiar tu contraseña antes de continuar.")
            if u["rol"] not in PERMISOS[permiso]:
                raise HTTPException(403, "Tu rol no tiene permiso para esta acción.")
            return u
        return dep

    @app.post("/api/login")
    async def login(datos: dict[str, Any], response: Response) -> dict[str, Any]:
        u = db.usuario_por_nombre(str(datos.get("usuario", "")))
        if not u or not u["activo"] or not verificar_clave(str(datos.get("clave", "")), u["clave"]):
            await asyncio.sleep(0.6)  # frena los intentos por fuerza bruta
            raise HTTPException(401, "Usuario o contraseña incorrectos.")
        token, expira = db.abrir_sesion(u["id"])
        mantener = bool(datos.get("mantener", True))
        response.set_cookie(COOKIE, token, httponly=True, samesite="lax", max_age=int(expira - time.time()) if mantener else None)
        return vista_usuario(u)

    @app.post("/api/logout")
    async def logout(request: Request, response: Response) -> dict[str, bool]:
        token = request.cookies.get(COOKIE)
        if token:
            db.cerrar_sesion(token)
        response.delete_cookie(COOKIE)
        return {"ok": True}

    @app.get("/api/yo")
    async def yo(u: dict = Depends(usuario_actual)) -> dict[str, Any]:
        return vista_usuario(u)

    @app.post("/api/yo/clave")
    async def cambiar_clave(datos: dict[str, Any], u: dict = Depends(usuario_actual)) -> dict[str, bool]:
        if not verificar_clave(str(datos.get("actual", "")), u["clave"]):
            raise HTTPException(400, "La contraseña actual no es correcta.")
        nueva = str(datos.get("nueva", ""))
        error = clave_valida(nueva)
        if error:
            raise HTTPException(400, error)
        if verificar_clave(nueva, u["clave"]):
            raise HTTPException(400, "La contraseña nueva debe ser distinta de la actual.")
        db.poner_clave(u["id"], nueva, False)
        return {"ok": True}

    # --- panel en vivo -------------------------------------------------------
    @app.get("/api/estado")
    async def estado(_u: dict = Depends(requiere("ver"))) -> JSONResponse:
        return JSONResponse(monitor.instantanea())

    @app.post("/api/alertas/{chaleco}/reconocer")
    async def reconocer(chaleco: int, u: dict = Depends(requiere("reconocer"))) -> dict[str, bool]:
        try:
            await asyncio.to_thread(monitor.reconocer, chaleco, u)
        except KeyError:
            raise HTTPException(404, "Chaleco desconocido")
        return {"ok": True}

    @app.post("/api/alertas/{chaleco}/deshacer")
    async def deshacer(chaleco: int, u: dict = Depends(requiere("reconocer"))) -> dict[str, bool]:
        await asyncio.to_thread(monitor.deshacer, chaleco, u)
        return {"ok": True}

    @app.websocket("/ws")
    async def ws(socket: WebSocket) -> None:
        u = db.usuario_de_sesion(socket.cookies.get(COOKIE))
        if not u or u["debe_cambiar"]:
            await socket.close(code=4401)
            return
        await socket.accept()
        clientes.add(socket)
        await socket.send_text(json.dumps(monitor.instantanea(), ensure_ascii=False))
        try:
            while True:
                await socket.receive_text()
        except WebSocketDisconnect:
            clientes.discard(socket)

    # --- operaciones -----------------------------------------------------
    @app.post("/api/operaciones")
    async def iniciar(datos: dict[str, Any], u: dict = Depends(requiere("operaciones"))) -> dict[str, Any]:
        try:
            op_id = await asyncio.to_thread(monitor.iniciar, datos, u)
        except (ValueError, KeyError, TypeError) as e:
            raise HTTPException(400, str(e) or "Datos incompletos")
        return {"ok": True, "id": op_id}

    @app.get("/api/operaciones/activa")
    async def activa(_u: dict = Depends(requiere("ver"))) -> Any:
        op = monitor.operacion
        if not op:
            return None
        d = await asyncio.to_thread(db.detalle_operacion, op["id"])
        d.pop("eventos", None)
        return d

    @app.post("/api/operaciones/activa/finalizar")
    async def finalizar(datos: dict[str, Any], u: dict = Depends(requiere("operaciones"))) -> dict[str, Any]:
        try:
            op_id = await asyncio.to_thread(monitor.finalizar, str(datos.get("notas", "")), u)
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"ok": True, "id": op_id}

    @app.get("/api/operaciones")
    async def operaciones(_u: dict = Depends(requiere("historial"))) -> list[dict[str, Any]]:
        return await asyncio.to_thread(db.listar_operaciones)

    @app.get("/api/operaciones/{op_id}")
    async def operacion(op_id: int, _u: dict = Depends(requiere("historial"))) -> dict[str, Any]:
        d = await asyncio.to_thread(db.detalle_operacion, op_id)
        if not d:
            raise HTTPException(404, "Operación no encontrada")
        return d

    @app.get("/api/operaciones/{op_id}/serie/{chaleco}")
    async def serie(op_id: int, chaleco: int, _u: dict = Depends(requiere("historial"))) -> list[dict[str, Any]]:
        return await asyncio.to_thread(db.serie, op_id, chaleco)

    @app.get("/api/operaciones/{op_id}/exportar.csv")
    async def exportar_operacion(op_id: int, _u: dict = Depends(requiere("historial"))) -> StreamingResponse:
        op = db.detalle_operacion(op_id)
        if not op:
            raise HTTPException(404, "Operación no encontrada")
        filas = await asyncio.to_thread(db.lecturas_csv, op_id)
        buf = io.StringIO()
        buf.write("﻿")  # para que Excel reconozca las tildes
        w = csv.writer(buf)
        w.writerow(["fecha_hora", "chaleco", "bombero", "bpm", "temp", "caida", "bat", "rssi"])
        for f in filas:
            w.writerow([datetime.fromtimestamp(f["ts"]).isoformat(timespec="seconds"), f["chaleco"], f["nombre"],
                        None if f["bpm"] is None else round(f["bpm"]), f["temp"], f["caida"], f["bat"], f["rssi"]])
        nombre = re.sub(r"[^a-z0-9]+", "-", op["nombre"].lower()).strip("-")[:40] or "operacion"
        archivo = f"operacion_{op_id}_{nombre}.csv"
        return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv; charset=utf-8",
                                 headers={"Content-Disposition": f'attachment; filename="{archivo}"'})

    @app.get("/api/exportar.csv")
    async def exportar_dia(_u: dict = Depends(requiere("historial"))) -> Any:
        archivo = DATOS / f"registro_{datetime.now():%Y%m%d}.csv"
        if not archivo.exists():
            raise HTTPException(404, "Todavía no hay datos de hoy.")
        return FileResponse(archivo, media_type="text/csv", filename=archivo.name)

    # --- bomberos ----------------------------------------------------------
    @app.get("/api/bomberos")
    async def bomberos(_u: dict = Depends(requiere("ver"))) -> list[dict[str, Any]]:
        return db.listar_bomberos()

    @app.post("/api/bomberos")
    async def nuevo_bombero(datos: dict[str, Any], _u: dict = Depends(requiere("bomberos"))) -> dict[str, Any]:
        try:
            return {"ok": True, "id": db.crear_bombero(str(datos.get("nombre", "")))}
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.put("/api/bomberos/{bid}")
    async def editar_bombero(bid: int, datos: dict[str, Any], _u: dict = Depends(requiere("bomberos"))) -> dict[str, bool]:
        try:
            db.actualizar_bombero(bid, datos.get("nombre"), datos.get("activo"))
        except KeyError:
            raise HTTPException(404, "Bombero no encontrado")
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"ok": True}

    @app.post("/api/bomberos/{bid}/unir")
    async def unir_bombero(bid: int, datos: dict[str, Any], _u: dict = Depends(requiere("bomberos"))) -> dict[str, bool]:
        try:
            db.unir_bomberos(bid, int(datos.get("destino", 0)))
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"ok": True}

    # --- usuarios ----------------------------------------------------------
    @app.get("/api/usuarios")
    async def usuarios(_u: dict = Depends(requiere("usuarios"))) -> list[dict[str, Any]]:
        return [{**u, "rol_nombre": NOMBRE_ROL[u["rol"]]} for u in db.listar_usuarios()]

    @app.post("/api/usuarios")
    async def nuevo_usuario(datos: dict[str, Any], _u: dict = Depends(requiere("usuarios"))) -> dict[str, Any]:
        nombre, usuario, rol = str(datos.get("nombre", "")).strip(), str(datos.get("usuario", "")).strip().lower(), datos.get("rol")
        if not nombre or not re.fullmatch(r"[a-z0-9._-]{3,30}", usuario):
            raise HTTPException(400, "Escribe el nombre y un usuario de 3 a 30 letras o números, sin espacios.")
        if rol not in ROLES:
            raise HTTPException(400, "Elige un rol.")
        if db.usuario_por_nombre(usuario):
            raise HTTPException(400, f"El usuario «{usuario}» ya existe.")
        clave = clave_temporal()
        uid = db.crear_usuario(nombre, usuario, rol, clave)
        return {"ok": True, "id": uid, "clave_temporal": clave}

    @app.put("/api/usuarios/{uid}")
    async def editar_usuario(uid: int, datos: dict[str, Any], yo_: dict = Depends(requiere("usuarios"))) -> dict[str, bool]:
        try:
            db.actualizar_usuario(uid, datos.get("nombre"), datos.get("rol"), datos.get("activo"))
        except KeyError:
            raise HTTPException(404, "Usuario no encontrado")
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"ok": True}

    @app.post("/api/usuarios/{uid}/restablecer")
    async def restablecer(uid: int, _u: dict = Depends(requiere("usuarios"))) -> dict[str, Any]:
        if not db.usuario(uid):
            raise HTTPException(404, "Usuario no encontrado")
        clave = clave_temporal()
        db.poner_clave(uid, clave, True)
        return {"ok": True, "clave_temporal": clave}

    # --- páginas -------------------------------------------------------------
    PAGINAS = {
        "/": ("index.html", "ver"),
        "/index.html": ("index.html", "ver"),
        "/historial.html": ("historial.html", "historial"),
        "/operacion.html": ("operacion.html", "historial"),
        "/bomberos.html": ("bomberos.html", "bomberos"),
        "/usuarios.html": ("usuarios.html", "usuarios"),
    }

    def pagina(ruta: str):
        archivo, permiso = PAGINAS[ruta]

        async def servir(request: Request) -> Any:
            u = db.usuario_de_sesion(request.cookies.get(COOKIE))
            if not u:
                return RedirectResponse("/login.html")
            if u["debe_cambiar"]:
                return RedirectResponse("/cambiar-clave.html")
            if u["rol"] not in PERMISOS[permiso]:
                return RedirectResponse("/")
            return FileResponse(ESTATICOS / archivo, headers={"Cache-Control": "no-store"})
        return servir

    for ruta in PAGINAS:
        app.add_api_route(ruta, pagina(ruta), methods=["GET"], include_in_schema=False)

    @app.get("/login.html", include_in_schema=False)
    async def pagina_login(request: Request) -> Any:
        if db.usuario_de_sesion(request.cookies.get(COOKIE)):
            return RedirectResponse("/")
        return FileResponse(ESTATICOS / "login.html", headers={"Cache-Control": "no-store"})

    @app.get("/cambiar-clave.html", include_in_schema=False)
    async def pagina_clave(request: Request) -> Any:
        if not db.usuario_de_sesion(request.cookies.get(COOKIE)):
            return RedirectResponse("/login.html")
        return FileResponse(ESTATICOS / "cambiar-clave.html", headers={"Cache-Control": "no-store"})

    app.mount("/", StaticFiles(directory=ESTATICOS), name="static")
    return app


def main() -> None:
    cfg = cargar_config()
    ap = argparse.ArgumentParser(description="Servidor del Monitor de Bomberos")
    ap.add_argument("--puerto", default=cfg["puerto_serie"], help='COM4, /dev/ttyUSB0 o "auto"')
    ap.add_argument("--baudios", type=int, default=cfg["baudios"])
    ap.add_argument("--host", default=cfg["host"])
    ap.add_argument("--http", type=int, default=cfg["puerto_http"], help="puerto del panel web")
    ap.add_argument("--simular", action="store_true", help="usar datos simulados en lugar de la central")
    ap.add_argument("--listar-puertos", action="store_true", help="muestra los puertos serie y sale")
    ap.add_argument("--abrir", action="store_true", help="abre el panel en el navegador cuando el servidor esté listo")
    ap.add_argument("--restablecer-admin", action="store_true", help="genera una contraseña temporal nueva para el usuario admin")
    args = ap.parse_args()

    if args.listar_puertos:
        from serial.tools import list_ports
        for p in list_ports.comports():
            print(f"{p.device:15} {p.description}")
        return

    db = BaseDatos(DATOS / "monitor.db")
    clave_admin = db.asegurar_admin()
    if args.restablecer_admin:
        admin = db.usuario_por_nombre("admin")
        if admin:
            clave_admin = clave_temporal()
            db.poner_clave(admin["id"], clave_admin, True)
            db.actualizar_usuario(admin["id"], None, "admin", True)
    if clave_admin:
        aviso = (f"Primer acceso: usuario «admin», contraseña temporal «{clave_admin}». "
                 "Te pedirá cambiarla al ingresar.")
        (DATOS / "primer_acceso.txt").write_text(aviso + "\nBorra este archivo después de cambiar la contraseña.\n", encoding="utf-8")
        print("=" * 72 + "\n" + aviso + "\n(También quedó escrita en datos\\primer_acceso.txt)\n" + "=" * 72)

    monitor = Monitor(cfg, db)
    parar = threading.Event()
    if args.simular:
        hilo = threading.Thread(target=hilo_simulador, args=(monitor, parar), daemon=True)
    else:
        hilo = threading.Thread(target=hilo_serie, args=(monitor, args.puerto, args.baudios, parar), daemon=True)
    hilo.start()

    print(f"Panel en http://localhost:{args.http}  (en la red: http://<IP-de-este-equipo>:{args.http})")
    print("Deja esta ventana abierta mientras uses el panel. Ctrl + C para detener.")
    if args.abrir:
        import webbrowser
        threading.Timer(2.0, webbrowser.open, args=(f"http://localhost:{args.http}",)).start()
    try:
        uvicorn.run(crear_app(monitor, db), host=args.host, port=args.http, log_level="warning")
    finally:
        parar.set()


if __name__ == "__main__":
    main()
