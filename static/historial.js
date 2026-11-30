/* Historial de operaciones: lista, búsqueda, filtro por tipo y cifras del mes. */
(async () => {
  "use strict";
  const { api, escapar, fecha, hora, duracion, svg } = Comun;
  const $ = (s) => document.querySelector(s);
  const FILTROS = [
    ["Todas", () => true],
    ["Incendios", (o) => o.tipo.startsWith("Incendio")],
    ["Rescates", (o) => o.tipo === "Rescate"],
    ["Mat. peligrosos", (o) => o.tipo === "Materiales peligrosos"],
    ["Otras", (o) => o.tipo === "Otro"],
  ];
  let filtro = 0;
  let ops = [];

  await Comun.sesion();
  Comun.montarNav("historial");

  try {
    ops = await api("GET", "/api/operaciones");
  } catch (e) {
    $("#filas").innerHTML = `<p class="vacio-grande">No se pudo cargar el historial: ${escapar(e.message)}</p>`;
    return;
  }

  // Cifras del mes en curso
  const ahora = new Date();
  const delMes = ops.filter((o) => { const d = new Date(o.inicio * 1000); return d.getMonth() === ahora.getMonth() && d.getFullYear() === ahora.getFullYear(); });
  const horas = delMes.reduce((a, o) => a + ((o.fin || Date.now() / 1000) - o.inicio), 0) / 3600;
  const mes = ahora.toLocaleDateString("es-PE", { month: "long" }).toUpperCase();
  const cifras = [
    ["OPERACIONES EN " + mes, delMes.length, ""], ["HORAS MONITOREADAS", horas.toFixed(1), " h"],
    ["CAÍDAS · SIN MOVIMIENTO", `${delMes.reduce((a, o) => a + o.caidas, 0)} · ${delMes.reduce((a, o) => a + (o.inmoviles || 0), 0)}`, ""], ["ALERTAS DE FC ALTA", delMes.reduce((a, o) => a + o.alertas, 0), ""],
  ];
  $("#estadisticas").innerHTML = cifras.map(([l, v, e]) => `<div><p class="cifra">${v}<small>${e}</small></p><p class="mono" style="margin-top:6px;color:rgba(255,255,255,0.86)">${l}</p></div>`).join("");
  $("#sub").textContent = `${ops.length} ${ops.length === 1 ? "OPERACIÓN GUARDADA" : "OPERACIONES GUARDADAS"}`;

  $("#filtros").innerHTML = FILTROS.map(([t], i) => `<button type="button" aria-pressed="${i === filtro}" data-i="${i}">${t}</button>`).join("");
  $("#filtros").addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]");
    if (!b) return;
    filtro = Number(b.dataset.i);
    for (const x of $("#filtros").children) x.setAttribute("aria-pressed", String(x === b));
    pintar();
  });
  $("#buscar").addEventListener("input", pintar);

  function pintar() {
    const q = $("#buscar").value.trim().toLowerCase();
    const lista = ops.filter(FILTROS[filtro][1]).filter((o) => !q || [o.nombre, o.lugar, o.jefe, o.nombres, o.tipo].join(" ").toLowerCase().includes(q));
    if (!lista.length) {
      $("#filas").innerHTML = ops.length
        ? '<p class="vacio-grande">Ninguna operación coincide con la búsqueda.</p>'
        : '<p class="vacio-grande">Todavía no hay operaciones guardadas.<br>Inicia una desde el panel en vivo con «Iniciar operación».</p>';
      return;
    }
    $("#filas").innerHTML = lista.map((o) => {
      const enCurso = !o.fin;
      const inc = [
        enCurso ? '<span class="etiqueta-chip" style="background:rgba(242,107,29,0.25);box-shadow:inset 0 0 0 1px rgba(255,150,110,0.6)">En curso</span>' : "",
        o.caidas ? `<span class="etiqueta-chip chip-caida"><span class="punto" style="width:7px;height:7px;background:#F26B1D"></span>${o.caidas} ${o.caidas === 1 ? "caída" : "caídas"}</span>` : "",
        o.inmoviles ? `<span class="etiqueta-chip chip-caida"><span class="punto" style="width:7px;height:7px;background:#F26B1D"></span>${o.inmoviles} sin movimiento</span>` : "",
        o.alertas ? `<span class="etiqueta-chip chip-fc">${o.alertas} FC alta</span>` : "",
      ].join("") || '<span class="suave" style="font-size:13px">Sin incidencias</span>';
      return `<a class="fila" href="${enCurso ? "/" : `/operacion.html?id=${o.id}`}" style="grid-template-columns: minmax(0,2.6fr) minmax(0,1.2fr) minmax(0,1fr) minmax(0,0.8fr) minmax(0,1.5fr) 44px">
        <span style="min-width:0"><span class="fila-titulo">${escapar(o.nombre)}</span><span class="fila-sub">${escapar(o.tipo)}${o.lugar ? " · " + escapar(o.lugar) : ""}</span></span>
        <span><span style="display:block;font-size:14px">${fecha(o.inicio)}</span><span class="mono suave" style="display:block;margin-top:3px">${hora(o.inicio)} – ${o.fin ? hora(o.fin) : "ahora"}</span></span>
        <span style="font-size:14px">${duracion((o.fin || Date.now() / 1000) - o.inicio)}</span>
        <span style="font-size:14px">${o.bomberos} ${o.bomberos === 1 ? "bombero" : "bomberos"}</span>
        <span style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">${inc}</span>
        <span class="icono-boton" aria-hidden="true">${svg("M9.5 6l6 6-6 6", 18)}</span>
      </a>`;
    }).join("");
  }
  pintar();
})();
