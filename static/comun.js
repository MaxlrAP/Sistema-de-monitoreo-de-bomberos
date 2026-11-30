/* Funciones compartidas por todas las páginas: sesión, navegación según el rol,
   llamadas al servidor y formatos. Se carga antes del script de cada página. */
(() => {
  "use strict";

  const ICONOS = {
    panel: "M4 4h16v16H4z M8.5 16v-4 M12 16V8 M15.5 16v-6",
    historial: "M12 7v5l3 2 M3.5 12a8.5 8.5 0 1 0 2.5-6 M3.5 4v4h4",
    bomberos: "M4 15a8 8 0 0 1 16 0z M2.5 15h19 M12 7V4.5 M9 7.5l-1-2 M15 7.5l1-2 M7 19h10",
    usuarios: "M9 4.5a3.5 3.5 0 1 1 0 7a3.5 3.5 0 1 1 0-7z M2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5 M16 4.5a3.5 3.5 0 0 1 0 7 M18.5 14c1.8.9 3 2.8 3 5",
    pantalla: "M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5",
    ligero: "M13 2L4 14h7l-1 8 9-12h-7z",
    salir: "M15 4h4v16h-4 M10 8l-4 4 4 4 M6 12h10",
  };
  const PAGINAS = [
    { id: "panel", href: "/", etiqueta: "Panel en vivo", permiso: "ver" },
    { id: "historial", href: "/historial.html", etiqueta: "Historial de operaciones", permiso: "historial" },
    { id: "bomberos", href: "/bomberos.html", etiqueta: "Bomberos", permiso: "bomberos" },
    { id: "usuarios", href: "/usuarios.html", etiqueta: "Usuarios", permiso: "usuarios" },
  ];
  const AVATARES = [
    "linear-gradient(140deg,#E7E1F5,#A995D9)", "linear-gradient(140deg,#EEF5C8,#B9D46A)",
    "linear-gradient(140deg,#F5D33B,#F26B1D)", "linear-gradient(140deg,#C8EEF5,#6AB4D4)",
    "linear-gradient(140deg,#D9D4D0,#9A938E)", "linear-gradient(140deg,#FFC2A8,#F26B1D)",
  ];

  const svg = (d, t = 20) => `<svg width="${t}" height="${t}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

  const escapar = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function api(metodo, ruta, cuerpo) {
    const r = await fetch(ruta, {
      method: metodo,
      headers: cuerpo !== undefined ? { "Content-Type": "application/json" } : {},
      body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
      credentials: "same-origin",
    });
    if (r.status === 401 && !ruta.startsWith("/api/login")) { location.href = "/login.html"; throw new Error("Sesión vencida"); }
    let datos = null;
    try { datos = await r.json(); } catch (_) { /* sin cuerpo */ }
    if (!r.ok) throw new Error((datos && datos.detail) || `El servidor respondió ${r.status}`);
    return datos;
  }

  const iniciales = (n) => {
    const p = String(n).replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
    if (/^(Bombero|Chaleco)$/i.test(p[0] || "") && p[1]) return (p[0][0] + p[1]).toUpperCase();
    return ((p[0] || "?")[0] + (p[1] ? p[1][0] : "")).toUpperCase();
  };
  const avatar = (n) => AVATARES[[...String(n)].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATARES.length];

  const fecha = (ts, conHora = false) => {
    const d = new Date(ts * 1000);
    const f = d.toLocaleDateString("es-PE", { day: "numeric", month: "short", year: "numeric" });
    return conHora ? `${f}, ${d.toTimeString().slice(0, 5)}` : f;
  };
  const hora = (ts, seg = false) => new Date(ts * 1000).toTimeString().slice(0, seg ? 8 : 5);
  const duracion = (s) => {
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    if (h) return `${h} h ${String(m).padStart(2, "0")} min`;
    if (m) return `${m} min${x && m < 10 ? ` ${x} s` : ""}`;
    return `${x} s`;
  };
  const reloj = (s) => [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((x) => String(x).padStart(2, "0")).join(":");

  function aviso(texto, tipo = "ok") {
    let caja = document.getElementById("avisos");
    if (!caja) { caja = document.createElement("div"); caja.id = "avisos"; caja.setAttribute("role", "status"); document.body.appendChild(caja); }
    const el = document.createElement("div");
    el.className = `aviso-flotante ${tipo}`;
    el.textContent = texto;
    caja.appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  let usuario = null;
  async function sesion() {
    if (location.protocol === "file:") return null;
    usuario = await api("GET", "/api/yo");
    if (usuario.debe_cambiar) { location.href = "/cambiar-clave.html"; throw new Error("Debe cambiar la contraseña"); }
    return usuario;
  }
  const puede = (permiso) => !!usuario && usuario.permisos.includes(permiso);

  function montarNav(activa) {
    const nav = document.getElementById("nav");
    if (!nav) return;
    const enlaces = PAGINAS.filter((p) => !usuario || puede(p.permiso)).map((p) => `
      <a class="nav-boton${p.id === activa ? " activo" : ""}" href="${p.href}" aria-label="${p.etiqueta}" title="${p.etiqueta}"${p.id === activa ? ' aria-current="page"' : ""}>${svg(ICONOS[p.id])}</a>`).join("");
    nav.innerHTML = `
      <div class="nav-logo" aria-hidden="true"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5c1.3 3.8 5.5 5.6 5.5 10.6a5.5 5.5 0 0 1-11 0c0-2.1 1-3.7 2.2-5 .3 1.9 1.4 3.1 2.8 3.1 0-3.3-.8-6 .5-8.7z"/></svg></div>
      ${enlaces}
      <div class="nav-espacio"></div>
      <button type="button" class="nav-boton" data-comun="pantalla" aria-label="Pantalla completa" title="Pantalla completa">${svg(ICONOS.pantalla)}</button>
      <button type="button" class="nav-boton" data-comun="ligero" aria-label="Modo ligero" title="Modo ligero" aria-pressed="false">${svg(ICONOS.ligero)}</button>
      <button type="button" class="nav-boton" data-comun="salir" aria-label="Cerrar sesión" title="Cerrar sesión">${svg(ICONOS.salir)}</button>`;
    const chip = document.getElementById("usuario-chip");
    if (chip && usuario) {
      chip.innerHTML = `<span class="avatar-chico" style="background:${avatar(usuario.nombre)}">${escapar(iniciales(usuario.nombre))}</span>
        <span><span class="chip-nombre">${escapar(usuario.nombre)}</span><span class="mono suave chip-rol">${escapar(usuario.rol_nombre.toUpperCase())}</span></span>`;
      chip.hidden = false;
    }
    try {
      if ((new URLSearchParams(location.search).get("ligero") ?? localStorage.getItem("ligero")) === "1") {
        document.body.classList.add("ligero");
        nav.querySelector('[data-comun="ligero"]').setAttribute("aria-pressed", "true");
      }
    } catch (_) { /* sin almacenamiento */ }
  }

  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-comun]");
    if (!b) return;
    const accion = b.dataset.comun;
    if (accion === "pantalla") {
      if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.();
    }
    if (accion === "ligero") {
      const on = !document.body.classList.contains("ligero");
      document.body.classList.toggle("ligero", on);
      b.setAttribute("aria-pressed", String(on));
      try { localStorage.setItem("ligero", on ? "1" : "0"); } catch (_) { /* sin almacenamiento */ }
    }
    if (accion === "salir") {
      try { await api("POST", "/api/logout"); } catch (_) { /* igual se sale */ }
      location.href = "/login.html";
    }
  });

  // Cierra cualquier diálogo con un botón [data-cerrar]
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-cerrar]");
    if (b) b.closest("dialog")?.close();
  });

  window.Comun = { api, sesion, puede, montarNav, escapar, iniciales, avatar, fecha, hora, duracion, reloj, aviso, svg, get usuario() { return usuario; } };
})();
