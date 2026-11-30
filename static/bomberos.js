/* Lista de bomberos de la compañía: agregar, corregir nombre, unir duplicados y dar de baja. */
(async () => {
  "use strict";
  const { api, escapar, fecha, iniciales, avatar, aviso, svg } = Comun;
  const $ = (s) => document.querySelector(s);
  let lista = [];
  let filtro = "activos";
  let editando = null;

  await Comun.sesion();
  Comun.montarNav("bomberos");

  async function cargar() {
    try {
      lista = await api("GET", "/api/bomberos");
    } catch (e) {
      $("#filas").innerHTML = `<p class="vacio-grande">No se pudo cargar la lista: ${escapar(e.message)}</p>`;
      return;
    }
    const activos = lista.filter((b) => b.activo).length;
    $("#sub").textContent = `${activos} ${activos === 1 ? "ACTIVO" : "ACTIVOS"} · ${lista.length - activos} DE BAJA`;
    pintar();
  }

  function pintar() {
    const ver = lista.filter((b) => filtro === "todos" || (filtro === "activos" ? b.activo : !b.activo));
    if (!ver.length) {
      $("#filas").innerHTML = `<p class="vacio-grande">${filtro === "baja" ? "No hay bomberos dados de baja." : "Todavía no hay bomberos registrados.<br>Agrégalos arriba o al iniciar una operación."}</p>`;
      return;
    }
    $("#filas").innerHTML = ver.map((b) => `
      <div class="fila${b.activo ? "" : " inactiva"}" style="grid-template-columns: minmax(0,2fr) minmax(0,1fr) minmax(0,1.3fr) minmax(0,1fr) 120px; padding-left:8px">
        <span style="display:flex;align-items:center;gap:12px;min-width:0"><span class="avatar-chico" style="width:48px;height:48px;border-radius:16px;font-size:14px;background:${avatar(b.nombre)}">${escapar(iniciales(b.nombre))}</span><span class="fila-titulo">${escapar(b.nombre)}</span></span>
        <span style="font-size:14px">${b.operaciones}</span>
        <span style="font-size:14px">${b.ultima ? fecha(b.ultima) : '<span class="suave">Nunca</span>'}</span>
        <span style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><span class="punto" style="background:${b.activo ? "#D8F28A" : "#A9A4A1"}"></span>${b.activo ? "Activo" : "De baja"}</span>
        <button type="button" class="boton-oscuro" data-editar="${b.id}" aria-label="Editar a ${escapar(b.nombre)}">${svg("M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4", 16)}Editar</button>
      </div>`).join("");
  }

  $("#filtro-estado").addEventListener("click", (e) => {
    const b = e.target.closest("[data-f]");
    if (!b) return;
    filtro = b.dataset.f;
    for (const x of $("#filtro-estado").children) x.setAttribute("aria-pressed", String(x === b));
    pintar();
  });

  $("#form-nuevo").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#error-nuevo").hidden = true;
    const nombre = $("#nuevo-nombre").value.trim();
    const existia = lista.some((b) => b.nombre.toLowerCase() === nombre.toLowerCase());
    try {
      await api("POST", "/api/bomberos", { nombre });
      $("#nuevo-nombre").value = "";
      aviso(existia ? `${nombre} ya estaba registrado; quedó activo.` : `${nombre} fue agregado a la lista.`);
      cargar();
    } catch (x) {
      $("#error-nuevo").textContent = x.message;
      $("#error-nuevo").hidden = false;
    }
  });

  // Diálogo de edición
  const dlg = $("#dialogo-bombero");
  $("#filas").addEventListener("click", (e) => {
    const b = e.target.closest("[data-editar]");
    if (!b) return;
    editando = lista.find((x) => x.id === Number(b.dataset.editar));
    $("#db-meta").textContent = `${editando.operaciones} ${editando.operaciones === 1 ? "OPERACIÓN" : "OPERACIONES"}`;
    $("#db-titulo").textContent = editando.nombre;
    $("#db-nombre").value = editando.nombre;
    $("#db-unir").innerHTML = '<option value="">No, es una persona distinta</option>' +
      lista.filter((x) => x.id !== editando.id).map((x) => `<option value="${x.id}">Sí, es ${escapar(x.nombre)}${x.activo ? "" : " (de baja)"}</option>`).join("");
    $("#db-baja").textContent = editando.activo ? "Dar de baja" : "Reactivar";
    $("#db-error").hidden = true;
    dlg.showModal();
  });

  $("#db-baja").addEventListener("click", async () => {
    try {
      await api("PUT", `/api/bomberos/${editando.id}`, { activo: !editando.activo });
      dlg.close();
      aviso(editando.activo ? `${editando.nombre} quedó de baja. Su historial se conserva.` : `${editando.nombre} volvió a estar activo.`);
      cargar();
    } catch (x) { $("#db-error").textContent = x.message; $("#db-error").hidden = false; }
  });

  $("#form-bombero").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#db-error").hidden = true;
    const destino = Number($("#db-unir").value);
    try {
      if (destino) {
        const otro = lista.find((x) => x.id === destino);
        if (!confirm(`¿Unir «${editando.nombre}» con «${otro.nombre}»? Sus operaciones quedarán a nombre de ${otro.nombre} y este registro se eliminará.`)) return;
        await api("POST", `/api/bomberos/${editando.id}/unir`, { destino });
        aviso(`Historiales unidos en ${otro.nombre}.`);
      } else {
        await api("PUT", `/api/bomberos/${editando.id}`, { nombre: $("#db-nombre").value });
        aviso("Nombre actualizado en todas sus operaciones.");
      }
      dlg.close();
      cargar();
    } catch (x) { $("#db-error").textContent = x.message; $("#db-error").hidden = false; }
  });

  cargar();
})();
