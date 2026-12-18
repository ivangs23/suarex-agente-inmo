const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
async function api(ruta, metodo = "GET", cuerpo) {
  const r = await fetch(ruta, { method: metodo, headers: metodo === "GET" ? undefined : { "Content-Type": "application/json" }, body: metodo === "GET" ? undefined : JSON.stringify(cuerpo ?? {}) });
  if (r.status === 401) return (location.href = "/entrar");
  if (r.status === 403 || r.status === 404) {
    const j = await r.clone().json().catch(() => ({}));
    if (j.dosPasos || j.error === "No encontrado") return (location.href = r.status === 403 ? "/admin" : "/app");
  }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Error ${r.status}`);
  return r.json();
}
let agencias = [];
const PLANES = { esencial: ["Esencial", 3], asistente: ["Asistente", 5], agencia: ["Agencia", 10] };
const PLAZOS = { mensual: "Mensual", anual: "Anual", bianual: "2 años" };
const opciones = (o, v) => Object.entries(o).map(([k, t]) => `<option value="${k}" ${k === v ? "selected" : ""}>${esc(Array.isArray(t) ? t[0] : t)}</option>`).join("");
const usd = (n) => n.toLocaleString("es-ES", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 });
async function cargarUso() {
  const { mes, agencias: uso } = await api(`/api/admin/uso${$("#mes-uso").value ? "?mes=" + $("#mes-uso").value : ""}`);
  $("#mes-uso").value = mes;
  const nombre = (id) => agencias.find((a) => a.id === id);
  const canales = (a) => [a?.tieneWhatsapp && "WhatsApp", a?.telegramBot && "Telegram", a?.buzon && (a.buzon.error ? "Email ⚠" : "Email")].filter(Boolean).join(" · ") || "–";
  const filas = uso.filter((u) => nombre(u.agenciaId)).sort((x, y) => y.costeUsd - x.costeUsd);
  $("#tabla-uso").innerHTML = filas.length ? filas.map((u) => {
    const a = nombre(u.agenciaId);
    return `<tr>
      <td><b>${esc(a.nombre)}</b>${a.activa ? "" : ' <span class="modo">inactiva</span>'}${a.modoDemo ? ' <span class="modo">demo</span>' : ""}</td>
      <td data-etiqueta="Canales">${canales(a)}</td>
      <td data-etiqueta="Contactos nuevos">${u.contactosNuevos}</td>
      <td data-etiqueta="Mensajes (clientes · asistente · equipo)">${u.mensajesClientes} · ${u.mensajesAsistente} · ${u.mensajesEquipo}</td>
      <td data-etiqueta="Visitas">${u.visitas}</td>
      <td data-etiqueta="Coste IA" title="${u.llamadas} llamadas · ${u.tokens.toLocaleString("es-ES")} tokens">${usd(u.costeUsd)}</td>
      <td data-etiqueta="Por contacto">${u.contactosNuevos ? usd(u.costeUsd / u.contactosNuevos) : "–"}</td>
      <td data-etiqueta="Incidencias">${u.incidenciasAbiertas ? `<span class="error">${u.incidenciasAbiertas} abierta${u.incidenciasAbiertas === 1 ? "" : "s"}</span>` : "–"}</td></tr>`;
  }).join("") : `<tr><td colspan="8" class="vacio">Sin agencias.</td></tr>`;
  const t = (k) => filas.reduce((s, u) => s + u[k], 0);
  $("#pie-uso").innerHTML = filas.length > 1 ? `<tr><td><b>Total</b></td><td></td><td>${t("contactosNuevos")}</td><td>${t("mensajesClientes")} · ${t("mensajesAsistente")} · ${t("mensajesEquipo")}</td><td>${t("visitas")}</td><td><b>${usd(t("costeUsd"))}</b></td><td></td><td></td></tr>` : "";
}
$("#mes-uso").addEventListener("change", () => cargarUso().catch((e) => alert(e.message)));
async function cargar() {
  const lista = await api("/api/admin/agencias");
  agencias = lista;
  $("#tabla").innerHTML = lista.map((a) => `<tr>
    <td><b>${esc(a.nombre)}</b><br><span class="modo">${esc(a.slug)}</span></td>
    <td data-etiqueta="Alta">${new Date(a.creadaEn).toLocaleDateString("es-ES")}</td>
    <td data-etiqueta="Plan"><select style="width:auto" data-id="${a.id}" data-campo="plan" aria-label="Plan de ${esc(a.nombre)}">${opciones(PLANES, a.plan)}</select>
      <br><span class="modo" title="El plan actual empezó entonces">desde ${new Date(a.planDesde).toLocaleDateString("es-ES")}</span></td>
    <td data-etiqueta="Plazo"><select style="width:auto" data-id="${a.id}" data-campo="plazo" aria-label="Plazo de ${esc(a.nombre)}">${opciones(PLAZOS, a.plazo)}</select></td>
    <td data-etiqueta="Pagado hasta"><input type="date" style="width:auto" data-id="${a.id}" data-campo="planHasta" value="${a.planHasta ?? ""}" aria-label="Pagado hasta" />${a.planHasta && a.planHasta < new Date().toISOString().slice(0, 10) ? '<br><span class="error">vencido</span>' : ""}</td>
    <td data-etiqueta="Usuarios">${a.usuarios} de ${PLANES[a.plan]?.[1] ?? "–"}${a.usuarios > (PLANES[a.plan]?.[1] ?? Infinity) ? ' <span class="error">· por encima</span>' : ""}</td>
    <td data-etiqueta="WhatsApp">${a.tieneWhatsapp ? "Conectado" : "–"}</td>
    <td data-etiqueta="Activa"><input type="checkbox" data-id="${a.id}" data-campo="activa" ${a.activa ? "checked" : ""} /></td>
    <td data-etiqueta="Modo demo"><input type="checkbox" data-id="${a.id}" data-campo="modoDemo" ${a.modoDemo ? "checked" : ""} /></td>
    <td><a href="/app?agencia=${a.id}">Abrir</a></td></tr>`).join("");
}
const TIPO = { fallo: "No funciona", duda: "Duda", peticion: "Petición", automatica: "Automática" };
const ESTADO = { abierta: "Abierta", en_curso: "En curso", resuelta: "Resuelta" };
const fecha = (iso) => new Date(iso).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" });
async function cargarIncidencias() {
  const f = $("#filtro-inc").value;
  const lista = await api(`/api/admin/incidencias${f ? "?estado=" + f : ""}`);
  $("#tabla-inc").innerHTML = lista.length ? lista.map((i) => `<tr>
    <td>${esc(i.agenciaNombre)}</td>
    <td><a href="#incidencia=${i.id}" data-inc="${i.id}">${esc(i.titulo)}</a>${i.estado !== "resuelta" && i.ultimoDe !== "suarex" ? ' <span class="error">· te toca</span>' : ""}</td>
    <td>${TIPO[i.tipo]}</td><td>${ESTADO[i.estado]}</td><td>${fecha(i.actualizadaEn)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="vacio">Nada por aquí.</td></tr>`;
}
async function verInc(id) {
  const i = await api(`/api/admin/incidencias/${id}`);
  const d = $("#dlg-inc");
  d.dataset.id = id;
  $("#inc-titulo").textContent = `${i.agenciaNombre}: ${i.titulo}`;
  $("#inc-info").textContent = `${TIPO[i.tipo]} · ${ESTADO[i.estado]} · abierta el ${fecha(i.creadaEn)}${i.autor ? " por " + i.autor : " por la app"} · `;
  $("#inc-info").insertAdjacentHTML("beforeend", `<a href="/app?agencia=${i.agenciaId}">abrir su panel</a>`);
  $("#inc-contexto").textContent = JSON.stringify(i.contexto, null, 2);
  const quien = { agencia: (m) => m.autor ?? "Agencia", suarex: (m) => `SuarEx${m.autor ? " (" + m.autor + ")" : ""}`, sistema: () => "La app" };
  $("#inc-mensajes").innerHTML = i.mensajes.map((m) => `<div class="tarjeta" style="margin:6px 0;padding:10px;${m.de === "suarex" ? "background:#f0fdfa" : ""}">
    <div class="ayuda"><b>${esc(quien[m.de](m))}</b> · ${fecha(m.en)}</div><div style="white-space:pre-wrap">${esc(m.texto)}</div></div>`).join("");
  $("#form-inc").reset();
  $("#form-inc").elements.estado.value = i.estado === "abierta" ? "en_curso" : i.estado;
  if (!d.open) d.showModal();
}
$("#filtro-inc").addEventListener("change", () => cargarIncidencias().catch((e) => alert(e.message)));
$("#tabla-inc").addEventListener("click", (e) => {
  const id = e.target.dataset.inc;
  if (!id) return;
  e.preventDefault();
  verInc(id).catch((err) => alert(err.message));
});
$("#inc-cerrar").addEventListener("click", () => { $("#dlg-inc").close(); history.replaceState(null, "", "/admin"); });
$("#form-inc").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = $("#dlg-inc").dataset.id;
  const f = e.target.elements;
  await api(`/api/admin/incidencias/${id}/respuesta`, "POST", { texto: f.texto.value.trim(), estado: f.estado.value }).catch((err) => alert(err.message));
  await verInc(id);
  cargarIncidencias();
});
$("#inc-solo-estado").addEventListener("click", async () => {
  const id = $("#dlg-inc").dataset.id;
  await api(`/api/admin/incidencias/${id}/estado`, "PUT", { estado: $("#form-inc").elements.estado.value }).catch((err) => alert(err.message));
  await verInc(id);
  cargarIncidencias();
});
const hash = location.hash.match(/^#incidencia=([0-9a-f-]{36})$/);
if (hash) verInc(hash[1]).catch((e) => alert(e.message));
cargarIncidencias().catch((e) => alert(e.message));

$("#tabla").addEventListener("change", async (e) => {
  const { id, campo } = e.target.dataset;
  if (!id) return;
  const valor = e.target.type === "checkbox" ? e.target.checked : e.target.value;
  if (campo === "plan") {
    const a = agencias.find((x) => x.id === id);
    const orden = Object.keys(PLANES);
    if (orden.indexOf(valor) < orden.indexOf(a.plan) && !confirm(`¿Bajar ${a.nombre} a ${PLANES[valor][0]}? Pierde al momento las funciones que no incluye. No se borra nada.`)) return cargar();
  }
  await api(`/api/admin/agencias/${id}`, "PUT", { [campo]: valor }).catch((err) => alert(err.message));
  cargar();
});
$("#form-alta").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const s = $("#estado");
  try {
    await api("/api/admin/agencias", "POST", {
      nombre: f.nombre.value.trim(),
      modoDemo: f.modoDemo.checked,
      plan: f.plan.value,
      plazo: f.plazo.value,
      admin: { nombre: f.adminNombre.value.trim(), email: f.adminEmail.value.trim(), contrasena: f.adminContrasena.value },
    });
    e.target.reset();
    s.className = "ok";
    s.textContent = "Agencia creada";
    cargar();
  } catch (err) {
    s.className = "error";
    s.textContent = err.message;
  }
});
$("#salir").addEventListener("click", async () => {
  await fetch("/api/auth/salir", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  location.href = "/entrar";
});
cargar().then(cargarUso).catch((e) => alert(e.message));

// ---------- Seguridad ----------
const ACCION = {
  entrada: "Entrada al panel",
  entrada_fallida: "Contraseña incorrecta",
  codigo_fallido: "Código de verificación incorrecto",
  cuenta_bloqueada: "Cuenta bloqueada 15 min",
  dos_pasos_activada: "Dos pasos activada",
  codigos_recuperacion_nuevos: "Códigos de recuperación nuevos",
  sesiones_cerradas: "Sesiones cerradas",
  acceso_denegado: "Acceso denegado al panel de SuarEx",
  agencia_creada: "Agencia creada",
  agencia_cambiada: "Agencia cambiada",
  incidencia_respondida: "Incidencia respondida",
  incidencia_estado: "Estado de incidencia",
  contrasena_cambiada: "Contraseña cambiada",
  salida: "Salida",
  dos_pasos_quitada: "Dos pasos quitada desde el servidor",
};
const ALERTAS = new Set(["entrada_fallida", "codigo_fallido", "cuenta_bloqueada", "acceso_denegado", "dos_pasos_activada", "dos_pasos_quitada"]);
const detalle = (d) => Object.entries(d ?? {}).filter(([, v]) => v !== undefined && v !== null && !(typeof v === "object" && !Object.keys(v).length))
  .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ");
async function cargarSeguridad() {
  const [estado, sesiones] = await Promise.all([api("/api/admin/dos-pasos"), api("/api/admin/sesiones")]);
  $("#seg-estado").textContent = `Verificación en dos pasos activada. Te quedan ${estado.codigosRestantes} códigos de recuperación${estado.codigosRestantes <= 2 ? " (genera nuevos)" : ""}.`;
  $("#tabla-sesiones").innerHTML = sesiones.map((x) => `<tr><td>${esc(fecha(x.creada_en))}</td><td>${esc(x.ip ?? "–")}</td><td>${esc(fecha(x.expira))}</td><td>${x.dos_pasos ? "Sí" : '<span class="error">No</span>'}</td></tr>`).join("");
}
async function cargarRegistro() {
  const solo = $("#filtro-reg").value === "alertas";
  const lista = (await api("/api/admin/registro?limite=200")).filter((r) => !solo || ALERTAS.has(r.accion));
  $("#tabla-registro").innerHTML = lista.length ? lista.map((r) => `<tr>
    <td>${esc(fecha(r.en))}</td>
    <td>${ALERTAS.has(r.accion) ? `<span class="error">${esc(ACCION[r.accion] ?? r.accion)}</span>` : esc(ACCION[r.accion] ?? r.accion)}</td>
    <td>${esc(r.email ?? "–")}</td><td>${esc(r.ip ?? "–")}</td>
    <td title="${esc(r.navegador ?? "")}"><small>${esc(detalle(r.detalle))}</small></td></tr>`).join("") : `<tr><td colspan="5" class="vacio">Nada por aquí.</td></tr>`;
}
$("#filtro-reg").addEventListener("change", () => cargarRegistro().catch((e) => alert(e.message)));
$("#cerrar-otras").addEventListener("click", async () => {
  const r = await api("/api/admin/sesiones/cerrar-otras", "POST").catch((e) => alert(e.message));
  if (r) alert(r.cerradas ? `Cerradas ${r.cerradas} sesiones` : "No había otras sesiones abiertas");
  cargarSeguridad();
  cargarRegistro();
});
$("#nuevos-codigos").addEventListener("click", async () => {
  const contrasena = prompt("Escribe tu contraseña para generar códigos nuevos (los anteriores dejan de valer):");
  if (!contrasena) return;
  const r = await api("/api/admin/dos-pasos/codigos", "POST", { contrasena }).catch((e) => alert(e.message));
  if (!r) return;
  $("#codigos").hidden = false;
  $("#codigos").textContent = "Guárdalos ahora, no se vuelven a enseñar:\n\n" + r.codigosRecuperacion.join("\n");
  cargarSeguridad();
  cargarRegistro();
});
cargarSeguridad().catch((e) => alert(e.message));
cargarRegistro().catch((e) => alert(e.message));
