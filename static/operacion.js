/* Detalle de una operación guardada: datos, gráficas por bombero, resumen y cronología. */
(async () => {
  "use strict";
  const { api, escapar, fecha, hora, duracion, iniciales, avatar } = Comun;
  const $ = (s) => document.querySelector(s);
  const COLOR = { caida: "#F26B1D", inmovil: "#F26B1D", alerta: "#F5D33B", sin: "#A9A4A1", conectado: "#D8F28A", normal: "#D8F28A", reconocida: "#FFFFFF", deshecha: "#FFFFFF", operacion: "#FFFFFF" };

  await Comun.sesion();
  Comun.montarNav("historial");

  const id = Number(new URLSearchParams(location.search).get("id"));
  let d;
  try {
    d = await api("GET", `/api/operaciones/${id}`);
  } catch (e) {
    $("#titulo").textContent = "No se encontró la operación";
    $("#lugar").textContent = e.message;
    return;
  }
  let umbral = { bpm_alto: 150, temp_alta: 38.5 };
  try { umbral = (await api("GET", "/api/estado")).umbrales || umbral; } catch (_) { /* valores por defecto */ }

  const fin = d.fin || Date.now() / 1000;
  document.title = `${d.nombre} · Monitor de Bomberos`;
  $("#titulo").textContent = d.nombre;
  $("#lugar").textContent = [d.tipo, d.lugar].filter(Boolean).join(" · ");
  $("#exportar").href = `/api/operaciones/${id}/exportar.csv`;
  $("#imprimir").addEventListener("click", () => window.print());

  const info = [["FECHA", fecha(d.inicio)], ["HORARIO", `${hora(d.inicio)} – ${d.fin ? hora(d.fin) : "en curso"}`], ["DURACIÓN", duracion(fin - d.inicio)], ["JEFE A CARGO", d.jefe || "—"], ["TIPO", d.tipo]];
  $("#info").innerHTML = info.map(([a, b]) => `<div><p class="mono suave">${a}</p><p style="margin-top:4px;font-size:17px;font-weight:500">${escapar(b)}</p></div>`).join("");

  const suma = (k) => d.resumen.reduce((a, r) => a + (r[k] || 0), 0);
  $("#cifras").innerHTML = [[d.equipo.length, "BOMBEROS", "#D8F28A"], [`${suma("caidas")} · ${suma("inmoviles")}`, "CAÍDAS · SIN MOV.", "#F26B1D"], [suma("alertas"), "FC ALTA", "#F5D33B"], [d.lecturas.toLocaleString("es-PE"), "LECTURAS", "#FFFFFF"]]
    .map(([v, l, c]) => `<div class="celda"><p style="font-size:32px;font-weight:600;letter-spacing:-0.03em">${v}</p><p class="mono suave" style="display:flex;align-items:center;gap:6px;margin-top:4px;font-size:11px;font-weight:400;letter-spacing:0.06em"><span style="width:9px;height:9px;border-radius:3px;background:${c}"></span>${l}</p></div>`).join("");

  $("#notas").textContent = d.notas || "Sin notas.";

  $("#cronologia").innerHTML = d.eventos.length ? d.eventos.map((e) => `
    <li><span class="punto" style="background:${COLOR[e.tipo] || "#FFFFFF"};color:${COLOR[e.tipo] || "#FFFFFF"}"></span>
      <div class="ev-texto"><p>${escapar(e.texto)}</p><p>${escapar(e.quien)}</p></div>
      <span class="mono suave">${hora(e.ts, true)}</span></li>`).join("") : '<li class="vacio">Sin eventos.</li>';

  const fmt = (v, dec = 0) => (v == null ? "—" : Number(v).toFixed(dec));
  $("#resumen").innerHTML = d.resumen.map((r) => `
    <div class="fila" style="grid-template-columns: minmax(0,1.6fr) repeat(5, minmax(0,1fr)); padding-left:6px; min-height:60px; font-size:14px">
      <span style="display:flex;align-items:center;gap:10px;min-width:0"><span class="avatar-chico" style="border-radius:12px;background:${avatar(r.nombre)}">${escapar(iniciales(r.nombre))}</span><span style="min-width:0"><b style="font-weight:600">${escapar(r.nombre)}</b><span class="mono suave" style="display:block;font-size:10px">CHALECO ${r.chaleco}</span></span></span>
      <span>${fmt(r.fc_prom)} <span class="suave">BPM</span></span>
      <span>${fmt(r.fc_max)} <span class="suave">BPM</span></span>
      <span>${fmt(r.temp_max, 1)} °C</span>
      <span>${[r.caidas ? `${r.caidas} caída` : "", r.inmoviles ? `${r.inmoviles} sin mov.` : "", r.alertas ? `${r.alertas} FC alta` : ""].filter(Boolean).join(", ") || "—"}</span>
      <span>${r.sin_senal_s ? duracion(r.sin_senal_s) : "0 s"}</span>
    </div>`).join("") || '<p class="vacio-grande">Esta operación no tuvo bomberos asignados.</p>';

  // ------------------------------------------------------------- gráficas
  let elegido = (d.resumen.find((r) => r.caidas) || d.resumen.find((r) => r.inmoviles) || d.resumen.find((r) => r.alertas) || d.resumen[0] || {}).chaleco;
  $("#selector").innerHTML = d.equipo.map((p) => `<button type="button" data-ch="${p.chaleco}" aria-pressed="${p.chaleco === elegido}"><span class="avatar-chico" style="background:${avatar(p.nombre)}">${escapar(iniciales(p.nombre))}</span>${escapar(p.nombre)}</button>`).join("");
  $("#selector").addEventListener("click", (e) => {
    const b = e.target.closest("[data-ch]");
    if (!b) return;
    elegido = Number(b.dataset.ch);
    for (const x of $("#selector").children) x.setAttribute("aria-pressed", String(x === b));
    graficar();
  });

  const W = 900, X0 = 56, X1 = W - 16;
  const xDe = (ts) => X0 + ((ts - d.inicio) / Math.max(fin - d.inicio, 1)) * (X1 - X0);
  const marcas = () => [0, 0.25, 0.5, 0.75, 1].map((f) => d.inicio + f * (fin - d.inicio));
  const corta = fin - d.inicio < 600;

  function tramos(serie, campo, yDe) {
    const paso = Math.max((fin - d.inicio) / 600, 1);
    const out = [];
    let actual = [];
    let previo = null;
    for (const p of serie) {
      if (p[campo] == null) continue;
      if (previo && p.ts - previo > Math.max(3 * paso, 6)) { if (actual.length) out.push(actual); actual = []; }
      actual.push(`${xDe(p.ts).toFixed(1)},${yDe(p[campo]).toFixed(1)}`);
      previo = p.ts;
    }
    if (actual.length) out.push(actual);
    return out.map((pts) => pts.length === 1 ? `${pts[0]} ${pts[0].replace(/^([\d.]+)/, (m) => (Number(m) + 2).toFixed(1))}` : pts.join(" "));
  }

  function graficaFC(serie, nombre) {
    const H = 260, Y0 = 16, Y1 = 230;
    const vals = serie.map((p) => p.bpm).filter((v) => v != null);
    const lo = Math.min(60, Math.floor((Math.min(...vals, 200) - 10) / 20) * 20);
    const hi = Math.max(180, Math.ceil((Math.max(...vals, 0) + 10) / 20) * 20);
    const yDe = (v) => Y1 - ((v - lo) / (hi - lo)) * (Y1 - Y0);
    const lineas = [];
    for (let v = Math.ceil(lo / 40) * 40; v <= hi; v += 40) lineas.push(`<line x1="${X0}" y1="${yDe(v)}" x2="${X1}" y2="${yDe(v)}" stroke="rgba(255,255,255,0.08)"/><text x="6" y="${yDe(v) + 4}">${v}</text>`);
    const caidas = d.eventos.filter((e) => e.chaleco === elegido && (e.tipo === "caida" || e.tipo === "inmovil")).map((e) => {
      const fin_ = d.eventos.filter((x) => x.chaleco === elegido && x.ts > e.ts && ["reconocida", "normal", "conectado"].includes(x.tipo)).map((x) => x.ts).sort((a, b) => a - b)[0] || Math.min(e.ts + 60, fin);
      const x = xDe(e.ts), w = Math.max(xDe(fin_) - x, 6);
      return `<rect x="${x}" y="${Y0}" width="${w}" height="${Y1 - Y0}" rx="6" fill="rgba(242,107,29,0.25)"/><text x="${Math.min(x + 6, X1 - 110)}" y="${Y0 + 14}" style="fill:#FFB38A">${e.tipo === "inmovil" ? "SIN MOV." : "CAÍDA"} ${hora(e.ts)}</text>`;
    }).join("");
    const yU = yDe(umbral.bpm_alto);
    const segs = tramos(serie, "bpm", yDe).map((p) => `<polyline points="${p}" fill="none" stroke="#FFFFFF" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`).join("");
    const ticks = marcas().map((t, i) => `<text x="${xDe(t)}" y="${H - 6}" text-anchor="${["start", "middle", "middle", "middle", "end"][i]}">${hora(t, corta)}</text>`).join("");
    const maximo = vals.length ? Math.round(Math.max(...serie.map((p) => p.bpm_max || 0))) : null;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Frecuencia cardiaca de ${escapar(nombre)} durante la operación${maximo ? `, máximo ${maximo} latidos por minuto` : ", sin datos"}">
      ${lineas.join("")}${caidas}
      <line x1="${X0}" y1="${yU}" x2="${X1}" y2="${yU}" stroke="#F5D33B" stroke-dasharray="4 6"/><text x="${X1}" y="${yU - 6}" text-anchor="end" style="fill:#F5D33B">UMBRAL ${umbral.bpm_alto}</text>
      ${segs || `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">Sin lecturas de este bombero</text>`}${ticks}</svg>`;
  }

  function graficaTemp(serie, nombre) {
    const H = 130, Y0 = 10, Y1 = 104;
    const vals = serie.map((p) => p.temp).filter((v) => v != null);
    const lo = Math.min(36.5, Math.floor(Math.min(...vals, 99) - 0.5)), hi = Math.max(39.5, Math.ceil(Math.max(...vals, 0) + 0.5));
    const yDe = (v) => Y1 - ((v - lo) / (hi - lo)) * (Y1 - Y0);
    const lineas = [];
    for (let v = Math.ceil(lo); v <= hi; v += 1) lineas.push(`<line x1="${X0}" y1="${yDe(v)}" x2="${X1}" y2="${yDe(v)}" stroke="rgba(255,255,255,0.08)"/><text x="6" y="${yDe(v) + 4}">${v}</text>`);
    const yU = yDe(umbral.temp_alta);
    const segs = tramos(serie, "temp", yDe).map((p) => `<polyline points="${p}" fill="none" stroke="#D6E4FF" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`).join("");
    const ticks = marcas().map((t, i) => `<text x="${xDe(t)}" y="${H - 4}" text-anchor="${["start", "middle", "middle", "middle", "end"][i]}">${hora(t, corta)}</text>`).join("");
    const max = vals.length ? Math.max(...vals).toFixed(1) : null;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Temperatura de ${escapar(nombre)} durante la operación${max ? `, máximo ${max} grados` : ", sin datos"}">
      ${lineas.join("")}<line x1="${X0}" y1="${yU}" x2="${X1}" y2="${yU}" stroke="#F5D33B" stroke-dasharray="4 6"/>${segs}${ticks}</svg>`;
  }

  async function graficar() {
    if (elegido == null) { $("#grafica-fc").innerHTML = '<p class="vacio-grande">Sin datos.</p>'; return; }
    const nombre = (d.equipo.find((p) => p.chaleco === elegido) || {}).nombre || `Chaleco ${elegido}`;
    $("#grafica-fc").innerHTML = '<p class="vacio-grande">Cargando…</p>';
    try {
      const serie = await api("GET", `/api/operaciones/${id}/serie/${elegido}`);
      $("#grafica-fc").innerHTML = graficaFC(serie, nombre);
      $("#grafica-temp").innerHTML = graficaTemp(serie, nombre);
    } catch (e) {
      $("#grafica-fc").innerHTML = `<p class="vacio-grande">No se pudo cargar la gráfica: ${escapar(e.message)}</p>`;
    }
  }
  graficar();
})();
