"""
Base de datos del Monitor de Bomberos (SQLite, un solo archivo: datos/monitor.db).

Tablas:
  usuarios       personas que entran al panel (con rol y contraseña cifrada)
  sesiones       sesiones abiertas (cookie del navegador)
  bomberos       lista de bomberos de la compañía (quienes llevan los chalecos)
  operaciones    cada intervención, desde que se inicia hasta que se finaliza
  participantes  qué bombero llevó cada chaleco en cada operación
  lecturas       cada dato recibido durante una operación
  eventos        caídas, alertas, pérdidas de señal y acciones de los usuarios
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

ROLES = ("admin", "jefe", "operador", "observador")
NOMBRE_ROL = {"admin": "Administrador", "jefe": "Jefe de brigada", "operador": "Operador", "observador": "Observador"}
PERMISOS = {
    "ver": {"admin", "jefe", "operador", "observador"},
    "reconocer": {"admin", "jefe", "operador"},
    "operaciones": {"admin", "jefe"},
    "bomberos": {"admin", "jefe"},
    "historial": {"admin", "jefe"},
    "usuarios": {"admin"},
}
HORAS_SESION = 12
SEGUNDOS_SIN_SENAL = 5

ESQUEMA = """
CREATE TABLE IF NOT EXISTS usuarios (
    id INTEGER PRIMARY KEY,
    nombre TEXT NOT NULL,
    usuario TEXT NOT NULL UNIQUE COLLATE NOCASE,
    rol TEXT NOT NULL,
    clave TEXT NOT NULL,
    debe_cambiar INTEGER NOT NULL DEFAULT 1,
    activo INTEGER NOT NULL DEFAULT 1,
    creado REAL NOT NULL,
    ultimo_ingreso REAL
);
CREATE TABLE IF NOT EXISTS sesiones (
    token TEXT PRIMARY KEY,
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
    expira REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS bomberos (
    id INTEGER PRIMARY KEY,
    nombre TEXT NOT NULL,
    activo INTEGER NOT NULL DEFAULT 1,
    creado REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS operaciones (
    id INTEGER PRIMARY KEY,
    nombre TEXT NOT NULL,
    lugar TEXT NOT NULL DEFAULT '',
    tipo TEXT NOT NULL DEFAULT 'Otro',
    jefe_id INTEGER REFERENCES usuarios(id),
    inicio REAL NOT NULL,
    fin REAL,
    notas TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS participantes (
    operacion_id INTEGER NOT NULL REFERENCES operaciones(id),
    chaleco INTEGER NOT NULL,
    bombero_id INTEGER NOT NULL REFERENCES bomberos(id),
    PRIMARY KEY (operacion_id, chaleco)
);
CREATE TABLE IF NOT EXISTS lecturas (
    operacion_id INTEGER NOT NULL REFERENCES operaciones(id),
    ts REAL NOT NULL,
    chaleco INTEGER NOT NULL,
    bpm REAL,
    temp REAL,
    caida INTEGER NOT NULL DEFAULT 0,
    bat INTEGER,
    rssi INTEGER
);
CREATE INDEX IF NOT EXISTS lecturas_op ON lecturas(operacion_id, chaleco, ts);
CREATE TABLE IF NOT EXISTS eventos (
    id INTEGER PRIMARY KEY,
    operacion_id INTEGER REFERENCES operaciones(id),
    ts REAL NOT NULL,
    tipo TEXT NOT NULL,
    chaleco INTEGER,
    texto TEXT NOT NULL,
    quien TEXT NOT NULL DEFAULT '',
    usuario_id INTEGER REFERENCES usuarios(id)
);
CREATE INDEX IF NOT EXISTS eventos_op ON eventos(operacion_id, ts);
"""


# ---------------------------------------------------------------------------
# Contraseñas: PBKDF2-SHA256 (incluido en Python, no requiere librerías extra)
# ---------------------------------------------------------------------------

def cifrar_clave(clave: str) -> str:
    sal = secrets.token_bytes(16)
    vueltas = 200_000
    h = hashlib.pbkdf2_hmac("sha256", clave.encode(), sal, vueltas)
    return f"pbkdf2${vueltas}${sal.hex()}${h.hex()}"


def verificar_clave(clave: str, guardada: str) -> bool:
    try:
        _, vueltas, sal, h = guardada.split("$")
        calc = hashlib.pbkdf2_hmac("sha256", clave.encode(), bytes.fromhex(sal), int(vueltas))
        return hmac.compare_digest(calc.hex(), h)
    except (ValueError, TypeError):
        return False


def clave_temporal() -> str:
    palabras = ["brasa", "chispa", "humo", "llama", "rescate", "casco", "sirena", "escala", "hacha", "manga"]
    return f"{secrets.choice(palabras)}-{secrets.randbelow(9000) + 1000}"


def clave_valida(clave: str) -> str | None:
    """Devuelve un mensaje de error si la contraseña nueva no sirve, o None si está bien."""
    if len(clave) < 8:
        return "La contraseña debe tener al menos 8 caracteres."
    if clave.isdigit() or clave.isalpha():
        return "Usa letras y números."
    return None


class BaseDatos:
    def __init__(self, ruta: Path):
        ruta.parent.mkdir(parents=True, exist_ok=True)
        self.con = sqlite3.connect(ruta, check_same_thread=False)
        self.con.row_factory = sqlite3.Row
        self.con.execute("PRAGMA journal_mode=WAL")
        self.con.execute("PRAGMA foreign_keys=ON")
        self.candado = threading.Lock()
        with self.candado:
            self.con.executescript(ESQUEMA)
            self.con.commit()

    # --- utilidades -----------------------------------------------------
    def _uno(self, sql: str, args: tuple = ()) -> dict[str, Any] | None:
        with self.candado:
            f = self.con.execute(sql, args).fetchone()
        return dict(f) if f else None

    def _todos(self, sql: str, args: tuple = ()) -> list[dict[str, Any]]:
        with self.candado:
            return [dict(f) for f in self.con.execute(sql, args).fetchall()]

    def _ejecutar(self, sql: str, args: tuple = ()) -> int:
        with self.candado:
            c = self.con.execute(sql, args)
            self.con.commit()
            return c.lastrowid

    # --- usuarios -------------------------------------------------------
    def asegurar_admin(self) -> str | None:
        """Si no hay usuarios, crea 'admin' con una contraseña temporal y la devuelve."""
        if self._uno("SELECT id FROM usuarios LIMIT 1"):
            return None
        clave = clave_temporal()
        self.crear_usuario("Administrador", "admin", "admin", clave)
        return clave

    def crear_usuario(self, nombre: str, usuario: str, rol: str, clave: str) -> int:
        if rol not in ROLES:
            raise ValueError("Rol desconocido")
        return self._ejecutar(
            "INSERT INTO usuarios (nombre, usuario, rol, clave, debe_cambiar, creado) VALUES (?, ?, ?, ?, 1, ?)",
            (nombre.strip(), usuario.strip().lower(), rol, cifrar_clave(clave), time.time()))

    def usuario_por_nombre(self, usuario: str) -> dict[str, Any] | None:
        return self._uno("SELECT * FROM usuarios WHERE usuario = ?", (usuario.strip().lower(),))

    def usuario(self, uid: int) -> dict[str, Any] | None:
        return self._uno("SELECT * FROM usuarios WHERE id = ?", (uid,))

    def listar_usuarios(self) -> list[dict[str, Any]]:
        return self._todos("SELECT id, nombre, usuario, rol, debe_cambiar, activo, creado, ultimo_ingreso FROM usuarios ORDER BY activo DESC, nombre")

    def actualizar_usuario(self, uid: int, nombre: str | None, rol: str | None, activo: bool | None) -> None:
        u = self.usuario(uid)
        if not u:
            raise KeyError(uid)
        if rol is not None and rol not in ROLES:
            raise ValueError("Rol desconocido")
        nuevo_rol = rol or u["rol"]
        nuevo_activo = u["activo"] if activo is None else int(activo)
        if u["rol"] == "admin" and (nuevo_rol != "admin" or not nuevo_activo):
            otros = self._uno("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'admin' AND activo = 1 AND id != ?", (uid,))
            if not otros["n"]:
                raise ValueError("Debe quedar al menos un administrador activo.")
        self._ejecutar("UPDATE usuarios SET nombre = ?, rol = ?, activo = ? WHERE id = ?",
                       ((nombre or u["nombre"]).strip(), nuevo_rol, nuevo_activo, uid))
        if not nuevo_activo:
            self._ejecutar("DELETE FROM sesiones WHERE usuario_id = ?", (uid,))

    def poner_clave(self, uid: int, clave: str, debe_cambiar: bool) -> None:
        self._ejecutar("UPDATE usuarios SET clave = ?, debe_cambiar = ? WHERE id = ?", (cifrar_clave(clave), int(debe_cambiar), uid))
        if debe_cambiar:
            self._ejecutar("DELETE FROM sesiones WHERE usuario_id = ?", (uid,))

    # --- sesiones -------------------------------------------------------
    def abrir_sesion(self, uid: int) -> tuple[str, float]:
        token = secrets.token_urlsafe(32)
        expira = time.time() + HORAS_SESION * 3600
        self._ejecutar("DELETE FROM sesiones WHERE expira < ?", (time.time(),))
        self._ejecutar("INSERT INTO sesiones (token, usuario_id, expira) VALUES (?, ?, ?)", (token, uid, expira))
        self._ejecutar("UPDATE usuarios SET ultimo_ingreso = ? WHERE id = ?", (time.time(), uid))
        return token, expira

    def usuario_de_sesion(self, token: str | None) -> dict[str, Any] | None:
        if not token:
            return None
        return self._uno(
            "SELECT u.* FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token = ? AND s.expira > ? AND u.activo = 1",
            (token, time.time()))

    def cerrar_sesion(self, token: str) -> None:
        self._ejecutar("DELETE FROM sesiones WHERE token = ?", (token,))

    # --- bomberos -------------------------------------------------------
    def listar_bomberos(self) -> list[dict[str, Any]]:
        return self._todos("""
            SELECT b.id, b.nombre, b.activo, b.creado,
                   COUNT(p.operacion_id) AS operaciones,
                   MAX(o.inicio) AS ultima
            FROM bomberos b
            LEFT JOIN participantes p ON p.bombero_id = b.id
            LEFT JOIN operaciones o ON o.id = p.operacion_id
            GROUP BY b.id ORDER BY b.activo DESC, b.nombre COLLATE NOCASE""")

    def bombero_por_nombre(self, nombre: str) -> dict[str, Any] | None:
        return self._uno("SELECT * FROM bomberos WHERE nombre = ? COLLATE NOCASE", (nombre.strip(),))

    def crear_bombero(self, nombre: str) -> int:
        nombre = " ".join(nombre.split())
        if not nombre:
            raise ValueError("Escribe el nombre del bombero.")
        existente = self.bombero_por_nombre(nombre)
        if existente:
            if not existente["activo"]:
                self._ejecutar("UPDATE bomberos SET activo = 1 WHERE id = ?", (existente["id"],))
            return existente["id"]
        return self._ejecutar("INSERT INTO bomberos (nombre, creado) VALUES (?, ?)", (nombre[:60], time.time()))

    def actualizar_bombero(self, bid: int, nombre: str | None, activo: bool | None) -> None:
        b = self._uno("SELECT * FROM bomberos WHERE id = ?", (bid,))
        if not b:
            raise KeyError(bid)
        if nombre is not None:
            nombre = " ".join(nombre.split())
            if not nombre:
                raise ValueError("El nombre no puede quedar vacío.")
            otro = self.bombero_por_nombre(nombre)
            if otro and otro["id"] != bid:
                raise ValueError(f"Ya existe un bombero llamado {otro['nombre']}. Usa «Unir» para juntarlos.")
        self._ejecutar("UPDATE bomberos SET nombre = ?, activo = ? WHERE id = ?",
                       (nombre or b["nombre"], b["activo"] if activo is None else int(activo), bid))

    def unir_bomberos(self, origen: int, destino: int) -> None:
        """Pasa todo el historial de 'origen' a 'destino' y borra 'origen' (para duplicados)."""
        if origen == destino:
            raise ValueError("Elige dos bomberos distintos.")
        with self.candado:
            cur = self.con.cursor()
            choque = cur.execute("""SELECT 1 FROM participantes a JOIN participantes b ON a.operacion_id = b.operacion_id
                                    WHERE a.bombero_id = ? AND b.bombero_id = ?""", (origen, destino)).fetchone()
            if choque:
                raise ValueError("Ambos participaron en la misma operación con chalecos distintos; no son la misma persona.")
            cur.execute("UPDATE participantes SET bombero_id = ? WHERE bombero_id = ?", (destino, origen))
            cur.execute("DELETE FROM bomberos WHERE id = ?", (origen,))
            self.con.commit()

    # --- operaciones ----------------------------------------------------
    def operacion_activa(self) -> dict[str, Any] | None:
        op = self._uno("""SELECT o.*, u.nombre AS jefe FROM operaciones o LEFT JOIN usuarios u ON u.id = o.jefe_id
                          WHERE o.fin IS NULL ORDER BY o.inicio DESC LIMIT 1""")
        if op:
            op["equipo"] = self.equipo(op["id"])
        return op

    def equipo(self, op_id: int) -> list[dict[str, Any]]:
        return self._todos("""SELECT p.chaleco, b.id AS bombero_id, b.nombre FROM participantes p
                              JOIN bomberos b ON b.id = p.bombero_id WHERE p.operacion_id = ? ORDER BY p.chaleco""", (op_id,))

    def iniciar_operacion(self, nombre: str, lugar: str, tipo: str, jefe_id: int, equipo: list[tuple[int, str]]) -> int:
        if self.operacion_activa():
            raise ValueError("Ya hay una operación en curso. Finalízala antes de iniciar otra.")
        if not nombre.strip():
            raise ValueError("Escribe el nombre de la operación.")
        if not equipo:
            raise ValueError("Marca al menos un chaleco que participe.")
        nombres = [n.strip().lower() for _, n in equipo]
        if len(set(nombres)) != len(nombres):
            raise ValueError("Un mismo bombero no puede llevar dos chalecos.")
        ids = [(ch, self.crear_bombero(n)) for ch, n in equipo]
        op_id = self._ejecutar("INSERT INTO operaciones (nombre, lugar, tipo, jefe_id, inicio) VALUES (?, ?, ?, ?, ?)",
                               (nombre.strip()[:120], lugar.strip()[:160], tipo[:40], jefe_id, time.time()))
        with self.candado:
            self.con.executemany("INSERT INTO participantes (operacion_id, chaleco, bombero_id) VALUES (?, ?, ?)",
                                 [(op_id, ch, bid) for ch, bid in ids])
            self.con.commit()
        return op_id

    def finalizar_operacion(self, op_id: int, notas: str) -> None:
        self._ejecutar("UPDATE operaciones SET fin = ?, notas = ? WHERE id = ? AND fin IS NULL", (time.time(), notas.strip()[:2000], op_id))

    def guardar_lecturas(self, filas: list[tuple]) -> None:
        if not filas:
            return
        with self.candado:
            self.con.executemany("INSERT INTO lecturas (operacion_id, ts, chaleco, bpm, temp, caida, bat, rssi) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", filas)
            self.con.commit()

    def guardar_evento(self, op_id: int | None, ts: float, tipo: str, chaleco: int | None, texto: str, quien: str, usuario_id: int | None = None) -> None:
        self._ejecutar("INSERT INTO eventos (operacion_id, ts, tipo, chaleco, texto, quien, usuario_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
                       (op_id, ts, tipo, chaleco, texto, quien, usuario_id))

    def listar_operaciones(self) -> list[dict[str, Any]]:
        return self._todos("""
            SELECT o.id, o.nombre, o.lugar, o.tipo, o.inicio, o.fin, u.nombre AS jefe,
                   (SELECT COUNT(*) FROM participantes p WHERE p.operacion_id = o.id) AS bomberos,
                   (SELECT COUNT(*) FROM eventos e WHERE e.operacion_id = o.id AND e.tipo = 'caida') AS caidas,
                   (SELECT COUNT(*) FROM eventos e WHERE e.operacion_id = o.id AND e.tipo = 'inmovil') AS inmoviles,
                   (SELECT COUNT(*) FROM eventos e WHERE e.operacion_id = o.id AND e.tipo = 'alerta') AS alertas,
                   (SELECT GROUP_CONCAT(b.nombre, ', ') FROM participantes p JOIN bomberos b ON b.id = p.bombero_id WHERE p.operacion_id = o.id) AS nombres
            FROM operaciones o LEFT JOIN usuarios u ON u.id = o.jefe_id
            ORDER BY o.inicio DESC""")

    def detalle_operacion(self, op_id: int) -> dict[str, Any] | None:
        op = self._uno("""SELECT o.*, u.nombre AS jefe FROM operaciones o LEFT JOIN usuarios u ON u.id = o.jefe_id WHERE o.id = ?""", (op_id,))
        if not op:
            return None
        fin = op["fin"] or time.time()
        op["equipo"] = self.equipo(op_id)
        op["eventos"] = self._todos("SELECT ts, tipo, chaleco, texto, quien FROM eventos WHERE operacion_id = ? ORDER BY ts DESC", (op_id,))
        op["lecturas"] = self._uno("SELECT COUNT(*) AS n FROM lecturas WHERE operacion_id = ?", (op_id,))["n"]
        resumen = []
        for p in op["equipo"]:
            agg = self._uno("""SELECT AVG(CASE WHEN bpm > 0 THEN bpm END) AS fc_prom, MAX(bpm) AS fc_max, MAX(temp) AS temp_max, COUNT(*) AS n
                               FROM lecturas WHERE operacion_id = ? AND chaleco = ?""", (op_id, p["chaleco"]))
            tiempos = [r["ts"] for r in self._todos("SELECT ts FROM lecturas WHERE operacion_id = ? AND chaleco = ? ORDER BY ts", (op_id, p["chaleco"]))]
            sin_senal = 0.0
            previo = op["inicio"]
            for t in tiempos + [fin]:
                if t - previo > SEGUNDOS_SIN_SENAL:
                    sin_senal += t - previo
                previo = t
            conteo = {e["tipo"]: 0 for e in op["eventos"]}
            for e in op["eventos"]:
                if e["chaleco"] == p["chaleco"]:
                    conteo[e["tipo"]] = conteo.get(e["tipo"], 0) + 1
            resumen.append({**p, **agg, "sin_senal_s": round(sin_senal), "caidas": conteo.get("caida", 0), "inmoviles": conteo.get("inmovil", 0), "alertas": conteo.get("alerta", 0)})
        op["resumen"] = resumen
        return op

    def serie(self, op_id: int, chaleco: int, puntos: int = 600) -> list[dict[str, Any]]:
        """Serie de FC y temperatura reducida a ~'puntos' para graficar (promedio por tramo, máximo de FC)."""
        op = self._uno("SELECT inicio, fin FROM operaciones WHERE id = ?", (op_id,))
        if not op:
            return []
        inicio, fin = op["inicio"], op["fin"] or time.time()
        tramo = max((fin - inicio) / puntos, 1.0)
        return self._todos("""
            SELECT CAST((ts - ?) / ? AS INTEGER) AS k, MIN(ts) AS ts,
                   AVG(CASE WHEN bpm > 0 THEN bpm END) AS bpm, MAX(bpm) AS bpm_max, AVG(temp) AS temp
            FROM lecturas WHERE operacion_id = ? AND chaleco = ? GROUP BY k ORDER BY k""", (inicio, tramo, op_id, chaleco))

    def lecturas_csv(self, op_id: int):
        with self.candado:
            filas = self.con.execute("""
                SELECT l.ts, l.chaleco, b.nombre, l.bpm, l.temp, l.caida, l.bat, l.rssi FROM lecturas l
                LEFT JOIN participantes p ON p.operacion_id = l.operacion_id AND p.chaleco = l.chaleco
                LEFT JOIN bomberos b ON b.id = p.bombero_id
                WHERE l.operacion_id = ? ORDER BY l.ts""", (op_id,)).fetchall()
        return filas
