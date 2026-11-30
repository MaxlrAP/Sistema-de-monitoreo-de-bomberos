/* Gestión de usuarios (solo administradores): crear, cambiar rol, desactivar y restablecer contraseña. */
(async () => {
  "use strict";
  const { api, escapar, fecha, iniciales, avatar, aviso, svg } = Comun;
  const $ = (s) => document.querySelector(s);
  const ROLES = [["admin", "Administrador"], ["jefe", "Jefe de brigada"], ["operador", "Operador"], ["observador", "Observador"]];
  const PERMISOS = [
    ["Ver el panel en vivo", "1111"], ["Reconocer alertas", "1110"], ["Iniciar y finalizar operaciones", "1100"],
    ["Gestionar la lista de bomberos", "1100"], ["Ver historial y exportar", "1100"], ["Gestionar usuarios", "1000"],
  ];
  let usuarios = [];
  let editando = null;
  let rolNuevo = "operador";
  let rolEdit = "operador";

  await Comun.sesion();
  Comun.montarNav("usuarios");

  const radios = (cont, valor) => {
    cont.innerHTML = ROLES.map(([v, t]) => `<button type="button" role="radio" aria-checked="${v === valor}" data-rol="${v}">${t}</button>`).join("");
  };
  radios($("#nu-roles"), rolNuevo);
  $("#nu-roles").addEventListener("click", (e) => {
    const b = e.target.closest("[data-rol]");
    if (!b) return;
    rolNuevo = b.dataset.rol;
    radios($("#nu-roles"), rolNuevo);
  });
  $("#du-roles").addEventListener("click", (e) => {
    const b = e.target.closest("[data-rol]");
    if (!b) return;
    rolEdit = b.dataset.rol;
    radios($("#du-roles"), rolEdit);
  });

  const marca = (on) => on === "1"
    ? `<span style="display:flex;justify-content:center"><span style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:8px;background:#D8F28A;color:#1A1716">${svg("M5 12.5l4.5 4.5L19 7.5", 14)}</span><span class="oculto">Sí</span></span>`
    : '<span style="display:flex;justify-content:center;color:rgba(255,255,255,0.4)" aria-label="No">—</span>';
  $("#permisos").innerHTML = `<div class="mono" style="display:grid;grid-template-columns:minmax(0,2.4fr) repeat(4,minmax(0,1fr));gap:6px;padding:0 6px 10px;font-size:10px;color:rgba(255,255,255,0.8);text-align:center"><span style="text-align:left">ACCIÓN</span><span>ADMIN.</span><span>JEFE</span><span>OPERADOR</span><span>OBSERV.</span></div>` +
    PERMISOS.map(([a, p]) => `<div style="display:grid;grid-template-columns:minmax(0,2.4fr) repeat(4,minmax(0,1fr));gap:6px;align-items:center;min-height:44px;padding:0 6px;border-top:1px solid rgba(255,255,255,0.1);font-size:13px"><span>${a}</span>${[...p].map(marca).join("")}</div>`).join("");

  async function cargar() {
    try {
      usuarios = await api("GET", "/api/usuarios");
    } catch (e) {
      $("#filas").innerHTML = `<p class="vacio-grande">No se pudo cargar: ${escapar(e.message)}</p>`;
      return;
    }
    $("#sub").textContent = `${usuarios.length} USUARIOS · SOLO VISIBLE PARA ADMINISTRADORES`;
    $("#filas").innerHTML = usuarios.map((u) => {
      const estado = !u.activo
        ? '<span style="display:inline-flex;align-items:center;gap:6px;font-size:13px" class="suave"><span class="punto" style="background:#A9A4A1"></span>Desactivado</span>'
        : u.debe_cambiar
          ? '<span style="display:inline-flex;align-items:center;gap:6px;font-size:13px" class="suave"><span class="punto" style="background:#F5D33B"></span>Debe cambiar su contraseña</span>'
          : '<span style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><span class="punto" style="background:#D8F28A"></span>Activo</span>';
      return `<div class="fila${u.activo ? "" : " inactiva"}" style="grid-template-columns: minmax(0,2fr) minmax(0,1.3fr) minmax(0,1.2fr) minmax(0,1.6fr) 44px; padding-left:8px">
        <span style="display:flex;align-items:center;gap:12px;min-width:0"><span class="avatar-chico" style="width:52px;height:52px;border-radius:16px;font-size:15px;background:${avatar(u.nombre)}">${escapar(iniciales(u.nombre))}</span>
          <span style="min-width:0"><span class="fila-titulo">${escapar(u.nombre)}${u.id === Comun.usuario.id ? ' <span class="suave" style="font-weight:400">(tú)</span>' : ""}</span><span class="mono suave" style="display:block;margin-top:2px">@${escapar(u.usuario)}</span></span></span>
        <span><span class="etiqueta-chip chip-rol-${u.rol}">${escapar(u.rol_nombre)}</span></span>
        <span style="font-size:14px">${u.ultimo_ingreso ? fecha(u.ultimo_ingreso, true) : '<span class="suave">Nunca</span>'}</span>
        <span>${estado}</span>
        <button type="button" class="icono-boton" data-editar="${u.id}" aria-label="Editar a ${escapar(u.nombre)}">${svg("M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4", 18)}</button>
      </div>`;
    }).join("");
  }

  const cajaClave = (nombre, usuario, clave) => `<p class="mono" style="color:#F5D33B">CONTRASEÑA TEMPORAL DE ${escapar(nombre.toUpperCase())}</p>
    <p style="margin-top:6px;font-family:var(--mono);font-size:20px;letter-spacing:0.08em;user-select:all">${escapar(clave)}</p>
    <p class="suave" style="margin-top:6px;font-size:13px;line-height:1.45">Usuario: <b>${escapar(usuario)}</b>. Entrégasela en persona: no se volverá a mostrar. Deberá cambiarla la primera vez que ingrese.</p>`;

  $("#form-nuevo").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#error-nuevo").hidden = true;
    try {
      const nombre = $("#nu-nombre").value.trim(), usuario = $("#nu-usuario").value.trim().toLowerCase();
      const r = await api("POST", "/api/usuarios", { nombre, usuario, rol: rolNuevo });
      const caja = $("#nu-resultado");
      caja.className = "celda";
      caja.style.boxShadow = "inset 0 0 0 1px rgba(245,211,59,0.4)";
      caja.innerHTML = cajaClave(nombre, usuario, r.clave_temporal);
      caja.hidden = false;
      $("#nu-nombre").value = "";
      $("#nu-usuario").value = "";
      cargar();
    } catch (x) {
      $("#error-nuevo").textContent = x.message;
      $("#error-nuevo").hidden = false;
    }
  });

  const dlg = $("#dialogo-usuario");
  $("#filas").addEventListener("click", (e) => {
    const b = e.target.closest("[data-editar]");
    if (!b) return;
    editando = usuarios.find((u) => u.id === Number(b.dataset.editar));
    $("#du-meta").textContent = `@${editando.usuario}`.toUpperCase();
    $("#du-titulo").textContent = editando.nombre;
    $("#du-nombre").value = editando.nombre;
    rolEdit = editando.rol;
    radios($("#du-roles"), rolEdit);
    $("#du-activo").checked = !!editando.activo;
    $("#du-clave").hidden = true;
    $("#du-error").hidden = true;
    dlg.showModal();
  });

  $("#du-restablecer").addEventListener("click", async () => {
    if (!confirm(`¿Generar una contraseña temporal nueva para ${editando.nombre}? Su contraseña actual dejará de funcionar.`)) return;
    try {
      const r = await api("POST", `/api/usuarios/${editando.id}/restablecer`);
      $("#du-clave").innerHTML = cajaClave(editando.nombre, editando.usuario, r.clave_temporal);
      $("#du-clave").hidden = false;
      cargar();
    } catch (x) { $("#du-error").textContent = x.message; $("#du-error").hidden = false; }
  });

  $("#form-usuario").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#du-error").hidden = true;
    try {
      await api("PUT", `/api/usuarios/${editando.id}`, { nombre: $("#du-nombre").value, rol: rolEdit, activo: $("#du-activo").checked });
      dlg.close();
      aviso("Usuario actualizado.");
      if (editando.id === Comun.usuario.id && rolEdit !== "admin") { location.href = "/"; return; }
      cargar();
    } catch (x) { $("#du-error").textContent = x.message; $("#du-error").hidden = false; }
  });

  cargar();
})();
