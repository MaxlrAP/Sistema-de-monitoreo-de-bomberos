/* Monitor de Bomberos: lógica del panel.
   Recibe el estado del servidor por WebSocket (/ws) y dibuja un ECG simulado
   a partir del BPM real de cada bombero. Si se abre sin servidor (file://),
   entra en modo demostración con datos de ejemplo. */
(() => {
  "use strict";

  const $ = (sel, raiz = document) => raiz.querySelector(sel);
  const AVATARES = [
    "linear-gradient(140deg,#E7E1F5,#A995D9)", "linear-gradient(140deg,#EEF5C8,#B9D46A)",
    "linear-gradient(140deg,#F5D33B,#F26B1D)", "linear-gradient(140deg,#C8EEF5,#6AB4D4)",
    "linear-gradient(140deg,#D9D4D0,#9A938E)", "linear-gradient(140deg,#FFC2A8,#F26B1D)",
  ];
  const ESTILO = {
    normal: { texto: "Normal", clase: "", punto: "#D8F28A", linea: "#E9F7C2" },
    alerta: { texto: "FC alta", clase: "alerta-fc", punto: "#7A4A00", linea: "#F5D33B" },
    caida: { texto: "Caída", clase: "caida", punto: "#F26B1D", linea: "#FFFFFF" },
    inmovil: { texto: "Inmóvil", clase: "caida", punto: "#F26B1D", linea: "#FFFFFF" },
    sin: { texto: "Sin señal", clase: "sin", punto: "#A9A4A1", linea: "rgba(255,255,255,0.4)" },
  };
  const COLOR_EVENTO = { caida: "#F26B1D", inmovil: "#F26B1D", alerta: "#F5D33B", sin: "#A9A4A1", conectado: "#D8F28A", normal: "#D8F28A", reconocida: "#FFFFFF" };
  // Alertas críticas: caída (1) e inmóvil 30 s (2). Ambas muestran el aviso grande y hay que reconocerlas.
  const critico = (n) => n.estado === "caida" || n.estado === "inmovil";
  const estado = {
    datos: null,
    seleccion: null,
    seleccionManual: false,
    ventana: 6,
    tarjetas: new Map(),
    caidasVistas: new Set(),
    demo: location.protocol === "file:" || new URLSearchParams(location.search).has("demo"),
  };

  // ---------------------------------------------------------------- ECG
  // minS ensancha las ondas cuando hay pocos puntos por latido, para que todos los QRS se vean iguales.
  function latido(p, minS = 0) {
    const g = (m, s) => { s = Math.max(s, minS); return Math.exp(-((p - m) * (p - m)) / (2 * s * s)); };
    return 0.12 * g(0.15, 0.025) - 0.12 * g(0.27, 0.008) + 1.0 * g(0.30, 0.010) - 0.25 * g(0.33, 0.010) + 0.30 * g(0.55, 0.040);
  }
  // Fase acumulada por nodo para que un cambio de BPM no haga "saltar" la onda.
  const fases = new Map();
  function avanzarFases(dt) {
    if (!estado.datos) return;
    for (const n of estado.datos.nodos) {
      const f = fases.get(n.id) || { fase: Math.random(), historia: [] };
      const bpm = n.bpm || 0;
      if (bpm > 0) f.fase += (dt * bpm) / 60;
      f.historia.push({ t: performance.now() / 1000, fase: f.fase, bpm });
      while (f.historia.length && f.historia[0].t < performance.now() / 1000 - 11) f.historia.shift();
      fases.set(n.id, f);
    }
  }
  function faseEn(id, t) {
    const f = fases.get(id);
    if (!f || !f.historia.length) return null;
    const h = f.historia;
    let i = h.length - 1;
    while (i > 0 && h[i].t > t) i--;
    const a = h[i];
    if (a.bpm <= 0) return null;
    return a.fase + ((t - a.t) * a.bpm) / 60;
  }
  function trazo(id, ancho, base, amp, ventana, paso) {
    const ahora = performance.now() / 1000;
    const pts = [];
    const dt = (ventana * paso) / ancho;
    for (let x = 0; x <= ancho; x += paso) {
      const t = ahora - ventana + (x / ancho) * ventana;
      const fase = faseEn(id, t);
      const bpm = (estado.datos?.nodos.find((n) => n.id === id)?.bpm) || 0;
      const y = fase == null ? base : base - amp * latido(((fase % 1) + 1) % 1, (0.7 * dt * bpm) / 60);
      pts.push(x + "," + y.toFixed(1));
    }
    return pts.join(" ");
  }

  let ultimoCuadro = 0;
  function animar(ahora) {
    const dt = ultimoCuadro ? Math.min((ahora - ultimoCuadro) / 1000, 0.25) : 0;
    ultimoCuadro = ahora;
    avanzarFases(dt);
    if (estado.datos) {
      for (const [id, el] of estado.tarjetas) el.ecg.setAttribute("points", trazo(id, 300, 50, 40, 3, 3));
      if (estado.seleccion != null) $("#detalle-ecg").setAttribute("points", trazo(estado.seleccion, 600, 140, 110, estado.ventana, 1.5));
      const alerta = $("#alerta");
      if (!alerta.hidden && alerta.dataset.id) $("#alerta-ecg").setAttribute("points", trazo(Number(alerta.dataset.id), 300, 60, 50, 3, 3));
    }
    requestAnimationFrame(animar);
  }

  // ---------------------------------------------------------------- Render
  const textoSeg = (s) => (s == null ? "--" : s < 60 ? `hace ${s} s` : `hace ${Math.floor(s / 60)} min`);
  const fmtTemp = (t) => (t == null ? "-- °C" : `${Number(t).toFixed(1)} °C`);
  const iniciales = (n) => {
    const p = n.replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
    if (/^Bombero$/i.test(p[0] || "") && p[1]) return "B" + p[1];
    return ((p[0] || "?")[0] + (p[1] ? p[1][0] : "")).toUpperCase();
  };

  function notaDe(n) {
    if (n.estado === "sin") return n.hace == null ? "Esperando la primera trama" : "Revisa batería o alcance";
    if (n.estado === "caida") return n.reconocida ? "Caída reconocida, en seguimiento" : `Caída hace ${n.caida_hace ?? 0} s, inmóvil tras el impacto`;
    if (n.estado === "inmovil") return n.reconocida ? "Inmovilidad reconocida, en seguimiento" : `Sin movimiento, alerta desde hace ${n.caida_hace ?? 0} s`;
    if (n.estado === "alerta") return n.alerta_hace != null ? `${n.motivo} desde hace ${n.alerta_hace} s` : n.motivo;
    if (!n.bpm) return "Sensor sin lectura de pulso";
    return "Signos estables";
  }

  function crearTarjeta(n, indice) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tarjeta";
    b.innerHTML = `
      <span class="t-fila">
        <span class="t-quien">
          <span class="t-avatar"></span>
          <span style="min-width:0">
            <span class="t-nombre"></span>
            <span class="t-id mono"></span>
          </span>
        </span>
        <span class="chip"><span class="punto"></span><span class="chip-texto"></span></span>
      </span>
      <svg class="t-ecg" viewBox="0 0 300 70" preserveAspectRatio="none" aria-hidden="true"><polyline points=""/></svg>
      <span class="t-fila" style="align-items:flex-end">
        <span class="t-bpm"><span class="t-bpm-valor">--</span><small> BPM</small></span>
        <span class="pildora oscura chica t-temp">-- °C</span>
      </span>
      <span class="t-nota"></span>`;
    b.querySelector(".t-avatar").style.background = AVATARES[indice % AVATARES.length];
    b.addEventListener("click", () => {
      estado.seleccion = n.id;
      estado.seleccionManual = true;
      render();
    });
    return {
      raiz: b,
      avatar: b.querySelector(".t-avatar"), nombre: b.querySelector(".t-nombre"), id: b.querySelector(".t-id"),
      chip: b.querySelector(".chip"), chipPunto: b.querySelector(".chip .punto"), chipTexto: b.querySelector(".chip-texto"),
      ecg: b.querySelector("polyline"), bpm: b.querySelector(".t-bpm-valor"), temp: b.querySelector(".t-temp"), nota: b.querySelector(".t-nota"),
    };
  }

  function render() {
    const d = estado.datos;
    if (!d) return;
    const nodos = d.nodos;

    renderOperacion();

    // Conexión
    const c = d.conexion || {};
    const conectada = c.estado === "conectada" && estado.socketVivo !== false;
    $("#conexion-punto").style.background = conectada ? "#D8F28A" : "#F26B1D";
    $("#conexion-punto").style.boxShadow = conectada ? "0 0 8px #D8F28A" : "0 0 8px #F26B1D";
    $("#conexion-texto").textContent = estado.socketVivo === false ? "Sin conexión con el servidor" : conectada ? (c.modo === "simulador" ? "Simulador activo" : "Central conectada") : "Gateway desconectado";
    $("#conexion-puerto").textContent = c.puerto && c.puerto !== "SIMULADOR" ? c.puerto : "";

    // Selección por defecto: primera caída, luego primera alerta, luego el primero.
    if (estado.seleccion == null || !nodos.some((n) => n.id === estado.seleccion) || !estado.seleccionManual) {
      const prioridad = nodos.find((n) => n.estado === "caida" && !n.reconocida) || nodos.find((n) => n.estado === "inmovil" && !n.reconocida) || nodos.find((n) => n.estado === "alerta") || nodos[0];
      if (prioridad) estado.seleccion = prioridad.id;
    }

    // Alerta crítica (caída o sin movimiento). La caída va primero.
    const caidas = nodos.filter((n) => critico(n) && !n.reconocida).sort((a, b) => (a.estado === "caida" ? 0 : 1) - (b.estado === "caida" ? 0 : 1));
    const reconocidas = nodos.filter((n) => critico(n) && n.reconocida);
    const alerta = $("#alerta");
    if (caidas.length) {
      const n = caidas[0];
      const nCaidas = caidas.filter((x) => x.estado === "caida").length;
      const nInmoviles = caidas.length - nCaidas;
      const cuenta = [nCaidas ? `${nCaidas} ${nCaidas === 1 ? "CAÍDA" : "CAÍDAS"}` : "", nInmoviles ? `${nInmoviles} SIN MOVIMIENTO` : ""].filter(Boolean).join(" · ");
      alerta.hidden = false;
      alerta.dataset.id = n.id;
      $("#alerta-meta").textContent = `ALERTA ACTIVA · HACE ${n.caida_hace ?? 0} S` + (caidas.length > 1 ? ` · ${cuenta}` : "");
      if (n.estado === "inmovil") {
        $("#alerta-titulo").textContent = `Sin movimiento: ${n.nombre}`;
        $("#alerta-detalle").textContent = n.bpm ? "Más de 30 s sin moverse, sin caída detectada. Pulso presente." : "Más de 30 s sin moverse, sin caída detectada.";
      } else {
        $("#alerta-titulo").textContent = `Caída detectada: ${n.nombre}`;
        $("#alerta-detalle").textContent = n.bpm ? "Sin movimiento desde el impacto. Pulso presente." : "Sin movimiento desde el impacto.";
      }
      $("#alerta-bpm").textContent = n.bpm ?? "--";
      $("#alerta-ecg-svg").setAttribute("aria-label", n.bpm ? `ECG simulado de ${n.nombre} a ${n.bpm} latidos por minuto` : `Sin señal de ECG de ${n.nombre}`);
      for (const id of caidas.map((x) => x.id)) {
        if (!estado.caidasVistas.has(id)) { estado.caidasVistas.add(id); pitido(); }
      }
    } else {
      alerta.hidden = true;
      delete alerta.dataset.id;
    }
    for (const id of [...estado.caidasVistas]) if (!caidas.some((n) => n.id === id)) estado.caidasVistas.delete(id);
    const aviso = $("#aviso");
    if (!caidas.length && reconocidas.length) {
      aviso.hidden = false;
      aviso.dataset.id = reconocidas[0].id;
      $("#aviso-texto").textContent = reconocidas[0].estado === "inmovil"
        ? `Inmovilidad de ${reconocidas[0].nombre} reconocida. Sigue en seguimiento.`
        : `Caída de ${reconocidas[0].nombre} reconocida. Sigue en seguimiento.`;
    } else {
      aviso.hidden = true;
    }

    // Resumen
    const total = nodos.length;
    const transmiten = nodos.filter((n) => n.estado !== "sin").length;
    const fuera = nodos.filter((n) => n.estado === "alerta").length;
    const sin = total - transmiten;
    const cifras = [
      { v: transmiten, extra: ` /${total}`, et: "TRANSMITIENDO", color: "#D8F28A", pct: total ? transmiten / total : 0 },
      { v: caidas.length, extra: "", et: "ALERTAS CRÍTICAS", color: "#F26B1D", pct: total ? caidas.length / total : 0 },
      { v: fuera, extra: "", et: "FUERA DE RANGO", color: "#F5D33B", pct: total ? fuera / total : 0 },
      { v: sin, extra: "", et: "SIN SEÑAL", color: "#A9A4A1", pct: total ? sin / total : 0 },
    ];
    $("#resumen").innerHTML = cifras.map((x) => `
      <div>
        <p class="cifra">${x.v}<small>${x.extra}</small></p>
        <p class="cifra-etiqueta mono"><i style="background:${x.color}"></i>${x.et}</p>
        <div class="barra"><div style="width:${Math.round(x.pct * 100)}%;background:${x.color}"></div></div>
      </div>`).join("");

    // Tarjetas (se actualizan en su lugar para no perder el foco del teclado)
    const cont = $("#tarjetas");
    nodos.forEach((n, i) => {
      let t = estado.tarjetas.get(n.id);
      if (!t) {
        t = crearTarjeta(n, i);
        estado.tarjetas.set(n.id, t);
        cont.appendChild(t.raiz);
      }
      const st = ESTILO[n.estado] || ESTILO.normal;
      const clase = critico(n) && n.reconocida ? "" : st.clase;
      t.raiz.className = "tarjeta" + (clase ? " " + clase : "");
      t.raiz.setAttribute("aria-pressed", String(n.id === estado.seleccion));
      t.raiz.setAttribute("aria-label", `${n.nombre}, ID ${n.id}, ${st.texto}${n.bpm ? `, ${n.bpm} latidos por minuto` : ", sin señal"}`);
      t.avatar.textContent = iniciales(n.nombre);
      t.nombre.textContent = n.nombre;
      t.id.textContent = `CHALECO ${n.id}${n.hace == null ? " · SIN DATOS" : n.hace <= 2 ? "" : " · " + textoSeg(n.hace).toUpperCase()}`;
      t.chip.className = "chip" + (clase ? " " + clase : "");
      t.chipPunto.style.background = st.punto;
      t.chipTexto.textContent = critico(n) && n.reconocida ? "Reconocida" : st.texto;
      t.ecg.style.stroke = st.linea;
      t.ecg.parentNode.style.filter = n.estado === "sin" ? "none" : `drop-shadow(0 0 4px ${critico(n) ?"rgba(255,160,110,0.95)" : n.estado === "alerta" ? "rgba(245,211,59,0.6)" : "rgba(216,242,138,0.45)"})`;
      t.bpm.textContent = n.bpm ?? "--";
      t.temp.textContent = fmtTemp(n.temp);
      t.nota.textContent = notaDe(n);
    });
    for (const [id, t] of estado.tarjetas) {
      if (!nodos.some((n) => n.id === id)) { t.raiz.remove(); estado.tarjetas.delete(id); }
    }

    // Detalle
    const s = nodos.find((n) => n.id === estado.seleccion);
    if (s) {
      const st = ESTILO[s.estado] || ESTILO.normal;
      $("#detalle-meta").textContent = `ECG SIMULADO · CHALECO ${s.id}`;
      $("#detalle-nombre").textContent = s.nombre;
      $("#detalle-bpm").textContent = s.bpm ?? "--";
      $("#detalle-temp").textContent = fmtTemp(s.temp);
      $("#detalle-latidos").textContent = s.bpm ? `${Math.round((s.bpm * estado.ventana) / 60)} LATIDOS EN ${estado.ventana} S` : "SIN SEÑAL";
      $("#detalle-bat").textContent = s.bat == null ? "--" : `${s.bat} %`;
      $("#detalle-rssi").textContent = s.rssi == null ? "--" : `${s.rssi} dBm`;
      $("#detalle-hace").textContent = s.hace == null ? "--" : textoSeg(s.hace);
      const ecg = $("#detalle-ecg");
      ecg.style.stroke = st.linea;
      ecg.parentNode.style.filter = s.estado === "sin" ? "none" : `drop-shadow(0 0 8px ${critico(s) ?"rgba(255,160,110,0.9)" : s.estado === "alerta" ? "rgba(245,211,59,0.6)" : "rgba(216,242,138,0.45)"})`;
      $("#detalle-ecg-svg").setAttribute("aria-label", s.bpm ? `ECG simulado de ${s.nombre} a ${s.bpm} latidos por minuto, ventana de ${estado.ventana} segundos` : `Sin señal de ECG de ${s.nombre}`);
    }

    // Eventos
    const lista = $("#lista-eventos");
    if (!d.eventos.length) {
      lista.innerHTML = '<li class="vacio">Sin eventos todavía.</li>';
    } else {
      lista.innerHTML = d.eventos.map((e) => `
        <li>
          <span class="punto" style="background:${COLOR_EVENTO[e.tipo] || "#FFFFFF"};color:${COLOR_EVENTO[e.tipo] || "#FFFFFF"}"></span>
          <div class="ev-texto"><p>${escapar(e.texto)}</p><p>${escapar(e.quien)}</p></div>
          <span class="mono suave">${e.hora}</span>
        </li>`).join("");
    }
  }

  function escapar(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ---------------------------------------------------------------- Sonido de alerta
  let audio = null;
  document.addEventListener("pointerdown", () => {
    if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) { /* sin audio */ } }
  }, { once: true });
  function pitido() {
    if (!audio) return;
    const t = audio.currentTime;
    [0, 0.25, 0.5].forEach((d) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(0.25, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.18);
      o.connect(g).connect(audio.destination);
      o.start(t + d);
      o.stop(t + d + 0.2);
    });
  }

  // ---------------------------------------------------------------- Servidor
  async function api(metodo, ruta, cuerpo) {
    if (estado.demo) return demoAccion(metodo, ruta, cuerpo);
    return Comun.api(metodo, ruta, cuerpo);
  }

  function conectar() {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    let espera = 1000;
    ws.onopen = () => { estado.socketVivo = true; espera = 1000; };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.tipo === "estado") { estado.datos = msg; estado.recibido = Date.now(); render(); }
    };
    ws.onclose = (ev) => {
      if (ev.code === 4401) { location.href = "/login.html"; return; }
      estado.socketVivo = false;
      render();
      setTimeout(conectar, Math.min(espera *= 2, 8000));
    };
    ws.onerror = () => ws.close();
  }

  // ---------------------------------------------------------------- Modo demostración
  const demo = { t0: Date.now() - 20000, reconocidas: new Set(), nombres: { 1: "J. Pérez", 2: "L. Rojas", 3: "A. Torres", 5: "M. Quispe", 6: "R. Huamán" }, eventos: [] };
  function demoTick() {
    const t = ((Date.now() - demo.t0) / 1000) % 120;
    const hora = (s) => new Date(Date.now() - s * 1000).toTimeString().slice(0, 8);
    const base = { 1: 112, 2: 132, 3: 116, 4: 96, 5: 118, 6: 104 };
    const nodos = Object.keys(base).map(Number).map((id) => {
      let bpm = base[id] + Math.round(2 * Math.sin(Date.now() / 3000 + id));
      let est = "normal", caida_hace = null, alerta_hace = null, motivo = null;
      if (id === 2) { bpm = Math.round(132 + Math.min(t, 60) * 0.45); if (bpm > 150) { est = "alerta"; motivo = `FC alta, ${bpm} BPM`; alerta_hace = Math.round(t - 40); } }
      if (id === 3 && t > 12) { est = "caida"; caida_hace = Math.round(t - 12); bpm = 131; }
      if (id === 5 && t > 30 && t < 100) { est = "sin"; bpm = null; }
      if (id === 6 && t > 50 && t < 90) { est = "inmovil"; caida_hace = Math.round(t - 50); }
      return {
        id, nombre: demo.nombres[id] || `Bombero ${id}`, tiene_nombre: !!demo.nombres[id], estado: est, bpm,
        temp: est === "sin" ? 37.6 : id === 2 ? 38.6 : 37 + id * 0.15, bat: 80 - id * 3, rssi: -55 - id * 3,
        hace: est === "sin" ? Math.round(t - 30) : 1, caida_hace, alerta_hace, motivo, reconocida: demo.reconocidas.has(id),
      };
    });
    if (!demo.eventos.length) demo.eventos = [
      { tipo: "caida", texto: "Caída detectada", quien: "A. Torres, ID 3", hora: hora(12) },
      { tipo: "sin", texto: "Sin señal", quien: "M. Quispe, ID 5", hora: hora(29) },
      { tipo: "alerta", texto: "FC alta, 158 BPM", quien: "L. Rojas, ID 2", hora: hora(50) },
      { tipo: "conectado", texto: "Equipo conectado", quien: "Bombero 4, ID 4", hora: hora(186) },
    ];
    estado.datos = { tipo: "estado", conexion: { estado: "conectada", puerto: "DEMO", modo: "simulador" }, nodos, eventos: demo.eventos };
    render();
  }
  function demoAccion(metodo, ruta, cuerpo) {
    const m = ruta.match(/alertas\/(\d+)\/(reconocer|deshacer)/);
    if (m) { m[2] === "reconocer" ? demo.reconocidas.add(Number(m[1])) : demo.reconocidas.delete(Number(m[1])); }
    if (ruta === "/api/nombres" && metodo === "PUT") demo.nombres = { ...cuerpo };
    if (ruta === "/api/nombres" && metodo === "GET") return Promise.resolve({ ...demo.nombres });
    setTimeout(demoTick, 0);
    return Promise.resolve({ ok: true });
  }

  // ---------------------------------------------------------------- Interacción
  $("#alerta-boton").addEventListener("click", async (e) => {
    const id = $("#alerta").dataset.id;
    if (!id) return;
    const boton = e.currentTarget;
    boton.disabled = true;
    try { await api("POST", `/api/alertas/${id}/reconocer`); } catch (err) { alert(`No se pudo reconocer la alerta: ${err.message}`); }
    boton.disabled = false;
  });
  $("#aviso-boton").addEventListener("click", async () => {
    const id = $("#aviso").dataset.id;
    if (id) await api("POST", `/api/alertas/${id}/deshacer`).catch(() => {});
  });

  $("#ventanas").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-ventana]");
    if (!b) return;
    estado.ventana = Number(b.dataset.ventana);
    for (const x of $("#ventanas").querySelectorAll("button")) {
      const on = x === b;
      x.classList.toggle("activo", on);
      x.setAttribute("aria-pressed", String(on));
    }
    render();
  });

  // ---------------------------------------------------------------- Operación (iniciar / finalizar)
  const TIPOS = ["Incendio estructural", "Incendio forestal", "Rescate", "Materiales peligrosos", "Otro"];
  let tipoElegido = TIPOS[0];

  function renderOperacion() {
    const caja = $("#operacion");
    const op = estado.datos && estado.datos.operacion;
    if (estado.demo) { caja.hidden = true; return; }
    caja.hidden = false;
    caja.classList.toggle("activa", !!op);
    const puedeOperar = Comun.puede("operaciones");
    if (op) {
      const dur = op.duracion + Math.max(0, Math.round((Date.now() - (estado.recibido || Date.now())) / 1000));
      caja.innerHTML = `<span class="punto pulso" style="background:#FF6B4A;color:#FF6B4A"></span>
        <div style="min-width:0"><p class="mono">OPERACIÓN EN CURSO · ${Comun.reloj(dur)}</p><p class="op-nombre">${escapar(op.nombre)}${op.lugar ? " · " + escapar(op.lugar) : ""}</p></div>
        ${puedeOperar ? '<button type="button" class="boton-blanco" data-op="finalizar">Finalizar operación</button>' : ""}`;
    } else {
      caja.innerHTML = `<span class="punto" style="background:#F5D33B"></span>
        <div style="min-width:0"><p class="mono">SIN OPERACIÓN ACTIVA</p><p class="op-nombre" style="font-weight:500">Los datos en vivo no se están guardando</p></div>
        ${puedeOperar ? '<button type="button" class="boton-blanco" data-op="iniciar">Iniciar operación</button>' : ""}`;
    }
  }
  setInterval(() => { if (estado.datos && estado.datos.operacion) renderOperacion(); }, 1000);

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-op]");
    if (!b) return;
    if (b.dataset.op === "iniciar") abrirIniciar();
    if (b.dataset.op === "finalizar") abrirFinalizar();
  });

  function contarEquipo() {
    const n = $("#op-chalecos").querySelectorAll("input[type=checkbox]:checked").length;
    const total = $("#op-chalecos").querySelectorAll("input[type=checkbox]").length;
    $("#op-conteo").textContent = `${n} de ${total} chalecos participan`;
  }

  async function abrirIniciar() {
    const dlg = $("#dialogo-iniciar");
    $("#error-iniciar").hidden = true;
    $("#op-tipos").innerHTML = TIPOS.map((t) => `<button type="button" aria-pressed="${t === tipoElegido}" data-tipo="${t}">${t}</button>`).join("");
    const chalecos = (estado.datos && estado.datos.chalecos) || [];
    $("#op-chalecos").innerHTML = chalecos.map((c) => `
      <div class="chaleco-fila${c.en_linea ? " on" : ""}" data-chaleco="${c.chaleco}">
        <div><p style="font-size:15px;font-weight:600">Chaleco ${c.chaleco}</p>
          <p class="chaleco-estado mono suave"><span class="punto" style="width:7px;height:7px;background:${c.en_linea ? "#D8F28A" : "#A9A4A1"}"></span>${c.en_linea ? "EN LÍNEA" : "SIN SEÑAL"}${c.bat != null ? " · " + c.bat + " %" : ""}</p></div>
        <input class="entrada" list="lista-bomberos" aria-label="Quién lleva el chaleco ${c.chaleco}" placeholder="Escribe o elige un nombre" maxlength="60" autocomplete="off">
        <label class="interruptor"><input type="checkbox" ${c.en_linea ? "checked" : ""} aria-label="El chaleco ${c.chaleco} participa"><span class="riel"></span><span class="txt">${c.en_linea ? "Participa" : "No se usa"}</span></label>
      </div>`).join("") || '<p class="suave" style="padding:12px">Aún no llega ningún dato de la central. Revisa la conexión del ESP32.</p>';
    contarEquipo();
    try {
      const lista = await api("GET", "/api/bomberos");
      $("#lista-bomberos").innerHTML = lista.filter((b) => b.activo).map((b) => `<option value="${escapar(b.nombre)}"></option>`).join("");
    } catch (_) { /* sin sugerencias */ }
    dlg.showModal();
    $("#op-nombre").focus();
  }

  $("#op-tipos").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tipo]");
    if (!b) return;
    tipoElegido = b.dataset.tipo;
    for (const x of $("#op-tipos").children) x.setAttribute("aria-pressed", String(x === b));
  });
  $("#op-chalecos").addEventListener("change", (e) => {
    if (e.target.type !== "checkbox") return;
    const fila = e.target.closest(".chaleco-fila");
    fila.classList.toggle("on", e.target.checked);
    fila.querySelector(".txt").textContent = e.target.checked ? "Participa" : "No se usa";
    contarEquipo();
  });
  $("#op-chalecos").addEventListener("input", (e) => {
    if (e.target.classList.contains("entrada") && e.target.value.trim()) {
      const fila = e.target.closest(".chaleco-fila");
      const chk = fila.querySelector("input[type=checkbox]");
      if (!chk.checked) { chk.checked = true; chk.dispatchEvent(new Event("change", { bubbles: true })); }
    }
  });

  $("#form-iniciar").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#error-iniciar");
    err.hidden = true;
    const equipo = [...$("#op-chalecos").querySelectorAll(".chaleco-fila")]
      .filter((f) => f.querySelector("input[type=checkbox]").checked)
      .map((f) => ({ chaleco: Number(f.dataset.chaleco), nombre: f.querySelector(".entrada").value.trim() }));
    const boton = $("#boton-iniciar");
    boton.disabled = true;
    try {
      await api("POST", "/api/operaciones", { nombre: $("#op-nombre").value, lugar: $("#op-lugar").value, tipo: tipoElegido, equipo });
      $("#dialogo-iniciar").close();
      $("#form-iniciar").reset();
      estado.seleccionManual = false;
      Comun.aviso("Operación iniciada. Desde ahora se guardan todos los datos del equipo.");
    } catch (x) {
      err.textContent = x.message;
      err.hidden = false;
    }
    boton.disabled = false;
  });

  async function abrirFinalizar() {
    const dlg = $("#dialogo-finalizar");
    $("#error-finalizar").hidden = true;
    const op = estado.datos.operacion;
    $("#fin-meta").textContent = `${op.tipo} · ${op.lugar || op.nombre}`.toUpperCase();
    $("#fin-resumen").innerHTML = '<div class="celda"><p class="mono suave">CARGANDO…</p><p>—</p></div>';
    dlg.showModal();
    try {
      const d = await api("GET", "/api/operaciones/activa");
      const suma = (k) => d.resumen.reduce((a, r) => a + (r[k] || 0), 0);
      const celdas = [
        ["DURACIÓN", Comun.duracion(Date.now() / 1000 - d.inicio)], ["CHALECOS", d.equipo.length], ["LECTURAS GUARDADAS", d.lecturas.toLocaleString("es-PE")],
        ["CAÍDAS · SIN MOVIMIENTO", `${suma("caidas")} · ${suma("inmoviles")}`], ["ALERTAS DE FC ALTA", suma("alertas")], ["TIEMPO SIN SEÑAL", Comun.duracion(suma("sin_senal_s"))],
      ];
      $("#fin-resumen").innerHTML = celdas.map(([a, b]) => `<div class="celda"><p class="mono suave">${a}</p><p>${b}</p></div>`).join("");
    } catch (x) {
      $("#fin-resumen").innerHTML = `<p class="error">${escapar(x.message)}</p>`;
    }
  }

  $("#form-finalizar").addEventListener("submit", async (e) => {
    e.preventDefault();
    const boton = $("#boton-finalizar");
    boton.disabled = true;
    try {
      const r = await api("POST", "/api/operaciones/activa/finalizar", { notas: $("#fin-notas").value });
      $("#dialogo-finalizar").close();
      $("#fin-notas").value = "";
      Comun.aviso("Operación finalizada y guardada en el historial.");
      if (Comun.puede("historial")) setTimeout(() => { location.href = `/operacion.html?id=${r.id}`; }, 1200);
    } catch (x) {
      $("#error-finalizar").textContent = x.message;
      $("#error-finalizar").hidden = false;
    }
    boton.disabled = false;
  });

  // Fecha de la cabecera
  function fecha() {
    const f = new Date();
    const dias = ["DOM", "LUN", "MAR", "MIÉ", "JUE", "VIE", "SÁB"];
    const meses = ["ENE", "FEB", "MAR", "ABR", "MAY", "JUN", "JUL", "AGO", "SEP", "OCT", "NOV", "DIC"];
    $("#fecha").textContent = `${dias[f.getDay()]} ${f.getDate()} ${meses[f.getMonth()]} ${f.getFullYear()} · ${f.toTimeString().slice(0, 5)} · ESTACIÓN BASE`;
  }
  fecha();
  setInterval(fecha, 15000);

  // ---------------------------------------------------------------- Arranque
  if (estado.demo) {
    Comun.montarNav("panel");
    demoTick();
    setInterval(demoTick, 1000);
  } else {
    Comun.sesion().then(() => {
      Comun.montarNav("panel");
      if (!Comun.puede("reconocer")) { $("#alerta-boton").hidden = true; $("#aviso-boton").hidden = true; }
      conectar();
    }).catch(() => {});
  }
  requestAnimationFrame(animar);
})();
