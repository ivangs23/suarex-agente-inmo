// Panel de la agencia: conversaciones, inmuebles, equipo, configuración e integraciones.

const ESCENARIOS = [
  { titulo: "Compra con prisa (Ruzafa)", portal: "idealista", ref: "BM-101", nombre: "Laura Gómez", email: "laura.gomez@example.com", telefono: "612 345 678",
    mensaje: "Hola, me interesa este piso. ¿Sigue disponible? Me gustaría verlo esta semana si puede ser." },
  { titulo: "Alquiler con mascota (Benimaclet)", portal: "fotocasa", ref: "BM-201", nombre: "Carlos Martí", email: "carlos.marti@example.com", telefono: "655 112 233",
    mensaje: "Buenas, somos una pareja con un perro pequeño. ¿Lo admitís? Trabajamos los dos con contrato indefinido." },
  { titulo: "Piso reservado: proponer alternativas", portal: "idealista", ref: "BM-104", nombre: "Ana Ferrer", email: "ana.ferrer@example.com", telefono: "699 887 766",
    mensaje: "Hola! Busco algo cerca de la playa para comprar, hasta unos 260.000 €. ¿Se puede visitar?" },
  { titulo: "Propietario que quiere vender (captación)", portal: "idealista", ref: "BM-105", nombre: "José Navarro", email: "jose.navarro@example.com", telefono: "644 556 677",
    mensaje: "Tengo un piso parecido en la misma calle y estoy pensando en venderlo. ¿Cuánto podría pedir?" },
];
const DIAS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"];
const NOMBRE_DIA = { lunes: "Lunes", martes: "Martes", miercoles: "Miércoles", jueves: "Jueves", viernes: "Viernes", sabado: "Sábado", domingo: "Domingo" };

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Plan de la agencia: lo que no incluye se ve, pero con candado (el servidor también lo bloquea)
const tieneF = (f) => estado?.agencia?.plan?.funciones?.[f]?.incluida ?? true;
const enPlan = (f) => estado?.agencia?.plan?.funciones?.[f]?.planNecesarioNombre ?? "otro plan";
const candado = (f) => `<span class="candado" title="Tu plan no lo incluye">🔒 Disponible en ${esc(enPlan(f))}</span>`;
const NOMBRE_CANAL = { whatsapp: "WhatsApp", telegram: "Telegram", email: "Email", messenger: "Messenger", instagram: "Instagram" };
const formato = (s) => esc(s).replace(/\*([^*\n]+)\*/g, "<b>$1</b>");
const fmtHora = (iso) => new Date(iso).toLocaleString("es-ES", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const fmtEuros = (n) => (n == null ? "" : Number(n).toLocaleString("es-ES") + " €");
const etiquetas = { operacion: "Operación", presupuesto: "Presupuesto", financiacion: "Financiación", plazo: "Plazo", preferencias: "Preferencias" };
const nombreEstado = { nuevo: "nuevo", conversando: "conversando", cualificado: "cualificado", visita_agendada: "visita agendada", humano: "lo lleva una persona", descartado: "baja" };

// En el móvil las tablas se ven como tarjetas: cada celda lleva el título de su columna
function etiquetarTabla(tbody) {
  const titulos = [...(tbody.closest("table")?.querySelectorAll("thead th") ?? [])].map((th) => th.textContent.trim());
  for (const tr of tbody.rows) [...tr.cells].forEach((td, i) => { if (!td.colSpan || td.colSpan === 1) td.dataset.etiqueta = titulos[i] ?? ""; });
}
const etiquetador = new MutationObserver((cambios) => new Set(cambios.map((c) => c.target.closest?.("tbody") ?? c.target)).forEach((t) => t.tagName === "TBODY" && etiquetarTabla(t)));
$$("table tbody").forEach((t) => etiquetador.observe(t, { childList: true }));

let yo = null;
let agenciaId = null;
let estado = null;
let actual = null;
let fuente = null;
let vista = "crm";

function aviso(texto, error = false) {
  const t = document.createElement("div");
  t.className = "toast";
  if (error) t.style.background = "#b91c1c";
  t.textContent = texto;
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

// Botón que la persona acaba de pulsar: mientras dura la petición que dispara, se marca
// como ocupado (rueda y sin poder pulsarlo otra vez), para que se vea que algo está pasando.
let botonPulsado = null;
document.addEventListener("click", (e) => {
  const b = e.target.closest?.("button");
  if (b && !b.closest("dialog") && !b.classList.contains("enlace")) botonPulsado = { b, t: Date.now() };
}, true);
function tomarBotonPulsado() {
  const p = botonPulsado;
  botonPulsado = null;
  // 15 s dan margen para el «¿Seguro?» que algunas acciones piden antes de llamar
  return p && Date.now() - p.t < 15000 && p.b.isConnected && !p.b.classList.contains("ocupado") && !p.b.classList.contains("cargando") ? p.b : null;
}

async function api(ruta, metodo = "GET", cuerpo) {
  const boton = tomarBotonPulsado();
  if (boton) {
    boton.classList.add("ocupado");
    boton.setAttribute("aria-busy", "true");
    boton.setAttribute("aria-disabled", "true");
  }
  try {
    return await peticion(ruta, metodo, cuerpo);
  } finally {
    if (boton) {
      boton.classList.remove("ocupado");
      boton.removeAttribute("aria-busy");
      boton.removeAttribute("aria-disabled");
    }
  }
}

async function peticion(ruta, metodo, cuerpo) {
  const r = await fetch(ruta, {
    method: metodo,
    headers: metodo === "GET" ? undefined : { "Content-Type": "application/json" },
    body: metodo === "GET" ? undefined : JSON.stringify(cuerpo ?? {}),
  });
  if (r.status === 401) {
    location.href = "/entrar";
    throw new Error("Sesión caducada");
  }
  if (!r.ok) {
    let cuerpoError = {};
    try { cuerpoError = (await r.json()) ?? {}; } catch {}
    // El resto del cuerpo (p. ej. leadId de un contacto que ya existe) viaja con el error
    throw Object.assign(new Error(cuerpoError.error ?? `Error ${r.status}`), cuerpoError, { status: r.status });
  }
  const texto = await r.text();
  return texto ? JSON.parse(texto) : null;
}
const A = (ruta, metodo, cuerpo) => api(`/api/agencias/${agenciaId}${ruta}`, metodo, cuerpo);
const seguro = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { aviso(e.message, true); }
};
const esAdmin = () => yo.usuario.rol !== "comercial";
// WhatsApp compartido: el dueño ha contestado desde el móvil y el asistente calla hasta medianoche
const enPausa = (l) => Boolean(l?.pausaHasta && Date.parse(l.pausaHasta) > Date.now());

// «Solo mis contactos»: lo puede usar quien tiene ficha de comercial. Se recuerda por usuario;
// a los comerciales les sale marcado de entrada.
const claveSoloMios = () => `soloMios:${yo.usuario.id}`;
const puedeFiltrarMios = () => Boolean(yo?.usuario.comercialId);
function soloMios() {
  if (!puedeFiltrarMios()) return false;
  const g = localStorage.getItem(claveSoloMios());
  return g === null ? yo.usuario.rol === "comercial" : g === "1";
}
const leadsVisibles = () => (soloMios() ? estado.leads.filter((l) => l.comercialId === yo.usuario.comercialId) : estado.leads);
const esCualificado = (l) => Boolean(l.temperatura) || ["cualificado", "visita_agendada"].includes(l.estado);

// ---------- Arranque ----------

async function iniciar() {
  yo = await api("/api/yo");
  const u = yo.usuario;
  $("#quien").textContent = `${u.nombre} · ${{ superadmin: "superadmin", admin: "administrador", comercial: "comercial" }[u.rol]}`;
  $("#enlace-admin").hidden = u.rol !== "superadmin";
  $("#mi-telegram").hidden = !u.agenciaId;
  $("#btn-ayuda").hidden = !u.agenciaId;
  if (u.agenciaId && location.hash === "#ayuda") setTimeout(() => abrirAyuda(), 300);
  if (!esAdmin()) $$("[data-admin]").forEach((e) => (e.hidden = true));
  if (!yo.agencias.length) {
    if (u.rol === "superadmin") location.href = "/admin";
    else document.querySelector("main").innerHTML = `<div class="vacio">Tu agencia no está activa. Escríbenos.</div>`;
    return;
  }
  const sel = $("#agencia");
  sel.innerHTML = yo.agencias.map((a) => `<option value="${a.id}">${esc(a.nombre)}${a.activa ? "" : " (inactiva)"}</option>`).join("");
  sel.hidden = yo.agencias.length < 2;
  const guardada = new URLSearchParams(location.search).get("agencia") ?? localStorage.getItem("agencia");
  elegirAgencia(yo.agencias.some((a) => a.id === guardada) ? guardada : yo.agencias[0].id);
}

function elegirAgencia(id) {
  agenciaId = id;
  localStorage.setItem("agencia", id);
  $("#agencia").value = id;
  actual = new URLSearchParams(location.search).get("lead");
  if (actual) { vista = "conversaciones"; irAPaso("chat"); }
  fuente?.close();
  let pendiente = null;
  fuente = new EventSource(`/api/agencias/${id}/eventos`);
  fuente.onmessage = () => {
    clearTimeout(pendiente);
    pendiente = setTimeout(cargar, 120);
  };
  cargar().then(() => mostrarVista(vista));
}
$("#agencia").addEventListener("change", (e) => elegirAgencia(e.target.value));

const cargar = seguro(async () => {
  estado = await A("/estado");
  revisarNovedades();
  pintar();
  if (vista === "crm") pintarCrm();
  if (vista === "clientes") cargarClientes();
  if (vista === "inmuebles") pintarInmuebles();
  if (vista === "equipo") pintarEquipo();
  if (vista === "metricas-mes") pintarMetricas();
  if (vista === "quejas") pintarQuejas();
  else if (esAdmin()) contarQuejas();
});

$("#quien").addEventListener("click", () => {
  $("#form-contrasena").reset();
  $("#error-contrasena").textContent = "";
  $("#dlg-contrasena").showModal();
});
async function pintarMiTelegram() {
  $("#error-tg-yo").textContent = "";
  const r = await api("/api/yo/telegram");
  $("#tg-yo-estado").textContent = r.vinculado
    ? `Vinculado con @${r.bot ?? "el bot"}. Escríbele cuando quieras.`
    : r.bot ? "Aún no está vinculado." : "La agencia aún no tiene bot de Telegram. Un administrador lo conecta en Canales.";
  $("#tg-yo-quitar").hidden = !r.vinculado;
  $("#tg-yo-vincular").hidden = !r.bot;
  $("#tg-yo-vincular").textContent = r.vinculado ? "Vincular otro móvil" : "Vincular mi Telegram";
}
$("#mi-telegram").addEventListener("click", async () => {
  $("#tg-yo-enlace").hidden = true;
  $("#dlg-telegram").showModal();
  await pintarMiTelegram().catch((err) => ($("#error-tg-yo").textContent = err.message));
});
$("#tg-yo-vincular").addEventListener("click", async () => {
  try {
    const r = await api("/api/yo/telegram", "POST", {});
    $("#tg-yo-url").href = r.enlace;
    $("#tg-yo-url").textContent = r.enlace;
    $("#tg-yo-codigo").textContent = `/vincular ${r.codigo}`;
    $("#tg-yo-enlace").hidden = false;
  } catch (err) {
    $("#error-tg-yo").textContent = err.message;
  }
});
$("#tg-yo-quitar").addEventListener("click", async () => {
  try {
    await api("/api/yo/telegram", "DELETE", {});
    $("#tg-yo-enlace").hidden = true;
    await pintarMiTelegram();
  } catch (err) {
    $("#error-tg-yo").textContent = err.message;
  }
});
$("#form-contrasena").addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "ok") return;
  e.preventDefault();
  const f = e.target.elements;
  if (f.contrasena.value !== f.repetida.value) return ($("#error-contrasena").textContent = "No coinciden");
  try {
    await api("/api/yo/contrasena", "POST", { actual: f.actual.value, contrasena: f.contrasena.value });
    location.href = "/entrar"; // cierra todas las sesiones: se vuelve a entrar con la nueva
  } catch (err) {
    $("#error-contrasena").textContent = err.message;
  }
});

$("#salir").addEventListener("click", async () => {
  await api("/api/auth/salir", "POST").catch(() => {});
  location.href = "/entrar";
});

// ---------- Pestañas ----------

function mostrarVista(v) {
  vista = v;
  $$("#pestanas button").forEach((b) => b.classList.toggle("activa", b.dataset.vista === v));
  $$(".vista").forEach((el) => (el.hidden = el.id !== `v-${v}`));
  if (v === "crm") pintarCrm();
  if (v === "clientes") cargarClientes();
  if (v === "inmuebles") pintarInmuebles();
  if (v === "equipo") pintarEquipo();
  if (v === "metricas-mes") pintarMetricas();
  if (v === "quejas") pintarQuejas();
  if (v === "configuracion") {
    cargarConfig();
    cargarPrueba();
  }
  if (v === "integraciones") cargarIntegraciones();
}
$("#pestanas").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) mostrarVista(b.dataset.vista);
});

// ---------- Conversaciones ----------

const nombreComercial = (id) => estado.comerciales.find((c) => c.id === id)?.nombre ?? "";

function pintar() {
  const { agencia, visitas, avisos, modo } = estado;
  const leads = leadsVisibles();
  $("#titulo").innerHTML = `${esc(agencia.nombre)}<small>Asistente «${esc(agencia.asistente)}»${agencia.modoDemo ? " · modo demo" : ""}</small>`;
  $("#acciones-demo").hidden = !agencia.modoDemo;
  $("#btn-reset").hidden = !esAdmin();
  $("#solo-mios-fila").hidden = !puedeFiltrarMios();
  $("#solo-mios").checked = soloMios();

  const nombreCanal = NOMBRE_CANAL;
  const tarjetaLead = (l) => {
    const ult = l.mensajes.at(-1);
    return `<div class="lead ${l.id === actual ? "activo" : ""}" data-id="${l.id}">
      <div class="fila"><span class="nombre">${esc(nombreLead(l))}</span><span class="chip" title="${(l.canales?.length ?? 0) > 1 ? "Ha escrito por varios canales: es una sola ficha" : ""}">${(l.canales?.length ? l.canales : [l.canal]).map((c) => nombreCanal[c] ?? c).join(" + ")}</span></div>
      <div class="prev">${esc(ult?.texto ?? "")}</div>
      <div class="fila" style="margin-top:4px"><span class="chip ${l.estado}">${nombreEstado[l.estado]}</span>${l.temperatura ? `<span class="chip ${l.temperatura}">${l.temperatura}</span>` : ""}<span class="chip">${esc(l.origen)}</span>${l.notasEquipo ? `<span class="notas-n" title="Notas del equipo">✎ ${l.notasEquipo}</span>` : ""}${l.nDuplicados ? `<span class="chip duplicado" title="Puede ser el mismo cliente que otra ficha: ábrela y mira la ficha">¿Duplicado?</span>` : ""}</div>
      ${l.crm && l.estado !== "descartado" ? `<div class="ct-nota" title="${NIVEL[l.crm.nivel]}">${barra(l)}<em>${l.crm.puntos} %</em></div>` : ""}
    </div>`;
  };
  const filtrados = filtrarLista(leads);
  // Coincidencias de la búsqueda que no están entre los contactos recientes cargados
  const q = $("#buscar-leads").value.trim();
  const cargados = new Set(estado.leads.map((l) => l.id));
  const antiguos = q && busquedaServidor.q === q ? filtrarLista(busquedaServidor.leads.filter((l) => !cargados.has(l.id)), true) : [];
  const hayFiltro = q || $("#filtro-leads").value;
  $("#leads").innerHTML = filtrados.length || antiguos.length
    ? filtrados.map(tarjetaLead).join("") + (antiguos.length ? `<div class="lista-separador">Más antiguos</div>${antiguos.map(tarjetaLead).join("")}` : "")
    : hayFiltro
    ? `<div class="vacio">Ningún contacto coincide.${$("#filtro-leads").value ? "<br>Prueba con «Todos»." : ""}</div>`
    : soloMios() && estado.leads.length
    ? `<div class="vacio">No tienes contactos asignados.<br>Desmarca «Solo mis contactos» para ver los de toda la agencia.</div>`
    : `<div class="vacio">Sin contactos todavía.${agencia.modoDemo ? "<br>Pulsa «Simular» → «Llega un lead de portal»." : "<br>Aparecerán aquí en cuanto escriba alguien, o apunta uno con «+ Nuevo»."}</div>`;

  // El contacto abierto se sigue viendo aunque no sea tuyo (p. ej. desde un aviso)
  const lead = leadAbierto();
  pintarChat(lead);
  pintarFicha(lead);
  asegurarDetalle();

  const ahora = Date.now();
  const proximas = visitas.filter((v) => v.estado !== "cancelada" && Date.parse(v.fin) > ahora).sort((a, b) => a.inicio.localeCompare(b.inicio));
  $("#agenda").innerHTML = proximas.length ? proximas.map((v) => {
    const l = leads.find((x) => x.id === v.leadId);
    return `<div class="visita"><b>${fmtHora(v.inicio)}</b> · ${esc(refVisita(v.ref))}<br>${esc(l?.nombre ?? "")} · ${esc(l?.telefono ?? "")}<br><span class="modo">con ${esc(nombreComercial(v.comercialId))}</span>
      <div class="visita-acciones"><button data-cambiar="${v.id}">Cambiar hora</button> <button data-cancelar="${v.id}" title="Cancelar la visita y liberar el hueco">Cancelar</button></div></div>`;
  }).join("") : `<div class="vacio">Sin visitas agendadas.</div>`;

  $("#avisos").innerHTML = avisos.length ? avisos.map((a) => {
    const tipo = { resumen: "Resumen", visita: "Visita", humano: "Requiere persona", captacion: "Captación: propietario", queja: "Queja de un cliente", privacidad: "Petición de privacidad" }[a.tipo];
    const c = nombreComercial(a.comercialId);
    return `<div class="aviso ${a.urgencia}"><div class="tipo">${tipo}${c ? " · para " + esc(c) : ""} · ${fmtHora(a.en)}</div>${esc(a.texto)}</div>`;
  }).join("") : `<div class="vacio">Aquí llegan los avisos al comercial.</div>`;

  $("#modo").innerHTML = `Modelo: ${esc(modo.modelo)} · WhatsApp: ${modo.whatsappReal ? "conectado" : "simulado"} · Telegram: ${modo.telegramBot ? "@" + esc(modo.telegramBot) : "sin conectar"} · Facebook: ${modo.paginaFacebook ? esc(modo.paginaFacebook) : "sin conectar"} · Instagram: ${modo.instagram ? "@" + esc(modo.instagram) : "sin conectar"} · Email saliente: ${modo.emailReal ? "real" : "simulado"}`;
}

/** Texto de la plantilla tal como lo recibirá el cliente. */
function rellenarPlantillaVista(texto, lead) {
  const i = estado.inmuebles.find((x) => x.ref === lead?.inmuebleRef);
  const piso = i ? i.titulo.replace(/^Alquiler: /, "el ") : "el inmueble";
  return texto.replace(/\{\{1\}\}/g, (lead?.nombre ?? "").split(" ")[0]).replace(/\{\{2\}\}/g, piso);
}
function opcionesPlantilla(vacia) {
  const ps = estado.agencia.plantillas ?? [];
  return (vacia ? `<option value="">${esc(vacia)}</option>` : "") + ps.map((p) => `<option value="${esc(p.nombre)}">${esc(p.nombre.replace(/_/g, " "))}</option>`).join("");
}
function pintarComposerPlantilla(lead, visible) {
  const caja = $("#composer-plantilla");
  caja.hidden = !visible;
  if (!visible) return;
  const ps = estado.agencia.plantillas ?? [];
  const nunca = !lead.mensajes.some((m) => m.de === "lead" && m.canal === "whatsapp");
  $("#plantilla-motivo").textContent = ps.length
    ? `${nunca ? "Este contacto aún no te ha escrito por WhatsApp" : "Han pasado más de 24 h desde su último WhatsApp"}: Meta solo deja escribirle con una plantilla aprobada. Cuando conteste, podrás escribir lo que quieras.`
    : "Han pasado más de 24 h desde su último WhatsApp y no hay plantillas aprobadas que se puedan enviar a mano. Añádelas en Configuración o llámale.";
  const sel = $("#sel-plantilla");
  if (sel.dataset.lead !== lead.id || sel.options.length !== ps.length) {
    const previa = sel.value;
    sel.innerHTML = opcionesPlantilla();
    if (ps.some((p) => p.nombre === previa)) sel.value = previa;
    else if (ps.some((p) => p.nombre === "seguimiento_visita")) sel.value = "seguimiento_visita";
    sel.dataset.lead = lead.id;
  }
  sel.hidden = $("#enviar-plantilla").hidden = !ps.length;
  const p = ps.find((x) => x.nombre === sel.value);
  $("#vista-plantilla").textContent = p ? `Le llegará: «${rellenarPlantillaVista(p.texto, lead)}»` : "";
}
function pintarRapidas() {
  const rs = estado.agencia.respuestasRapidas ?? [];
  const sel = $("#sel-rapida");
  sel.hidden = !rs.length;
  const clave = JSON.stringify(rs.map((r) => r.titulo));
  if (sel.dataset.clave !== clave) {
    sel.innerHTML = `<option value="">Respuestas rápidas…</option>` + rs.map((r, i) => `<option value="${i}">${esc(r.titulo)}</option>`).join("");
    sel.dataset.clave = clave;
  }
}

// Buscador y filtros de Conversaciones. La búsqueda mira primero lo cargado y, desde 2 letras,
// pregunta también al servidor por contactos más antiguos.
let busquedaServidor = { q: "", leads: [] };
function filtrarLista(leads, sinTexto = false) {
  const q = sinTexto ? "" : $("#buscar-leads").value.trim().toLowerCase();
  const digitos = q.replace(/\D/g, "");
  const f = $("#filtro-leads").value;
  return leads.filter((l) => {
    if (q) {
      const texto = [l.nombre, l.email, l.inmuebleRef].filter(Boolean).join(" ").toLowerCase();
      const tel = String(l.telefono ?? "").replace(/\D/g, "");
      if (!texto.includes(q) && !(digitos.length >= 3 && tel.includes(digitos))) return false;
    }
    if (f === "esperando") return l.estado !== "descartado" && l.mensajes.at(-1)?.de === "lead";
    if (f === "humano") return l.estado === "humano";
    if (f === "caliente") return l.temperatura === "caliente";
    if (f === "visita") return l.estado === "visita_agendada";
    if (f === "baja") return l.estado === "descartado";
    return true;
  });
}
let temporizadorBusqueda = null;
$("#buscar-leads").addEventListener("input", () => {
  pintar();
  clearTimeout(temporizadorBusqueda);
  const q = $("#buscar-leads").value.trim();
  if (q.length < 2) return;
  temporizadorBusqueda = setTimeout(async () => {
    const leads = await A(`/buscar?q=${encodeURIComponent(q)}`).catch(() => []);
    if ($("#buscar-leads").value.trim() !== q) return;
    busquedaServidor = { q, leads };
    pintar();
  }, 300);
});
$("#filtro-leads").addEventListener("change", () => pintar());

// La lista solo trae el último mensaje de cada contacto. La conversación abierta se pide entera
// al abrirla y otra vez cuando cambia su versión (mensaje nuevo o no entregado).
let detalle = null; // { id, version, lead }
let pidiendoDetalle = null;
function leadAbierto() {
  if (!actual) return undefined;
  // Si la ficha abierta se ha unido en otra, se sigue en la que queda
  const unidoA = estado.absorbidos?.[actual];
  if (unidoA && !estado.leads.some((l) => l.id === actual)) {
    actual = unidoA;
    detalle = null;
    const url = new URL(location.href);
    url.searchParams.set("lead", unidoA);
    history.replaceState(null, "", url);
  }
  const r = estado.leads.find((l) => l.id === actual);
  if (!r) return detalle?.id === actual ? detalle.lead : undefined;
  if (detalle?.id === r.id) return { ...r, mensajes: detalle.lead.mensajes, uniones: detalle.lead.uniones, duplicados: detalle.lead.duplicados };
  return { ...r, cargando: true };
}
async function asegurarDetalle() {
  const id = actual;
  if (!id) return;
  const r = estado.leads.find((l) => l.id === id);
  if (detalle?.id === id && (!r || detalle.version === r.version)) return;
  const clave = `${id}:${r?.version ?? ""}`;
  if (pidiendoDetalle === clave) return;
  pidiendoDetalle = clave;
  try {
    const l = await A(`/leads/${id}`);
    if (actual !== id) return;
    detalle = { id, version: l.version, lead: l };
    const abierto = leadAbierto();
    pintarChat(abierto);
    if (!estado.leads.some((x) => x.id === id)) pintarFicha(abierto);
    else pintarUniones(abierto);
  } catch (e) {
    // Se ha unido en otra ficha: se abre esa
    if (e?.unidoA && actual === id) return abrirLead(e.unidoA);
    // Contacto borrado o sin acceso: se queda como estaba
  } finally {
    if (pidiendoDetalle === clave) pidiendoDetalle = null;
  }
}

// Canales de la ficha por los que se le puede escribir, y el elegido para contestar en cada contacto
const canalElegido = new Map();
const canalesFicha = (l) => [l.telefono && "whatsapp", l.email && "email", l.telegramChatId && "telegram", l.messengerId && "messenger", l.instagramId && "instagram"].filter(Boolean);
const ventanaAbierta = (l, c) => (["whatsapp", "messenger", "instagram"].includes(c) ? l.ventanas?.[c] !== false : true);
function canalDeRespuesta(l) {
  const disponibles = canalesFicha(l);
  const elegido = canalElegido.get(l.id);
  if (elegido && disponibles.includes(elegido)) return elegido;
  if (!disponibles.length || (disponibles.includes(l.canal) && ventanaAbierta(l, l.canal))) return l.canal;
  // Si por su último canal ya no se puede, se propone otro abierto de su ficha
  return disponibles.find((c) => ventanaAbierta(l, c) && c !== "whatsapp") ?? (disponibles.includes(l.canal) ? l.canal : disponibles[0]);
}
$("#canal-respuesta").addEventListener("change", (e) => {
  if (!actual) return;
  canalElegido.set(actual, e.target.value);
  pintarChat(leadAbierto());
});

function pintarChat(lead) {
  if (!lead) {
    $("#chat-nombre").textContent = "Elige un contacto";
    $("#chat-sub").textContent = "";
    $("#chat-acciones").innerHTML = "";
    $("#mensajes").innerHTML = "";
    $("#composer").hidden = true;
    $("#composer-plantilla").hidden = true;
    $("#composer-ayudas").hidden = true;
    $("#responder-por").hidden = true;
    return;
  }
  const demo = estado.agencia.modoDemo;
  // Sin respuesta automática en el plan, siempre contesta una persona (con la respuesta sugerida)
  const manual = !tieneF("ia_autonoma");
  const humano = lead.estado === "humano" || manual || enPausa(lead);
  $("#chat-nombre").textContent = nombreLead(lead);
  $("#chat-sub").textContent = [lead.telefono, lead.email, "desde " + lead.origen, enPausa(lead) ? "hoy lo llevas tú desde el móvil" : ""].filter(Boolean).join(" · ");
  $("#chat-acciones").innerHTML = manual
    ? ""
    : humano
    ? `<button id="devolver">Devolver al asistente</button>`
    : lead.estado !== "descartado" ? `<button id="tomar" title="El asistente deja de contestar y respondes tú">Tomar la conversación</button>` : "";

  // En una ficha con varios canales, cada mensaje dice por cuál llegó o salió cuando cambia
  const variosCanales = !lead.cargando && new Set(lead.mensajes.filter((m) => m.de !== "sistema").map((m) => m.canal)).size > 1;
  let canalPrevio = null;
  const msgs = lead.cargando ? [`<div class="vacio">Cargando conversación…</div>`] : lead.mensajes.map((m) => {
    const union = m.de === "sistema" && /^(🔗|✂)/.test(m.texto);
    const clases = ["msg", m.de, m.canal === "email" ? "email" : "", union ? "union" : ""].join(" ");
    const cambia = variosCanales && m.de !== "sistema" && m.canal !== canalPrevio;
    if (m.de !== "sistema") canalPrevio = m.canal;
    const etiqueta = cambia ? `<div class="canal-msg canal-${m.canal}">vía ${NOMBRE_CANAL[m.canal] ?? m.canal}</div>` : "";
    const quien = { lead: lead.nombre ?? "Cliente", agente: "Asistente", comercial: "Comercial", sistema: "Sistema" }[m.de];
    const cab = m.canal === "email" ? `<div class="meta">✉ ${esc(quien)}${m.asunto ? " · " + esc(m.asunto) : ""}</div>` : m.de === "comercial" ? `<div class="meta">Comercial</div>` : "";
    const pl = m.plantilla ? `<div class="plantilla">Plantilla de WhatsApp aprobada: ${esc(m.plantilla)}</div>` : "";
    const fotos = m.adjuntos?.length ? `<div class="adjuntos">${m.adjuntos.map((a) => {
      if (a.tipo !== "archivo") return `<a href="${urlFoto(a.id)}" target="_blank" rel="noopener"><img src="${urlFoto(a.id)}" alt="" loading="lazy" /></a>`;
      const url = `/api/agencias/${agenciaId}/archivos/${a.id}`;
      return /^image\//.test(a.mime)
        ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Foto del cliente" loading="lazy" /></a>`
        : `<a class="archivo" href="${url}" target="_blank" rel="noopener">📄 ${esc(a.nombre || (a.mime === "application/pdf" ? "Documento PDF" : "Archivo"))}</a>`;
    }).join("")}</div>` : "";
    const fallo = m.error ? `<div class="no-entregado">⚠ No entregado: ${esc(m.error)}</div>` : "";
    return `<div class="${clases}">${etiqueta}${pl}${cab}${fotos}${formato(m.texto)}${fallo}<span class="hora">${new Date(m.en).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}</span></div>`;
  });
  const ult = lead.cargando ? null : lead.mensajes.at(-1);
  if (ult?.de === "lead" && !manual && !["humano", "descartado"].includes(lead.estado)) msgs.push(`<div class="escribiendo">${esc(estado.agencia.asistente)} está escribiendo…</div>`);
  $("#mensajes").innerHTML = msgs.join("");
  const sc = $("#mensajes").parentElement;
  sc.scrollTop = sc.scrollHeight;

  // Con la conversación en manos de una persona se responde como agencia.
  // En modo demo, si la lleva el asistente, se escribe como si fuera el cliente.
  // Canal por el que se contesta: el último por el que escribió, u otro de su ficha si se elige
  const canalR = canalDeRespuesta(lead);
  const disponibles = canalesFicha(lead);
  $("#responder-por").hidden = !humano || lead.cargando || disponibles.length < 2;
  if (humano && disponibles.length > 1) {
    $("#canal-respuesta").innerHTML = disponibles.map((c) => `<option value="${c}" ${c === canalR ? "selected" : ""}>${NOMBRE_CANAL[c]}${ventanaAbierta(lead, c) ? "" : c === "whatsapp" ? " (solo plantilla)" : " (más de 24 h)"}</option>`).join("");
  }
  // Pasadas 24 h desde su último WhatsApp (o si aún no ha escrito), Meta solo deja enviar plantillas
  const soloPlantilla = humano && canalR === "whatsapp" && !ventanaAbierta(lead, "whatsapp");
  // Messenger e Instagram no tienen plantillas: pasadas 24 h no se le puede contestar por ahí
  const cerrada = humano && ["messenger", "instagram"].includes(canalR) && !ventanaAbierta(lead, canalR);
  $("#composer-cerrado").hidden = !cerrada;
  if (cerrada) {
    const red = NOMBRE_CANAL[canalR];
    const otra = disponibles.length > 1 ? "Elige otro canal arriba para escribirle." : [lead.telefono && "Puedes llamarle o escribirle por WhatsApp", lead.email && "escribirle un email"].filter(Boolean).join(" o ");
    $("#composer-cerrado").textContent = `Han pasado más de 24 h desde su último mensaje por ${red} y Meta ya no deja contestarle por ahí. ${otra ? (otra.endsWith(".") ? otra : otra + ".") : "Cuando vuelva a escribir, podrás contestarle."}`;
  }
  $("#composer").hidden = soloPlantilla || cerrada || (!humano && !demo);
  $("#composer-ayudas").hidden = !humano || soloPlantilla || cerrada;
  pintarComposerPlantilla(lead, soloPlantilla);
  pintarRapidas();
  $("#canal").hidden = humano;
  $("#texto").placeholder = humano ? "Responde como agencia…" : "Escribe como el cliente (simulación)…";
  if (!humano) $("#canal").value = lead.canal;
  $("#canal").querySelector('[value="whatsapp"]').disabled = !lead.telefono;
  $("#canal").querySelector('[value="email"]').disabled = !lead.email;
  $("#canal").querySelector('[value="telegram"]').disabled = !lead.telegramChatId;
  $("#canal").querySelector('[value="messenger"]').disabled = !lead.messengerId;
  $("#canal").querySelector('[value="instagram"]').disabled = !lead.instagramId;
  pintarBorrador(lead, humano && !soloPlantilla && !cerrada);
}

// Respuesta sugerida que dejó el asistente (plan sin respuesta automática): se carga en la caja
// para revisarla y enviarla. Solo una vez por borrador, para no pisar lo que se esté escribiendo.
const borradorCargado = new Map();
function pintarBorrador(lead, puedeEscribir) {
  const hay = Boolean(lead.borrador) && puedeEscribir;
  $("#aviso-borrador").hidden = !hay;
  if (!hay) return;
  const clave = `${lead.id}|${lead.borradorEn}`;
  if (borradorCargado.get(lead.id) === clave) return;
  borradorCargado.set(lead.id, clave);
  const t = $("#texto");
  if (!t.value.trim()) {
    t.value = lead.borrador;
    ajustarTexto();
  }
}

function pintarFicha(lead) {
  $("#editar-lead").hidden = !lead;
  $("#ficha-extra").hidden = !lead;
  if (!lead) { $("#ficha").innerHTML = `<div class="vacio">La ficha del contacto aparece aquí.</div>`; return; }
  const i = estado.inmuebles.find((x) => x.ref === lead.inmuebleRef);
  const cual = Object.entries(lead.cualificacion ?? {});
  const tel = lead.telefono ? `<a href="tel:${esc(lead.telefono.replace(/[^\d+]/g, ""))}">${esc(lead.telefono)}</a>` : "";
  const mail = lead.email ? `<a href="mailto:${esc(lead.email)}">${esc(lead.email)}</a>` : "";
  $("#ficha").innerHTML = `<dl class="ficha">
    ${lead.crm ? `<dt>Intención</dt><dd><span class="nivel ${lead.crm.nivel}">${NIVEL[lead.crm.nivel]}</span><div class="ct-nota">${barra(lead)}<em>${lead.crm.puntos} %</em></div></dd>
    <dt>Siguiente paso</dt><dd>${esc(lead.crm.siguientePaso)}</dd>` : ""}
    <dt>Contacto</dt><dd><b>${esc(lead.nombre ?? "–")}</b> ${lead.temperatura ? `<span class="chip ${lead.temperatura}">${lead.temperatura}</span>` : ""}<br>${tel} ${mail}</dd>
    <dt>Etapa</dt><dd>${esc(nombreEstado[lead.estado] ?? lead.estado)}</dd>
    <dt>Inmueble</dt><dd>${i ? `${esc(i.ref)} · ${esc(i.titulo)}` : "–"}</dd>
    <dt>Comercial</dt><dd>${esc(nombreComercial(lead.comercialId) || "–")}</dd>
    ${cual.map(([k, v]) => `<dt>${esc(etiquetaPregunta(k))}</dt><dd>${esc(v)}</dd>`).join("")}
    ${lead.notas ? `<dt>Notas del asistente</dt><dd>${esc(lead.notas)}</dd>` : ""}
  </dl><div class="fila-botones">${esAdmin() ? `<button id="operacion-lead" title="Venta o alquiler cerrado con este contacto">Registrar operación</button>${lead.telefono && estado.modo?.whatsappCompartido ? `<button id="personal-lead" title="Familia, amigos o proveedores: el asistente deja de contestarle y la conversación sale del CRM">Es personal</button>` : ""}<button id="borrar-lead" title="Si el contacto pide que borréis sus datos">Borrar contacto y sus datos</button>` : ""}</div>`;
  pintarVisitasLead(lead);
  pintarUniones(lead);
  cargarNotas(lead);
  pintarBusquedas(lead);
  cargarEncajan(lead);
}

// Ficha única: fichas ya unidas en esta (se pueden separar) y posibles duplicados (se pueden unir)
function pintarUniones(lead) {
  const caja = $("#union-lead");
  if (!caja) return;
  const uniones = Array.isArray(lead?.uniones) ? lead.uniones : [];
  const dups = Array.isArray(lead?.duplicados) ? lead.duplicados : [];
  $("#union-titulo").hidden = caja.hidden = !uniones.length && !dups.length;
  const canalesTxt = (cs, c) => (cs?.length ? cs : [c]).map((x) => NOMBRE_CANAL[x] ?? x).join(" + ");
  const motivoUnion = { telefono: "mismo teléfono", email: "mismo email", manual: "unidas a mano" };
  caja.innerHTML = [
    ...uniones.map((u) => `<div class="union-fila">
      <div>🔗 <b>${esc(u.nombre ?? "Sin nombre")}</b> · ${esc(NOMBRE_CANAL[u.canal] ?? u.canal)}<br><span class="modo">${esc(motivoUnion[u.motivo] ?? u.motivo)}${u.quien ? " · " + esc(u.quien) : " · automático"} · ${fmtHora(u.en)}</span></div>
      <button type="button" class="pequeno" data-separar="${u.id}" title="Si se unió por error: vuelve a ser otro contacto con su conversación">Separar</button></div>`),
    ...dups.map((d) => `<div class="union-fila posible">
      <div>¿Es la misma persona que <b>${esc(d.nombre ?? d.telefono ?? d.email ?? "este contacto")}</b> · ${esc(canalesTxt(d.canales, d.canal))}?<br><span class="modo">${esc(d.motivos.join(" · "))}</span></div>
      <div class="union-botones"><button type="button" class="pequeno primario" data-unir="${d.id}" title="Una sola ficha y una sola conversación">Unir</button><button type="button" class="pequeno" data-distintos="${d.id}">No es la misma</button><button type="button" class="pequeno" data-ver="${d.id}">Ver</button></div></div>`),
  ].join("");
}
$("#union-lead").addEventListener("click", seguro(async (e) => {
  const b = e.target.closest("button");
  if (!b || !actual) return;
  if (b.dataset.ver) return abrirLead(b.dataset.ver);
  if (b.dataset.unir) {
    if (!confirm("¿Unir las dos fichas? Quedará un solo cliente con toda la conversación. Si te equivocas, podrás separarlas.")) return;
    const r = await A(`/leads/${actual}/unir`, "POST", { con: b.dataset.unir });
    aviso("Fichas unidas: ahora es un solo cliente");
    detalle = null;
    return abrirLead(r.principalId);
  }
  if (b.dataset.distintos) {
    await A(`/leads/${actual}/distintos`, "POST", { con: b.dataset.distintos });
    aviso("Hecho: no se volverán a proponer como la misma persona");
  }
  if (b.dataset.separar) {
    if (!confirm("¿Separar esta ficha? Volverá a ser otro contacto con su conversación y no se unirán solas otra vez.")) return;
    await A(`/uniones/${b.dataset.separar}/separar`, "POST");
    aviso("Fichas separadas");
  }
  detalle = null;
  pintar();
}));

// Las visitas de valoración a la vivienda de un propietario se guardan con esta referencia
const refVisita = (ref) => (ref === "VALORACION" ? "Valoración de su vivienda" : ref);
Object.assign(etiquetas, {
  propietario_operacion: "Propietario: quiere", propietario_direccion: "Dirección de su vivienda", propietario_barrio: "Barrio de su vivienda",
  propietario_m2: "Metros de su vivienda", propietario_habitaciones: "Habitaciones de su vivienda", propietario_estado: "Estado de su vivienda",
  propietario_plazo: "Plazo para vender o alquilar", propietario_precio: "Precio que espera",
});
const etiquetaPregunta = (k) => etiquetas[k] ?? (k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " "));

function pintarVisitasLead(lead) {
  const ahora = Date.now();
  const suyas = estado.visitas.filter((v) => v.leadId === lead.id).sort((a, b) => b.inicio.localeCompare(a.inicio));
  $("#visitas-lead").innerHTML = suyas.length ? suyas.map((v) => {
    const empezada = Date.parse(v.inicio) <= ahora;
    const acciones = empezada
      ? `<span class="resultado" role="group" aria-label="¿Cómo fue?"><button data-resultado="hecha" data-visita="${v.id}" class="${v.resultado === "hecha" ? "activo" : ""}">Hecha</button><button data-resultado="no_vino" data-visita="${v.id}" class="${v.resultado === "no_vino" ? "activo" : ""}">No vino</button></span>`
      : `<button data-cambiar="${v.id}">Cambiar hora</button> <button data-cancelar="${v.id}">Cancelar</button>`;
    const opinion = v.opinion ? `<div class="opinion-visita"><b>Le pareció</b> (interés ${esc(v.interes ?? "")}): ${esc(v.opinion)}</div>` : "";
    return `<div class="visita ${v.resultado ?? ""}"><b>${fmtHora(v.inicio)}</b> · ${esc(refVisita(v.ref))}<br><span class="modo">con ${esc(nombreComercial(v.comercialId))}${empezada && !v.resultado ? " · ¿cómo fue?" : ""}</span>${opinion}<div class="visita-acciones">${acciones}</div></div>`;
  }).join("") : `<div class="vacio">Sin visitas. Cuando el asistente agende una, aparece aquí.</div>`;
}

// Búsquedas guardadas (como las demandas de InmoPC): un contacto puede tener varias
function textoBusqueda(b) {
  const partes = [b.operacion === "alquiler" ? "Alquiler" : "Compra", b.tipo ? esc(b.tipo).toLowerCase() : ""];
  if (b.precioMax) partes.push(`hasta ${fmtEuros(b.precioMax)}${b.operacion === "alquiler" ? "/mes" : ""}`);
  if (b.habitacionesMin) partes.push(`${b.habitacionesMin}+ dorm.`);
  partes.push(b.zonas?.length ? `en ${esc(b.zonas.join(", "))}` : "cualquier zona");
  return partes.filter(Boolean).join(" · ");
}
function pintarBusquedas(lead) {
  const bs = lead.busquedas ?? [];
  $("#busquedas-lead").innerHTML = bs.length ? bs.map((b) => `<div class="busqueda"><div><b>${textoBusqueda(b)}</b>${b.notas ? `<br><small class="modo">${esc(b.notas)}</small>` : ""}</div><button class="enlace" data-borrar-busqueda="${esc(b.id)}">Quitar</button></div>`).join("")
    : `<div class="vacio">Sin búsquedas guardadas. Añade lo que pide (tipo, precio, dormitorios y zonas) y se cruzará con cada piso que entre o baje de precio.</div>`;
  const barrios = [...new Set(estado.inmuebles.map((i) => i.barrio).filter(Boolean))].sort();
  $("#zonas-busqueda").innerHTML = barrios.map((b) => `<option value="${esc(b)}">`).join("");
}
async function guardarBusquedas(busquedas) {
  const r = await A(`/leads/${actual}/busquedas`, "PUT", { busquedas });
  const lead = estado.leads.find((l) => l.id === actual);
  if (!lead) return;
  lead.busquedas = r.busquedas;
  pintarBusquedas(lead);
  cargarEncajan(lead, true);
}
$("#form-busqueda").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  if (!actual) return;
  const f = e.target.elements;
  const num = (v) => (v.trim() === "" ? undefined : Number(v));
  const nueva = {
    operacion: f.operacion.value,
    tipo: f.tipo.value.trim() || undefined,
    precioMax: num(f.precioMax.value),
    habitacionesMin: num(f.habitacionesMin.value),
    zonas: f.zonas.value.split(",").map((z) => z.trim()).filter(Boolean),
    notas: f.notas.value.trim() || undefined,
  };
  const lead = estado.leads.find((l) => l.id === actual);
  await guardarBusquedas([...(lead?.busquedas ?? []), nueva]);
  e.target.reset();
  $("#nueva-busqueda").open = false;
}));
$("#busquedas-lead").addEventListener("click", seguro(async (e) => {
  const id = e.target.dataset.borrarBusqueda;
  if (!id || !actual || !confirm("¿Quitar esta búsqueda?")) return;
  const lead = estado.leads.find((l) => l.id === actual);
  await guardarBusquedas((lead?.busquedas ?? []).filter((b) => b.id !== id));
}));

// Notas del equipo: se piden al abrir la ficha y cuando cambia el número de notas
const notasCargadas = { lead: null, n: -1 };
async function cargarNotas(lead, forzar = false) {
  if (!forzar && notasCargadas.lead === lead.id && notasCargadas.n === lead.notasEquipo) return;
  if (notasCargadas.lead !== lead.id) $("#notas-lead").innerHTML = "";
  notasCargadas.lead = lead.id;
  notasCargadas.n = lead.notasEquipo;
  const lista = await A(`/leads/${lead.id}/notas`).catch(() => null);
  if (!lista || actual !== lead.id) return;
  $("#notas-lead").innerHTML = lista.map((n) => {
    const puede = esAdmin() || n.autorId === yo.usuario.id;
    return `<div class="nota"><div class="nota-cab"><b>${esc(n.autor)}</b> · ${fechaCorta(n.en)}${puede ? ` <button class="enlace" data-borrar-nota="${n.id}">Borrar</button>` : ""}</div>${esc(n.texto)}</div>`;
  }).join("");
}
$("#form-nota").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  const t = e.target.elements.texto;
  const texto = t.value.trim();
  if (!texto || !actual) return;
  await A(`/leads/${actual}/notas`, "POST", { texto });
  t.value = "";
  const lead = estado.leads.find((l) => l.id === actual);
  if (lead) await cargarNotas(lead, true);
}));
$("#form-nota textarea").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("#form-nota").requestSubmit();
});
$("#notas-lead").addEventListener("click", seguro(async (e) => {
  const id = e.target.dataset.borrarNota;
  if (!id || !confirm("¿Borrar esta nota?")) return;
  await A(`/leads/${actual}/notas/${id}`, "DELETE", {});
  const lead = estado.leads.find((l) => l.id === actual);
  if (lead) await cargarNotas(lead, true);
}));

$("#ficha").addEventListener("click", seguro(async (e) => {
  if (e.target.id === "operacion-lead" && actual) return abrirOperacion(estado.leads.find((l) => l.id === actual));
  if (e.target.id === "personal-lead" && actual) {
    if (!confirm("El asistente no volverá a contestar a este número y su conversación se borra del CRM. Podrás quitarlo de los contactos personales en Canales. ¿Seguir?")) return;
    await A(`/leads/${actual}/personal`, "POST", {});
    aviso("Marcado como personal");
    actual = null;
    irAPaso("lista");
    return cargar();
  }
  if (e.target.id !== "borrar-lead" || !actual) return;
  if (!confirm("Se borrarán el contacto, su conversación, sus visitas y sus avisos. No se puede deshacer. ¿Seguir?")) return;
  await A(`/leads/${actual}`, "DELETE", {});
  actual = null;
  irAPaso("lista");
  cargar();
}));

// Editar la ficha a mano
const ETAPAS_EDITABLES = [["nuevo", "Nuevo"], ["conversando", "Conversando"], ["cualificado", "Cualificado"], ["descartado", "Baja (no le interesa)"]];
// Contacto que se está editando: el abierto en Conversaciones o uno de la pestaña Clientes
let leadEditando = null;
function abrirEditarLead(lead = estado.leads.find((l) => l.id === actual)) {
  if (!lead) return;
  leadEditando = lead;
  const f = $("#form-lead");
  f.reset();
  $("#error-lead").textContent = "";
  for (const k of ["nombre", "telefono", "email"]) f.elements[k].value = lead[k] ?? "";
  f.elements.temperatura.value = lead.temperatura ?? "";
  const fija = !ETAPAS_EDITABLES.some(([v]) => v === lead.estado);
  $("#lead-estado").innerHTML = (fija ? `<option value="" selected>${esc(nombreEstado[lead.estado])} (sin cambiar)</option>` : "") +
    ETAPAS_EDITABLES.map(([v, t]) => `<option value="${v}" ${v === lead.estado ? "selected" : ""}>${t}</option>`).join("");
  $("#lead-ayuda-estado").textContent = lead.estado === "humano"
    ? "Ahora lo lleva una persona. Si eliges otra etapa, el asistente vuelve a contestarle."
    : lead.estado === "visita_agendada" ? "Tiene visita: para moverle de etapa, cambia o cancela antes la visita." : "";
  $("#lead-comercial").innerHTML = `<option value="">Sin comercial</option>` + estado.comerciales.filter((c) => c.activo || c.id === lead.comercialId)
    .map((c) => `<option value="${c.id}" ${c.id === lead.comercialId ? "selected" : ""}>${esc(c.nombre)}</option>`).join("");
  $("#lead-inmueble").innerHTML = `<option value="">Ninguno</option>` + estado.inmuebles
    .map((i) => `<option value="${esc(i.ref)}" ${i.ref === lead.inmuebleRef ? "selected" : ""}>${esc(i.ref)} · ${esc(i.titulo)}</option>`).join("");
  const preguntas = estado.agencia.preguntas ?? [];
  const ids = [...new Set([...preguntas.map((p) => p.id), ...Object.keys(lead.cualificacion ?? {})])];
  $("#lead-preguntas").innerHTML = ids.map((id) => {
    const p = preguntas.find((x) => x.id === id);
    return `<div class="campo"><label title="${esc(p?.pregunta ?? "")}">${esc(etiquetaPregunta(id))}</label><input data-pregunta="${esc(id)}" maxlength="300" value="${esc(lead.cualificacion?.[id] ?? "")}" /></div>`;
  }).join("");
  $("#dlg-lead").showModal();
}
$("#editar-lead").addEventListener("click", () => abrirEditarLead());
$("#form-lead").addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "ok") return;
  e.preventDefault();
  const lead = leadEditando;
  if (!lead) return $("#dlg-lead").close();
  const f = e.target.elements;
  const datos = {
    nombre: f.nombre.value, telefono: f.telefono.value, email: f.email.value.trim(),
    temperatura: f.temperatura.value || null, comercialId: f.comercialId.value || null, inmuebleRef: f.inmuebleRef.value || null,
    cualificacion: Object.fromEntries($$("#lead-preguntas [data-pregunta]").map((x) => [x.dataset.pregunta, x.value.trim()])),
  };
  if (f.estado.value && f.estado.value !== lead.estado) datos.estado = f.estado.value;
  try {
    const r = await A(`/leads/${lead.id}`, "PATCH", datos);
    $("#dlg-lead").close();
    if (r?.unidoA || (r?.id && r.id !== lead.id)) {
      aviso("Ficha guardada. Ya había otra ficha con ese teléfono o email: se han unido en un solo cliente");
      detalle = null;
      if (actual === lead.id) abrirLead(r.unidoA ?? r.id);
    } else aviso("Ficha guardada");
    if ($("#dlg-cliente").open && clienteAbierto?.id === lead.id) abrirCliente(lead.id);
  } catch (err) {
    $("#error-lead").textContent = err.message;
  }
});

// Visitas: cambiar la hora, cancelar y marcar cómo fue
const aLocal = (iso) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
function abrirCambiarVisita(id) {
  const v = estado.visitas.find((x) => x.id === id);
  if (!v) return;
  const l = estado.leads.find((x) => x.id === v.leadId);
  const f = $("#form-visita");
  f.reset();
  f.dataset.id = id;
  $("#error-visita").textContent = "";
  $("#visita-info").textContent = `${l ? nombreLead(l) + " · " : ""}${v.ref} con ${nombreComercial(v.comercialId)}. Ahora: ${fmtHora(v.inicio)}.`;
  f.elements.inicio.value = aLocal(v.inicio);
  f.elements.inicio.min = aLocal(new Date().toISOString());
  $("#dlg-visita").showModal();
}
$("#form-visita").addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "ok") return;
  e.preventDefault();
  try {
    await A(`/visitas/${e.target.dataset.id}`, "PUT", { inicio: new Date(e.target.elements.inicio.value).toISOString() });
    $("#dlg-visita").close();
    aviso("Visita cambiada");
  } catch (err) {
    $("#error-visita").textContent = err.message;
  }
});
const accionesVisita = seguro(async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.cambiar) return abrirCambiarVisita(b.dataset.cambiar);
  if (b.dataset.resultado) {
    const v = estado.visitas.find((x) => x.id === b.dataset.visita);
    await A(`/visitas/${b.dataset.visita}/resultado`, "POST", { resultado: v?.resultado === b.dataset.resultado ? null : b.dataset.resultado });
    return;
  }
  if (b.dataset.cancelar && confirm("¿Cancelar esta visita? El hueco queda libre. Al contacto no se le avisa solo: escríbele tú o pídeselo al asistente.")) {
    await A(`/visitas/${b.dataset.cancelar}/cancelar`, "POST");
  }
});
$("#visitas-lead").addEventListener("click", accionesVisita);
$("#agenda").addEventListener("click", accionesVisita);

$("#leads").addEventListener("click", (e) => {
  const el = e.target.closest(".lead");
  if (el) abrirLead(el.dataset.id);
});

// En el móvil se ve una cosa cada vez: la lista, la conversación o la ficha.
// En pantallas medianas, la ficha sustituye a la conversación cuando se pide.
function irAPaso(paso) {
  $("#v-conversaciones").dataset.paso = paso;
  if (paso !== "lista") $("#v-conversaciones").scrollTop = 0;
}
// Lo escrito en la caja es de cada contacto: al cambiar de conversación se guarda y se recupera,
// para que un texto pensado para uno no se envíe nunca a otro.
const textoPorLead = new Map();
function abrirLead(id, paso = "chat") {
  if (id !== actual) {
    const t = $("#texto");
    if (actual) {
      if (t.value.trim()) textoPorLead.set(actual, t.value);
      else textoPorLead.delete(actual);
    }
    t.value = textoPorLead.get(id) ?? "";
    ajustarTexto();
    // Al volver a un contacto con la caja vacía, su respuesta sugerida se carga otra vez
    if (!t.value) borradorCargado.delete(id);
  }
  actual = id;
  const url = new URL(location.href);
  url.searchParams.set("lead", id);
  history.replaceState(null, "", url);
  irAPaso(paso);
  pintar();
}
$("#volver-lista").addEventListener("click", () => irAPaso("lista"));
$("#ver-ficha").addEventListener("click", () => irAPaso("ficha"));
$("#volver-chat").addEventListener("click", () => irAPaso("chat"));

$("#chat-acciones").addEventListener("click", seguro(async (e) => {
  if (e.target.id === "devolver") await A(`/leads/${actual}/devolver`, "POST");
  if (e.target.id === "tomar") await A(`/leads/${actual}/pasar-a-persona`, "POST");
}));

const enviar = seguro(async () => {
  const texto = $("#texto").value.trim();
  const lead = estado.leads.find((l) => l.id === actual);
  if (!texto || !lead) return;
  $("#texto").value = "";
  textoPorLead.delete(lead.id);
  if (lead.estado === "humano" || enPausa(lead) || !tieneF("ia_autonoma")) return A(`/leads/${lead.id}/responder`, "POST", { texto, canal: canalDeRespuesta(leadAbierto() ?? lead) });
  if ($("#canal").value === "whatsapp") await A("/sim/whatsapp", "POST", { telefono: lead.telefono, nombre: lead.nombre, texto });
  else if ($("#canal").value === "telegram") await A("/sim/telegram", "POST", { chatId: lead.telegramChatId, nombre: lead.nombre, texto });
  else if ($("#canal").value === "messenger") await A("/sim/social", "POST", { canal: "messenger", id: lead.messengerId, nombre: lead.nombre, texto });
  else if ($("#canal").value === "instagram") await A("/sim/social", "POST", { canal: "instagram", id: lead.instagramId, nombre: lead.nombre, texto });
  else await A("/sim/email", "POST", { de: lead.email, nombre: lead.nombre, asunto: "Re: " + (lead.asuntoEmail ?? "Consulta"), texto });
});
$("#enviar").addEventListener("click", enviar);

$("#sel-plantilla").addEventListener("change", () => pintarComposerPlantilla(leadAbierto(), true));
$("#enviar-plantilla").addEventListener("click", seguro(async (e) => {
  const nombre = $("#sel-plantilla").value;
  if (!nombre || !actual) return;
  e.target.disabled = true;
  try {
    await A(`/leads/${actual}/plantilla`, "POST", { nombre });
    aviso("Plantilla enviada");
  } finally {
    e.target.disabled = false;
  }
}));
$("#sel-rapida").addEventListener("change", (e) => {
  const r = (estado.agencia.respuestasRapidas ?? [])[Number(e.target.value)];
  e.target.value = "";
  if (!r) return;
  const t = $("#texto");
  const lead = estado.leads.find((l) => l.id === actual);
  const texto = r.texto.replace(/\{nombre\}/gi, (lead?.nombre ?? "").split(" ")[0]);
  t.value = t.value.trim() ? `${t.value.trimEnd()}\n${texto}` : texto;
  t.focus();
  ajustarTexto();
});
$("#btn-sugerir").addEventListener("click", seguro(async (e) => {
  if (!actual) return;
  const b = e.currentTarget;
  const t = $("#texto");
  if (t.value.trim() && !confirm("¿Sustituir lo que has escrito por la respuesta sugerida?")) return;
  b.classList.add("cargando");
  const antes = b.textContent;
  b.textContent = "Redactando…";
  try {
    const { texto } = await A(`/leads/${actual}/sugerir`, "POST", {});
    t.value = texto;
    t.focus();
    ajustarTexto();
  } finally {
    b.classList.remove("cargando");
    b.textContent = antes;
  }
}));
// La caja crece con el texto (las sugerencias y respuestas rápidas pueden ser largas)
function ajustarTexto() {
  const t = $("#texto");
  t.style.height = "42px";
  if (t.value.includes("\n") || t.scrollHeight > 46) t.style.height = Math.min(t.scrollHeight + 2, 200) + "px";
}
$("#texto").addEventListener("input", ajustarTexto);

$("#solo-mios").addEventListener("change", (e) => {
  localStorage.setItem(claveSoloMios(), e.target.checked ? "1" : "0");
  pintar();
  if (vista === "crm") pintarCrm();
});

// Contacto apuntado a mano
$("#btn-nuevo-lead").addEventListener("click", () => {
  const f = $("#form-nuevo-lead");
  f.reset();
  $("#nuevo-lead-ref").innerHTML = `<option value="">(ninguno en concreto)</option>` + estado.inmuebles.map((i) => `<option value="${esc(i.ref)}">${esc(i.ref)} · ${esc(i.titulo)}</option>`).join("");
  const mio = yo.usuario.comercialId;
  $("#nuevo-lead-comercial").innerHTML = `<option value="">${mio ? "Yo" : "(sin asignar)"}</option>` + estado.comerciales.filter((c) => c.activo !== false && c.id !== mio).map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
  $("#nuevo-lead-plantilla").innerHTML = opcionesPlantilla("No, solo apuntarlo");
  $("#nuevo-lead-vista").textContent = "";
  $("#dlg-nuevo-lead").showModal();
});
$("#form-nuevo-lead").addEventListener("input", () => {
  const f = $("#form-nuevo-lead").elements;
  const p = (estado.agencia.plantillas ?? []).find((x) => x.nombre === f.plantilla.value);
  $("#nuevo-lead-vista").textContent = p
    ? (f.telefono.value.trim() ? `Le llegará: «${rellenarPlantillaVista(p.texto, { nombre: f.nombre.value.trim(), inmuebleRef: f.inmuebleRef.value })}»` : "Para escribirle por WhatsApp pon su teléfono.")
    : "";
});
$("#dlg-nuevo-lead").addEventListener("close", seguro(async () => {
  if ($("#dlg-nuevo-lead").returnValue !== "ok") return;
  const datos = Object.fromEntries(new FormData($("#form-nuevo-lead")));
  try {
    const r = await A("/leads", "POST", datos);
    if (r.aviso) aviso(r.aviso, true);
    else aviso(datos.plantilla ? "Contacto guardado y WhatsApp enviado" : "Contacto guardado");
    await cargar();
    mostrarVista("conversaciones");
    abrirLead(r.leadId);
  } catch (err) {
    // Si ya existe, se abre su ficha en lugar de duplicarlo
    const existente = /Ya existe/.test(err.message) && err.leadId;
    if (!existente) {
      aviso(err.message, true);
      $("#dlg-nuevo-lead").showModal();
      return;
    }
    aviso(err.message);
    mostrarVista("conversaciones");
    abrirLead(err.leadId);
  }
}));

// Menú «Simular» (modo demo): se cierra al elegir una opción o al pulsar fuera
$("#acciones-demo").addEventListener("click", (e) => {
  if (e.target.closest(".menu-simular-lista button")) $("#acciones-demo").open = false;
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#acciones-demo")) $("#acciones-demo").open = false;
});
$("#texto").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviar(); }
});

// Simulador (modo demo)
$("#escenario").innerHTML = ESCENARIOS.map((s, i) => `<option value="${i}">${esc(s.titulo)}</option>`).join("");
function rellenarEscenario(i) {
  const s = ESCENARIOS[i];
  const f = $("#form-portal");
  for (const k of ["portal", "nombre", "email", "telefono", "mensaje"]) f.elements[k].value = s[k];
  if (estado.inmuebles.some((x) => x.ref === s.ref)) f.elements.ref.value = s.ref;
}
$("#escenario").addEventListener("change", (e) => rellenarEscenario(e.target.value));
$("#btn-portal").addEventListener("click", () => {
  if (!estado.inmuebles.length) return aviso("Primero añade algún inmueble", true);
  $("#sel-ref").innerHTML = estado.inmuebles.map((i) => `<option value="${esc(i.ref)}">${esc(i.ref)} · ${esc(i.titulo)}${i.estado !== "disponible" ? " (" + i.estado + ")" : ""}</option>`).join("");
  rellenarEscenario($("#escenario").value || 0);
  $("#dlg-portal").showModal();
});
$("#dlg-portal").addEventListener("close", seguro(async () => {
  if ($("#dlg-portal").returnValue !== "ok") return;
  const { leadId } = await A("/sim/portal", "POST", Object.fromEntries(new FormData($("#form-portal"))));
  mostrarVista("conversaciones");
  abrirLead(leadId);
  cargar();
}));
$("#btn-wa").addEventListener("click", () => $("#dlg-wa").showModal());
$("#dlg-wa").addEventListener("close", seguro(async () => {
  if ($("#dlg-wa").returnValue !== "ok") return;
  const { leadId } = await A("/sim/whatsapp", "POST", Object.fromEntries(new FormData($("#form-wa"))));
  if (!leadId) return aviso("Es un contacto personal: el asistente no le contesta y no entra en el CRM.");
  mostrarVista("conversaciones");
  abrirLead(leadId);
  cargar();
}));
$("#btn-ig").addEventListener("click", () => $("#dlg-ig").showModal());
$("#dlg-ig").addEventListener("close", seguro(async () => {
  if ($("#dlg-ig").returnValue !== "ok") return;
  const d = Object.fromEntries(new FormData($("#form-ig")));
  const { leadId } = await A("/sim/social", "POST", { canal: d.canal, nombre: d.nombre, texto: d.texto });
  mostrarVista("conversaciones");
  abrirLead(leadId);
  cargar();
}));
$("#btn-seg").addEventListener("click", seguro(async (e) => {
  e.target.disabled = true;
  try {
    const { enviados } = await A("/demo/seguimientos", "POST");
    aviso(enviados.length ? `Seguimientos enviados: ${enviados.length}` : "Nadie está esperando un seguimiento ahora mismo.");
  } finally {
    e.target.disabled = false;
  }
}));
$("#btn-reset").addEventListener("click", seguro(async () => {
  if (!confirm("¿Borrar todos los contactos, visitas y avisos de esta agencia de demo?")) return;
  actual = null;
  await A("/demo/reiniciar", "POST");
}));

// ---------- Inmuebles ----------

const urlFoto = (id) => `/fotos/${id}.jpg`;
const miniatura = (i, clase = "mini-foto") => i?.fotos?.length
  ? `<img class="${clase}" src="${urlFoto(i.fotos[0])}" alt="" loading="lazy" />`
  : `<span class="${clase} sin-foto" aria-hidden="true"></span>`;

function pintarInmuebles() {
  if (!estado) return;
  $("#tabla-inmuebles").innerHTML = estado.inmuebles.length ? estado.inmuebles.map((i) => `<tr>
    <td><span class="foto-celda">${miniatura(i)}${i.fotos?.length > 1 ? `<b title="${i.fotos.length} fotos">${i.fotos.length}</b>` : ""}</span></td>
    <td class="precio">${esc(i.ref)}</td><td>${esc(i.titulo)}${i.url ? ` <a href="${esc(i.url)}" target="_blank" rel="noopener" title="Ver el anuncio">↗</a>` : ""}</td><td>${esc(i.operacion)}</td>
    <td class="precio">${fmtEuros(i.precio)}${i.operacion === "alquiler" ? "/mes" : ""}</td><td>${esc(i.barrio)}</td>
    <td><span class="chip">${esc(i.estado)}</span></td><td>${esc(nombreComercial(i.comercial))}</td>
    <td class="acciones-inm">${i.estado === "disponible" ? (tieneF("oportunidades") ? `<button data-cruzar="${esc(i.ref)}" title="Busca entre tus contactos a quién le puede interesar">¿A quién le encaja?</button> ` : `<button disabled title="Disponible en ${esc(enPlan("oportunidades"))}">🔒 ¿A quién le encaja?</button> `) : ""}${esAdmin() ? `<button data-editar="${esc(i.ref)}">Editar</button> <button data-borrar="${esc(i.ref)}">Borrar</button>` : ""}</td>
  </tr>`).join("") : `<tr><td colspan="9" class="vacio">Todavía no hay inmuebles. Sin cartera, el asistente solo puede tomar datos y pasar el contacto a un comercial.</td></tr>`;
}

function abrirInmueble(i) {
  const activos = estado.comerciales.filter((c) => c.activo || c.id === i?.comercial);
  if (!activos.length) return aviso("Primero añade un comercial en la pestaña Equipo", true);
  const f = $("#form-inmueble");
  f.reset();
  $("#error-inmueble").textContent = "";
  $("#sel-comercial-inmueble").innerHTML = activos.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
  $("#titulo-inmueble").textContent = i ? `Editar ${i.ref}` : "Nuevo inmueble";
  f.elements.ref.readOnly = !!i;
  if (i) {
    for (const k of ["ref", "titulo", "url", "operacion", "precio", "barrio", "direccion", "m2", "habitaciones", "banos", "planta", "comunidad", "ibi", "condiciones", "descripcion", "estado", "comercial"]) {
      f.elements[k].value = i[k] ?? "";
    }
    f.elements.extras.value = (i.extras ?? []).join(", ");
    const fi = i.ficha ?? {};
    for (const k of ["conservacion", "situacion", "antiguedad", "orientacion", "vistas", "m2Construidos", "parcela"]) f.elements[`f_${k}`].value = fi[k] ?? "";
    f.elements.f_calidades.value = Object.entries(fi.calidades ?? {}).map(([k, v]) => `${k}: ${v}`).join("\n");
    f.elements.f_cerca.value = (fi.cerca ?? []).join(", ");
  }
  f.querySelector(".ficha-inmueble").open = !!(i?.ficha && Object.keys(i.ficha).length);
  for (const k of CAMPOS_PRIVADO) f.elements[`p_${k}`].value = i?.privado?.[k] ?? "";
  f.querySelector(".privado-inmueble").open = false;
  const h = i?.historialPrecios ?? [];
  $("#historial-precio").hidden = h.length < 2;
  $("#historial-precio").innerHTML = h.length < 2 ? "" : "<b>Historial de precio:</b> " + h.map((x) => `${esc(Number(x.precio).toLocaleString("es-ES"))} € (${esc(new Date(x.fecha).toLocaleDateString("es-ES"))})`).join(" → ");
  fotosDe = i?.ref ?? null;
  pintarFotosInmueble();
  $("#dlg-inmueble").showModal();
}

// Fotos del inmueble abierto en el diálogo: se suben, ordenan y borran al momento (no al guardar)
let fotosDe = null;
function pintarFotosInmueble() {
  const i = fotosDe && estado.inmuebles.find((x) => x.ref === fotosDe);
  $("#fotos-nuevo").hidden = !!i;
  $("#boton-fotos").hidden = !i || (i.fotos?.length ?? 0) >= 12;
  const fotos = i?.fotos ?? [];
  $("#fotos-inmueble").innerHTML = fotos.map((id, n) => `<figure class="foto-inm" data-foto="${id}">
    <img src="${urlFoto(id)}" alt="Foto ${n + 1}" loading="lazy" />
    ${n === 0 ? `<span class="portada">Portada</span>` : ""}
    <div class="foto-acciones">
      <button type="button" data-mover="-1" title="Mover antes" aria-label="Mover antes" ${n === 0 ? "disabled" : ""}>‹</button>
      <button type="button" data-mover="1" title="Mover después" aria-label="Mover después" ${n === fotos.length - 1 ? "disabled" : ""}>›</button>
      <button type="button" data-quitar title="Quitar foto" aria-label="Quitar foto">✕</button>
    </div>
  </figure>`).join("");
}
$("#fotos-inmueble").addEventListener("click", seguro(async (e) => {
  const b = e.target.closest("button");
  const fig = e.target.closest("[data-foto]");
  if (!b || !fig || !fotosDe) return;
  const ruta = `/inmuebles/${encodeURIComponent(fotosDe)}/fotos`;
  if (b.dataset.quitar !== undefined) {
    if (!confirm("¿Quitar esta foto?")) return;
    await A(`${ruta}/${fig.dataset.foto}`, "DELETE");
  } else if (b.dataset.mover) {
    const ids = [...$$("#fotos-inmueble [data-foto]")].map((x) => x.dataset.foto);
    const n = ids.indexOf(fig.dataset.foto);
    const m = n + Number(b.dataset.mover);
    [ids[n], ids[m]] = [ids[m], ids[n]];
    await A(ruta, "PUT", { orden: ids });
  }
  await cargar();
  pintarFotosInmueble();
}));

// Se reducen a 1600 px de lado en el navegador: suben rápido y pesan poco en WhatsApp
async function prepararFotoInmueble(archivo) {
  if (!/^image\/(jpeg|png|webp)$/.test(archivo.type)) throw new Error(`«${archivo.name}» no es una foto JPG, PNG o WebP`);
  if (archivo.size > 25 * 1024 * 1024) throw new Error(`«${archivo.name}» pesa demasiado (máximo 25 MB)`);
  const bmp = await createImageBitmap(archivo);
  const escala = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * escala);
  c.height = Math.round(bmp.height * escala);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  let url = c.toDataURL("image/jpeg", 0.82);
  if (url.length > 1.9e6) url = c.toDataURL("image/jpeg", 0.65);
  return url;
}
$("#archivo-fotos").addEventListener("change", async (e) => {
  const archivos = [...(e.target.files ?? [])];
  e.target.value = "";
  if (!archivos.length || !fotosDe) return;
  const ref = fotosDe;
  const boton = $("#boton-fotos");
  boton.classList.add("cargando");
  $("#error-inmueble").textContent = "";
  let subidas = 0;
  try {
    for (const archivo of archivos) {
      await A(`/inmuebles/${encodeURIComponent(ref)}/fotos`, "POST", { foto: await prepararFotoInmueble(archivo) });
      subidas++;
    }
  } catch (err) {
    $("#error-inmueble").textContent = err.message;
  } finally {
    boton.classList.remove("cargando");
    await cargar();
    if (fotosDe === ref) pintarFotosInmueble();
    if (subidas) aviso(subidas === 1 ? "Foto añadida" : `${subidas} fotos añadidas`);
  }
});
$("#nuevo-inmueble").addEventListener("click", () => abrirInmueble(null));
$("#tabla-inmuebles").addEventListener("click", seguro(async (e) => {
  const ed = e.target.dataset.editar;
  const bo = e.target.dataset.borrar;
  if (ed) abrirInmueble(estado.inmuebles.find((i) => i.ref === ed));
  if (e.target.dataset.cruzar) await abrirCruce(e.target.dataset.cruzar);
  if (bo && confirm(`¿Borrar el inmueble ${bo}? El asistente dejará de ofrecerlo.`)) {
    await A(`/inmuebles/${encodeURIComponent(bo)}`, "DELETE");
    await cargar();
  }
}));
const CAMPOS_PRIVADO = ["propietario", "telefono", "email", "captacion", "alta", "llaves", "notas"];
// La ficha se manda siempre (vacía si se ha borrado todo) para que el servidor sepa que hay que cambiarla
function leerFicha(f) {
  const ficha = {};
  for (const k of ["conservacion", "situacion", "antiguedad", "orientacion", "vistas"]) {
    const v = f[`f_${k}`].value.trim();
    if (v) ficha[k] = v;
  }
  for (const k of ["m2Construidos", "parcela"]) if (f[`f_${k}`].value !== "") ficha[k] = Number(f[`f_${k}`].value);
  const calidades = {};
  for (const linea of f.f_calidades.value.split("\n")) {
    const [k, ...resto] = linea.split(":");
    const v = resto.join(":").trim();
    if (k.trim() && v) calidades[k.trim().slice(0, 40)] = v.slice(0, 150);
  }
  if (Object.keys(calidades).length) ficha.calidades = calidades;
  const cerca = f.f_cerca.value.split(",").map((x) => x.trim()).filter(Boolean);
  if (cerca.length) ficha.cerca = cerca;
  return ficha;
}
$("#form-inmueble").addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "ok") return;
  e.preventDefault();
  const f = e.target.elements;
  const num = (k) => (f[k].value === "" ? undefined : Number(f[k].value));
  const datos = {
    titulo: f.titulo.value.trim(), operacion: f.operacion.value, precio: num("precio"),
    barrio: f.barrio.value.trim(), direccion: f.direccion.value.trim(),
    m2: num("m2") ?? 0, habitaciones: num("habitaciones") ?? 0, banos: num("banos") ?? 0, planta: f.planta.value.trim(),
    extras: f.extras.value.split(",").map((x) => x.trim()).filter(Boolean),
    comunidad: num("comunidad"), ibi: num("ibi"), condiciones: f.condiciones.value.trim() || undefined,
    descripcion: f.descripcion.value.trim() || undefined,
    ficha: leerFicha(f),
    privado: Object.fromEntries(CAMPOS_PRIVADO.map((k) => [k, f[`p_${k}`].value.trim()]).filter(([, v]) => v)),
    estado: f.estado.value, comercial: f.comercial.value, url: f.url.value.trim(),
  };
  try {
    const r = await A(`/inmuebles/${encodeURIComponent(f.ref.value.trim())}`, "PUT", datos);
    $("#dlg-inmueble").close();
    aviso(r.propuestas ? `Inmueble guardado. Les puede interesar a ${r.propuestas === 1 ? "1 contacto" : `${r.propuestas} contactos`}: lo tienes en Oportunidades.` : "Inmueble guardado");
    await cargar();
  } catch (err) {
    $("#error-inmueble").textContent = err.message;
  }
});

// Importar y exportar en CSV
async function leerArchivoTexto(archivo) {
  const bytes = await archivo.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes); // CSV guardado por Excel en español
  }
}
let csvPendiente = null;
$("#archivo-inmuebles").addEventListener("change", seguro(async (e) => {
  const archivo = e.target.files[0];
  e.target.value = "";
  if (!archivo) return;
  if (/\.json$/i.test(archivo.name)) return previsualizarInmopc(await leerArchivoTexto(archivo));
  csvPendiente = await leerArchivoTexto(archivo);
  inmopcPendiente = null;
  const r = await A("/inmuebles/importar", "POST", { csv: csvPendiente, aplicar: false });
  $("#resumen-importar").innerHTML = `
    <p>${r.validos ? `Se van a importar <b>${r.validos}</b> inmuebles: ${r.nuevos} nuevos y ${r.actualizados} que ya existían y se actualizan.` : "No hay ningún inmueble válido."}</p>
    ${r.columnasIgnoradas.length ? `<p class="ayuda">Columnas que no se usan: ${r.columnasIgnoradas.map(esc).join(", ")}</p>` : ""}
    ${r.errores.length ? `<p class="error">${r.errores.length} filas con problemas (no se importan):</p><ul>${r.errores.map((x) => `<li>Fila ${x.fila}${x.ref ? " (" + esc(x.ref) + ")" : ""}: ${esc(x.error)}</li>`).join("")}</ul>` : ""}`;
  $("#confirmar-importar").hidden = !r.validos;
  $("#dlg-importar").showModal();
}));
// Exportación de InmoPC (.json): pisos activos con fotos y demandas como contactos
let inmopcPendiente = null;
async function previsualizarInmopc(texto) {
  let datos;
  try { datos = JSON.parse(texto); } catch { throw new Error("El archivo .json no se puede leer"); }
  const r = await A("/importar/inmopc", "POST", { datos, aplicar: false });
  inmopcPendiente = datos;
  csvPendiente = null;
  $("#resumen-importar").innerHTML = `
    <p>Desde InmoPC se van a importar <b>${r.inmuebles}</b> inmuebles (${r.nuevos} nuevos y ${r.actualizados} que se actualizan) y <b>${r.contactos}</b> contactos con lo que buscan.</p>
    ${r.fotos ? `<p class="ayuda">Las fotos (${r.fotos}, de ${r.inmueblesConFotos} inmuebles) se descargan en segundo plano durante unos minutos.</p>` : ""}
    ${r.busquedas ? `<p class="ayuda">Sus demandas quedan como <b>${r.busquedas}</b> búsquedas guardadas en sus fichas (también en los contactos que ya tenías y aún no tenían ninguna).</p>` : ""}
    ${r.contactosYaExistentes ? `<p class="ayuda">${r.contactosYaExistentes} contactos ya los tenías: no se duplican.</p>` : ""}
    ${r.demandasDescartadas ? `<p class="ayuda">No entran ${r.demandasDescartadas} demandas sin un teléfono válido.</p>` : ""}
    <p class="ayuda">El asistente no escribe a estos contactos por su cuenta. Cuando un piso les encaje, te lo propondrá en el CRM para que decidas.</p>
    ${r.errores.length ? `<p class="error">${r.errores.length} con problemas (no se importan):</p><ul>${r.errores.map((x) => `<li>${x.ref ? "Ref. " + esc(x.ref) + ": " : ""}${esc(x.error)}</li>`).join("")}</ul>` : ""}`;
  $("#confirmar-importar").hidden = !r.inmuebles && !r.contactos && !r.busquedas;
  $("#dlg-importar").showModal();
}
$("#dlg-importar").addEventListener("close", seguro(async () => {
  if ($("#dlg-importar").returnValue === "ok" && inmopcPendiente) {
    const r = await A("/importar/inmopc", "POST", { datos: inmopcPendiente, aplicar: true });
    inmopcPendiente = null;
    aviso(`Importados ${r.inmuebles} inmuebles y ${r.contactos} contactos${r.fotos ? ". Las fotos van llegando en unos minutos" : ""}`);
    return cargar();
  }
  if ($("#dlg-importar").returnValue !== "ok" || !csvPendiente) return;
  const r = await A("/inmuebles/importar", "POST", { csv: csvPendiente, aplicar: true });
  csvPendiente = null;
  aviso(`Importados ${r.validos} inmuebles${r.propuestas ? `. Hay ${r.propuestas} oportunidades nuevas en el CRM` : ""}`);
  await cargar();
}));
$("#exportar-inmuebles").addEventListener("click", (e) => {
  e.currentTarget.href = `/api/agencias/${agenciaId}/inmuebles/exportar.csv`;
});

// ---------- Equipo ----------

async function pintarEquipo() {
  if (!estado || !esAdmin()) return;
  $("#tabla-comerciales").innerHTML = estado.comerciales.length ? estado.comerciales.map((c) => `<tr>
    <td>${esc(c.nombre)}</td><td>${esc(c.email)}</td><td style="white-space:nowrap">${esc(c.telefono)}</td><td>${esc((c.zonas ?? []).join(", "))}</td>
    <td>${c.activo ? "Sí" : "No"}</td>
    <td>${!c.calendario ? "—" : c.calendario.error ? `<span class="error" title="${esc(c.calendario.error)}">Error</span>` : `<span class="ok">Conectado</span>`}</td>
    <td><div class="botones-celda"><button data-comercial="${c.id}">Editar</button><button data-cal-externo="${c.id}">Su calendario</button><button data-calendario="${c.id}">Visitas en su calendario</button></div></td></tr>`).join("")
    : `<tr><td colspan="7" class="vacio">Añade al menos un comercial: las visitas se agendan en su agenda.</td></tr>`;
  $("#sel-comercial-usuario").innerHTML = `<option value="">(ninguno)</option>` + estado.comerciales.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
  const lista = await A("/usuarios").catch(() => []);
  const pl = estado.agencia.plan;
  $("#usuarios-plan").innerHTML = pl ? `${lista.length} de ${pl.maxUsuarios} usuarios en tu plan ${esc(pl.nombre)}${lista.length >= pl.maxUsuarios ? " · has llegado al límite" : ""}` : "";
  $("#tabla-usuarios").innerHTML = lista.map((u) => `<tr><td>${esc(u.nombre)}</td><td>${esc(u.email)}</td><td>${u.rol === "admin" ? "Administrador" : "Comercial"}</td>
    <td><div class="botones-celda">${u.id === yo.usuario.id ? "(tú)" : `<button data-enlace-usuario="${u.id}" title="Le llega un email para poner una contraseña nueva">Enviar enlace de contraseña</button><button data-borrar-usuario="${u.id}">Quitar acceso</button>`}</div></td></tr>`).join("");
  await pintarInforme();
}

// ---------- Métricas: lo que SuarEx hace por la agencia ----------

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const nombreMes = (m, corto) => { const n = MESES[Number(m.slice(5, 7)) - 1]; return corto ? n.slice(0, 3) : n; };
const fmtEspera = (s) => (s == null ? "–" : s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 360) / 10} h`.replace(".", ","));
const plural = (n, uno, varios) => `${n.toLocaleString("es-ES")} ${n === 1 ? uno : varios}`;
/** Flecha frente al mes anterior. `menosEsMejor` para tiempos. */
function delta(ahora, antes, menosEsMejor = false) {
  if (antes == null || ahora == null) return "";
  if (!antes) return ahora ? `<em class="mt-d sube">nuevo</em>` : "";
  const p = Math.round(((ahora - antes) / antes) * 100);
  if (!p) return `<em class="mt-d">= que el mes pasado</em>`;
  const bueno = menosEsMejor ? p < 0 : p > 0;
  return `<em class="mt-d ${bueno ? "sube" : "baja"}">${p > 0 ? "▲" : "▼"} ${Math.abs(p)} %</em>`;
}
const CANAL_METRICAS = { whatsapp: "WhatsApp", portal: "Portales", email: "Email", telegram: "Telegram", messenger: "Messenger", instagram: "Instagram" };

let metricasPeticion = 0;
async function pintarMetricas() {
  const sel = $("#mt-mes");
  if (!sel.value) sel.value = new Date().toISOString().slice(0, 7);
  const n = ++metricasPeticion;
  const m = await A(`/metricas?mes=${sel.value}`).catch((e) => (aviso(e.message, true), null));
  if (!m || n !== metricasPeticion) return;
  const c = m.contactos;
  const r = m.respuesta;
  const anio = m.mes.slice(0, 4);
  $("#mt-periodo").textContent = `${nombreMes(m.mes)} de ${anio}${m.enCurso ? " · hasta hoy" : ""}`;
  $("#mt-minutos").textContent = m.minutosPorRespuesta;

  // Titular y frases: lo que ha pasado, en palabras
  $("#mt-titular").textContent = c.total
    ? `${m.enCurso ? "Este mes" : `En ${nombreMes(m.mes)}`} habéis atendido ${plural(c.total, "contacto", "contactos")}`
    : `${m.enCurso ? "Este mes" : `En ${nombreMes(m.mes)}`} aún no ha escrito nadie`;
  const frases = [];
  if (c.fueraHorario) {
    frases.push(`<b>${c.fueraHorario}</b> escribieron fuera de vuestro horario` + (c.fueraHorarioRapida ? ` y <b>${c.fueraHorarioRapida}</b> tuvieron respuesta en menos de ${m.minutosRapida} minutos.` : "."));
  }
  if (r.medianaSegundos != null) frases.push(`El primer mensaje se contesta en <b>${fmtEspera(r.medianaSegundos)}</b>${m.iaAutonoma ? ", a cualquier hora" : ""}.`);
  if (m.iaAutonoma && m.mensajes.asistente) frases.push(`El asistente ha enviado <b>${m.mensajes.asistente.toLocaleString("es-ES")}</b> mensajes: unas <b>${String(m.horasAhorradas).replace(".", ",")} h</b> que nadie del equipo ha tenido que escribir.`);
  if (m.visitas.agendadas || m.operaciones.total) frases.push(`${plural(m.visitas.agendadas, "visita agendada", "visitas agendadas")} y ${plural(m.operaciones.total, "operación cerrada", "operaciones cerradas")}.`);
  if (!m.iaAutonoma && c.fueraHorario) frases.push(`Con el plan Asistente, esos ${c.fueraHorario} habrían tenido respuesta al momento aunque no hubiera nadie en la oficina.`);
  $("#mt-frases").innerHTML = frases.map((f) => `<li>${f}</li>`).join("");

  // Cifras clave, con la comparación frente al mes anterior
  const a = m.anterior;
  const kpis = [
    [c.total.toLocaleString("es-ES"), "contactos atendidos", delta(c.total, a.contactos)],
    [c.fueraHorario.toLocaleString("es-ES"), "fuera de horario", `<small>${c.total ? Math.round((c.fueraHorario / c.total) * 100) : 0} % del total</small>`],
    [fmtEspera(r.medianaSegundos), "en contestar", delta(r.medianaSegundos, a.medianaSegundos, true) || "<small>mediana</small>"],
    m.iaAutonoma
      ? [`${String(m.horasAhorradas).replace(".", ",")} h`, "ahorradas", delta(m.horasAhorradas, a.horasAhorradas) || "<small>estimación</small>"]
      : [m.mensajes.equipo.toLocaleString("es-ES"), "respuestas del equipo", "<small>con respuesta sugerida</small>"],
    [m.visitas.agendadas.toLocaleString("es-ES"), "visitas agendadas", delta(m.visitas.agendadas, a.visitas) || `<small>${m.visitas.hechas} hechas</small>`],
    [m.operaciones.total.toLocaleString("es-ES"), "operaciones cerradas", m.operaciones.importe ? `<small>${euros(m.operaciones.importe)}</small>` : delta(m.operaciones.total, a.operaciones)],
  ];
  $("#mt-kpis").innerHTML = kpis.map(([v, l, s]) => `<div class="crm-kpi"><b>${v}</b><span>${l}</span>${s || ""}</div>`).join("");

  // Rapidez
  const fila = (nombre, v, total, nota) => `<div class="paso"><span class="paso-n">${nombre}</span>
      <div class="paso-barra"><i style="width:${total ? Math.max(Math.round((v / total) * 100), v ? 4 : 0) : 0}%"></i></div>
      <b>${v}</b><small>${nota ?? (total ? `${Math.round((v / total) * 100)} %` : "")}</small></div>`;
  $("#mt-rapidez").innerHTML = r.medidas
    ? fila(`< ${m.minutosRapida} min`, r.rapidas, r.medidas) +
      fila("Más tarde", r.medidas - r.rapidas, r.medidas) +
      `<p class="crm-consejo">${m.iaAutonoma
        ? `<b>${r.porAsistente}</b> de ${r.medidas} contactos recibieron la primera respuesta del asistente${r.porEquipo ? ` y <b>${r.porEquipo}</b> de una persona del equipo` : ""}.`
        : `En el plan Esencial la respuesta la envía una persona del equipo, con el borrador que deja preparado el asistente.`}</p>`
    : `<div class="vacio">Aún no hay conversaciones con respuesta este mes.</div>`;

  // Canales
  const canales = Object.entries(c.porCanal).sort((x, y) => y[1] - x[1]);
  $("#mt-canales").innerHTML = canales.length
    ? canales.map(([k, v]) => fila(CANAL_METRICAS[k] ?? k, v, c.total)).join("")
    : `<div class="vacio">Sin contactos nuevos este mes.</div>`;

  // Evolución: una barra por mes (contactos), con visitas y operaciones debajo
  const max = Math.max(1, ...m.evolucion.map((e) => e.contactos));
  $("#mt-evolucion").innerHTML = m.evolucion.map((e) => `
    <div class="mt-col${e.mes === m.mes ? " actual" : ""}" title="${nombreMes(e.mes)} ${e.mes.slice(0, 4)}: ${plural(e.contactos, "contacto", "contactos")}, ${plural(e.visitas, "visita", "visitas")}, ${plural(e.operaciones, "operación", "operaciones")}">
      <b>${e.contactos}</b>
      <div class="mt-barra"><i style="height:${e.contactos ? Math.max(Math.round((e.contactos / max) * 100), 3) : 0}%"></i></div>
      <span>${nombreMes(e.mes, true)}</span>
      <small>${e.visitas} vis. · ${e.operaciones} op.</small>
    </div>`).join("");
}
$("#mt-mes").addEventListener("change", seguro(pintarMetricas));

// ---------- Informe mensual y operaciones ----------

const euros = (n) => (n ? Number(n).toLocaleString("es-ES", { maximumFractionDigits: 0 }) + " €" : "");
async function pintarInforme() {
  const sel = $("#mes-informe");
  if (!sel.value) sel.value = new Date().toISOString().slice(0, 7);
  const inf = await A(`/informe?mes=${sel.value}`).catch((e) => (aviso(e.message, true), null));
  if (!inf) return;
  $("#tabla-informe").innerHTML = inf.filas.length ? inf.filas.map((f) => `<tr>
    <td>${esc(f.nombre)}${f.activo ? "" : " (inactivo)"}</td><td>${f.contactos}</td><td>${f.visitas}</td><td>${f.visitasHechas}</td>
    <td>${f.captadas}</td><td>${euros(f.importeCaptado)}</td><td>${f.vendidas}</td><td>${euros(f.importeVendido)}</td></tr>`).join("")
    : `<tr><td colspan="8" class="vacio">Sin comerciales.</td></tr>`;
  $("#tabla-operaciones").innerHTML = inf.operaciones.length ? inf.operaciones.map((o) => `<tr>
    <td>${esc(o.fecha)}</td><td>${esc(o.ref)}</td><td>${o.tipo === "venta" ? "Venta" : "Alquiler"}</td><td>${esc(o.cliente ?? "")}</td>
    <td>${esc(o.captador ?? "")}</td><td>${esc(o.vendedor ?? "")}</td><td>${euros(o.precio)}</td>
    <td><button data-borrar-op="${o.id}">Borrar</button></td></tr>`).join("")
    : `<tr><td colspan="8" class="vacio">Ninguna operación registrada este mes.</td></tr>`;
}
$("#mes-informe").addEventListener("change", seguro(pintarInforme));
$("#csv-informe").addEventListener("click", (e) => {
  e.currentTarget.href = `/api/agencias/${agenciaId}/informe?formato=csv&mes=${$("#mes-informe").value}`;
});
$("#tabla-operaciones").addEventListener("click", seguro(async (e) => {
  const id = e.target.dataset.borrarOp;
  if (!id || !confirm("¿Borrar esta operación? El piso no cambia de estado.")) return;
  await A(`/operaciones/${id}`, "DELETE");
  aviso("Operación borrada");
  await pintarInforme();
}));
$("#nueva-operacion").addEventListener("click", () => abrirOperacion(null));
function abrirOperacion(lead) {
  if (!estado.inmuebles.length) return aviso("Primero añade algún inmueble", true);
  const f = $("#form-operacion");
  f.reset();
  $("#op-ref").innerHTML = estado.inmuebles.map((i) => `<option value="${esc(i.ref)}">${esc(i.ref)} · ${esc(i.titulo)}${i.estado !== "disponible" ? " (" + i.estado + ")" : ""}</option>`).join("");
  $("#op-lead").innerHTML = `<option value="">(ninguno)</option>` + estado.leads.map((l) => `<option value="${l.id}">${esc(l.nombre || l.telefono || l.email || "Sin nombre")}</option>`).join("");
  const opciones = `<option value="auto">(automático)</option><option value="">(nadie)</option>` + estado.comerciales.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
  $("#op-captador").innerHTML = opciones.replace("(automático)", "(el comercial del piso)");
  $("#op-vendedor").innerHTML = opciones.replace("(automático)", "(el comercial del cliente)");
  f.elements.fecha.value = new Date().toISOString().slice(0, 10);
  if (lead) {
    f.elements.leadId.value = lead.id;
    if (lead.inmuebleRef && estado.inmuebles.some((i) => i.ref === lead.inmuebleRef)) f.elements.ref.value = lead.inmuebleRef;
  }
  $("#dlg-operacion").showModal();
}
$("#dlg-operacion").addEventListener("close", seguro(async () => {
  if ($("#dlg-operacion").returnValue !== "ok") return;
  const f = $("#form-operacion").elements;
  const datos = { ref: f.ref.value, fecha: f.fecha.value, marcarInmueble: f.marcar.checked };
  if (f.tipo.value) datos.tipo = f.tipo.value;
  if (f.leadId.value) datos.leadId = f.leadId.value;
  if (f.captadorId.value !== "auto") datos.captadorId = f.captadorId.value || null;
  if (f.vendedorId.value !== "auto") datos.vendedorId = f.vendedorId.value || null;
  if (f.precio.value) datos.precio = Number(f.precio.value);
  if (f.notas.value.trim()) datos.notas = f.notas.value.trim();
  await A("/operaciones", "POST", datos);
  aviso("Operación registrada");
  $("#mes-informe").value = datos.fecha.slice(0, 7);
  await cargar();
}));

function abrirComercial(c) {
  const f = $("#form-comercial");
  f.reset();
  f.elements.id.value = c?.id ?? "";
  f.elements.nombre.value = c?.nombre ?? "";
  f.elements.email.value = c?.email ?? "";
  f.elements.telefono.value = c?.telefono ?? "";
  f.elements.zonas.value = (c?.zonas ?? []).join(", ");
  f.elements.activo.checked = c?.activo ?? true;
  $("#dlg-comercial").showModal();
}
$("#nuevo-comercial").addEventListener("click", () => abrirComercial(null));
$("#tabla-comerciales").addEventListener("click", seguro(async (e) => {
  const id = e.target.dataset.comercial;
  if (id) abrirComercial(estado.comerciales.find((c) => c.id === id));
  const cx = e.target.dataset.calExterno;
  if (cx) {
    const c = estado.comerciales.find((x) => x.id === cx);
    const dlg = $("#dlg-cal-externo");
    dlg.dataset.id = cx;
    $("#form-cal-externo").reset();
    $("#calx-nombre").textContent = c.nombre;
    const k = c.calendario;
    $("#calx-estado").innerHTML = !k ? "Sin conectar."
      : k.error ? `<span class="error">Error: ${esc(k.error)}</span>`
      : `<span class="ok">Conectado</span>${k.revisado ? " · leído " + new Date(k.revisado).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" }) : ""}. Para cambiarlo, pega otra dirección.`;
    $("#calx-quitar").hidden = !k;
    dlg.showModal();
  }
  const cal = e.target.dataset.calendario;
  if (cal) {
    const { url } = await A(`/comerciales/${cal}/calendario`, "POST", {});
    $("#cal-nombre").textContent = estado.comerciales.find((c) => c.id === cal)?.nombre ?? "";
    $("#cal-url").textContent = url;
    $("#dlg-calendario").dataset.id = cal;
    $("#dlg-calendario").showModal();
  }
}));
$("#dlg-cal-externo").addEventListener("close", seguro(async () => {
  const dlg = $("#dlg-cal-externo");
  const id = dlg.dataset.id;
  if (dlg.returnValue === "quitar") {
    if (!confirm("¿Desconectar su calendario? El asistente dejará de tener en cuenta sus citas.")) return;
    await A(`/comerciales/${id}/calendario-externo`, "DELETE", {});
    aviso("Calendario desconectado");
  } else if (dlg.returnValue === "ok") {
    const url = $("#form-cal-externo").elements.url.value.trim();
    if (!url) return;
    aviso("Comprobando el calendario…");
    const r = await A(`/comerciales/${id}/calendario-externo`, "PUT", { url });
    aviso(`Calendario conectado: ${r.franjas} citas en los próximos días`);
  } else return;
  await cargar();
}));
$("#dlg-calendario").addEventListener("close", seguro(async () => {
  const dlg = $("#dlg-calendario");
  if (dlg.returnValue !== "nuevo") return;
  if (!confirm("La dirección actual dejará de funcionar y habrá que volver a suscribirse. ¿Seguir?")) return;
  const { url } = await A(`/comerciales/${dlg.dataset.id}/calendario`, "POST", { nuevo: true });
  $("#cal-url").textContent = url;
  dlg.showModal();
}));
$("#dlg-comercial").addEventListener("close", seguro(async () => {
  if ($("#dlg-comercial").returnValue !== "ok") return;
  const f = $("#form-comercial").elements;
  const datos = {
    nombre: f.nombre.value.trim(), email: f.email.value.trim(), telefono: f.telefono.value.trim(),
    zonas: f.zonas.value.split(",").map((x) => x.trim()).filter(Boolean), activo: f.activo.checked,
  };
  if (f.id.value) await A(`/comerciales/${f.id.value}`, "PUT", datos);
  else await A("/comerciales", "POST", datos);
  aviso("Comercial guardado");
  await cargar();
}));
$("#form-usuario").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  const datos = Object.fromEntries(new FormData(e.target));
  if (!datos.comercialId) datos.comercialId = null;
  if (!datos.contrasena) delete datos.contrasena;
  const u = await A("/usuarios", "POST", datos);
  e.target.reset();
  if (!u.invitacion) aviso("Usuario creado. Pásale su email y contraseña por un canal seguro.");
  else if (u.invitacion.enviada) aviso(`Usuario creado. Le hemos enviado un email a ${u.email} para que ponga su contraseña.`);
  else mostrarEnlace(u.email, u.invitacion);
  pintarEquipo();
}));
function mostrarEnlace(email, r) {
  // Sin email configurado: el administrador copia el enlace y se lo pasa
  prompt(`${r.error}\n\nEnlace para ${email}:`, r.enlace ?? "");
}
$("#tabla-usuarios").addEventListener("click", seguro(async (e) => {
  const en = e.target.dataset.enlaceUsuario;
  if (en) {
    const r = await A(`/usuarios/${en}/enlace`, "POST", {});
    if (r.enviada) aviso("Enviado. Le llega un email para poner su contraseña (caduca en 3 días).");
    else if (r.enlace) mostrarEnlace(e.target.closest("tr").cells[1].textContent, r);
    else aviso(r.error, true);
    return;
  }
  const id = e.target.dataset.borrarUsuario;
  if (id && confirm("¿Quitar el acceso al panel a este usuario?")) {
    await A(`/usuarios/${id}`, "DELETE");
    pintarEquipo();
  }
}));

// ---------- Configuración ----------

const tramos = (s) => s.split(",").map((x) => x.trim().replace(/\s*-\s*/, "-")).filter(Boolean)
  .map((x) => x.replace(/^(\d):/, "0$1:").replace(/-(\d):/, "-0$1:"));
const lineas = (s) => s.split("\n").map((x) => x.trim()).filter(Boolean);
const parDe = (linea) => {
  const i = linea.indexOf(":");
  return i < 0 ? [linea.trim(), ""] : [linea.slice(0, i).trim(), linea.slice(i + 1).trim()];
};

// ---------- Chat de prueba del asistente ----------

function pintarPrueba(mensajes, pensando) {
  const caja = $("#prueba-mensajes");
  caja.innerHTML =
    mensajes.map((m) => `<div class="msg ${m.de === "lead" ? "lead" : "agente"}">${formato(m.texto)}</div>`).join("") +
    (pensando ? `<div class="msg agente pensando">Escribiendo…</div>` : "");
  caja.scrollTop = caja.scrollHeight;
}
let mensajesPrueba = [];
const cargarPrueba = seguro(async () => {
  mensajesPrueba = (await A("/prueba")).mensajes;
  pintarPrueba(mensajesPrueba);
});
$("#prueba-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("#prueba-texto");
  const texto = input.value.trim();
  if (!texto) return;
  input.value = "";
  $("#prueba-enviar").disabled = true;
  pintarPrueba([...mensajesPrueba, { de: "lead", texto }], true);
  try {
    mensajesPrueba = (await A("/prueba", "POST", { texto })).mensajes;
    pintarPrueba(mensajesPrueba);
  } catch (err) {
    pintarPrueba(mensajesPrueba);
    input.value = texto;
    aviso(err.message, true);
  } finally {
    $("#prueba-enviar").disabled = false;
    input.focus();
  }
});
$("#prueba-reiniciar").addEventListener("click", seguro(async () => {
  await A("/prueba", "DELETE", {});
  mensajesPrueba = [];
  pintarPrueba(mensajesPrueba);
}));

// Tarjeta «Tu plan»: lo incluido, y lo que no, con candado y el plan que lo trae
function pintarPlan(p) {
  $("#tu-plan").hidden = !p;
  if (!p) return;
  const fecha = (x) => new Date(x).toLocaleDateString("es-ES", { day: "numeric", month: "long", year: "numeric" });
  const lleno = p.usuarios >= p.maxUsuarios;
  $("#plan-resumen").innerHTML = `<b class="plan-nombre">${esc(p.nombre)}</b> · ${esc(p.plazoNombre)}
    · <span class="${lleno ? "error" : ""}">${p.usuarios} de ${p.maxUsuarios} usuarios</span>
    · desde el ${esc(fecha(p.desde))}${p.hasta ? ` · pagado hasta el ${esc(fecha(p.hasta + "T12:00:00"))}` : ""}`;
  $("#plan-funciones").innerHTML = Object.values(p.funciones).map((f) => f.incluida
    ? `<li class="incluida"><span aria-hidden="true">✓</span> ${esc(f.nombre)}</li>`
    : `<li class="bloqueada"><span aria-hidden="true">🔒</span> ${esc(f.nombre)} <small>Disponible en ${esc(f.planNecesarioNombre)}</small></li>`).join("");
}
$("#plan-escribir").addEventListener("click", () => abrirAyuda());

// Un campo de una función que el plan no incluye: se ve, pero bloqueado y con candado
function bloquearCampo(input, f) {
  if (!input) return;
  const no = Boolean(plan?.funciones?.[f]) && !plan.funciones[f].incluida;
  input.disabled = no;
  const campo = input.closest(".campo");
  campo?.querySelector(".candado")?.remove();
  if (no) campo?.querySelector("label")?.insertAdjacentHTML("beforeend", ` <span class="candado">🔒 Disponible en ${esc(plan.funciones[f].planNecesarioNombre)}</span>`);
}
let plan = null;

const cargarConfig = seguro(async () => {
  const r = await A("/config");
  const { nombre, config: c } = r;
  plan = r.plan;
  pintarPlan(plan);
  const f = $("#form-config").elements;
  f.nombre.value = nombre;
  for (const k of ["ciudad", "telefono", "web", "politicaPrivacidadUrl", "crmWebhookUrl"]) f[k].value = c[k] ?? "";
  bloquearCampo(f.crmWebhookUrl, "webhook");
  bloquearCampo(f["seguimientos.minutosTrasSilencio"], "seguimiento_auto");
  for (const k of ["titular", "nif", "direccion", "email"]) f[`legal.${k}`].value = c.legal?.[k] ?? "";
  f.conservacionMeses.value = c.conservacionMeses ?? 12;
  f["resumen.activo"].checked = c.resumen?.activo ?? true;
  f["resumen.hora"].value = c.resumen?.hora ?? 8;
  f["resumen.para"].value = c.resumen?.para ?? "";
  f["asignacion.cliente"].value = c.asignacion?.cliente ?? "primero";
  f["asignacion.reparto"].value = c.asignacion?.reparto ?? "turnos";
  const urlPriv = c.politicaPrivacidadUrl || `${location.origin}/privacidad/${estado?.agencia?.slug ?? ""}`;
  $("#enlace-privacidad").href = urlPriv;
  $("#enlace-privacidad").textContent = urlPriv;
  f["asistente.nombre"].value = c.asistente.nombre;
  f["asistente.idioma"].value = c.asistente.idioma;
  f["asistente.tono"].value = c.asistente.tono;
  for (const k of ["zonaHoraria", "duracionMinutos", "antelacionMinimaHoras", "diasVista"]) f[`horarioVisitas.${k}`].value = c.horarioVisitas[k];
  $("#dias").innerHTML = DIAS.map((d) => `<div class="campo"><label>${NOMBRE_DIA[d]}</label><input name="dia.${d}" value="${esc((c.horarioVisitas.dias[d] ?? []).join(", "))}" placeholder="cerrado" /></div>`).join("");
  f.cualificacion.value = c.cualificacion.map((q) => `${q.id}: ${q.pregunta}`).join("\n");
  f.pasarAHumanoSi.value = c.pasarAHumanoSi.join("\n");
  f["seguimientos.minutosTrasSilencio"].value = c.seguimientos.minutosTrasSilencio.join(", ");
  f["seguimientos.plantillaFueraDeVentana"].value = c.seguimientos.plantillaFueraDeVentana;
  f["recordatorios.horasAntes"].value = c.recordatorios?.horasAntes ?? 24;
  f["recordatorios.plantilla"].value = c.recordatorios?.plantilla ?? "recordatorio_visita";
  f["trasVisita.horasDespues"].value = c.trasVisita?.horasDespues ?? 3;
  f["whatsapp.plantillaPrimerContacto"].value = c.whatsapp.plantillaPrimerContacto;
  f["whatsapp.primerContactoTrasLeadDePortal"].checked = c.whatsapp.primerContactoTrasLeadDePortal;
  f.plantillas.value = Object.entries(c.whatsapp.plantillas).map(([k, v]) => `${k}: ${v}`).join("\n");
  f.respuestasRapidas.value = (c.respuestasRapidas ?? []).map((r) => `${r.titulo}\n${r.texto}`).join("\n\n");
  $("#estado-config").textContent = "";
});

$("#probar-resumen").addEventListener("click", async () => {
  const s = $("#estado-resumen");
  s.className = "";
  s.textContent = "Enviando…";
  try {
    const r = await A("/resumen", "POST", {});
    s.className = "ok";
    s.textContent = `Enviado a ${r.para.join(", ")}.`;
  } catch (err) {
    s.className = "error";
    s.textContent = err.message;
  }
});

$("#form-config").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const v = (k) => f[k].value.trim();
  const config = {
    ciudad: v("ciudad"), telefono: v("telefono"), web: v("web"), politicaPrivacidadUrl: v("politicaPrivacidadUrl"),
    asistente: { nombre: v("asistente.nombre"), tono: v("asistente.tono"), idioma: v("asistente.idioma") },
    horarioVisitas: {
      zonaHoraria: v("horarioVisitas.zonaHoraria"),
      duracionMinutos: Number(v("horarioVisitas.duracionMinutos")),
      antelacionMinimaHoras: Number(v("horarioVisitas.antelacionMinimaHoras")),
      diasVista: Number(v("horarioVisitas.diasVista")),
      dias: Object.fromEntries(DIAS.map((d) => [d, tramos(f[`dia.${d}`].value)])),
    },
    cualificacion: lineas(f.cualificacion.value).map(parDe).map(([id, pregunta]) => ({ id: id.toLowerCase().normalize("NFD").replace(/[^a-z_]/g, "_"), pregunta })),
    pasarAHumanoSi: lineas(f.pasarAHumanoSi.value),
    seguimientos: {
      minutosTrasSilencio: v("seguimientos.minutosTrasSilencio").split(",").map((x) => Number(x.trim())).filter((n) => n > 0),
      plantillaFueraDeVentana: v("seguimientos.plantillaFueraDeVentana"),
    },
    whatsapp: {
      primerContactoTrasLeadDePortal: f["whatsapp.primerContactoTrasLeadDePortal"].checked,
      plantillaPrimerContacto: v("whatsapp.plantillaPrimerContacto"),
      plantillas: Object.fromEntries(lineas(f.plantillas.value).map(parDe)),
    },
    crmWebhookUrl: v("crmWebhookUrl"),
    respuestasRapidas: f.respuestasRapidas.value.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).map((b) => {
      const [titulo, ...resto] = b.split("\n");
      return { titulo: titulo.trim().slice(0, 60), texto: (resto.join("\n").trim() || titulo.trim()).slice(0, 2000) };
    }),
    legal: { titular: v("legal.titular"), nif: v("legal.nif"), direccion: v("legal.direccion"), email: v("legal.email") },
    conservacionMeses: Number(v("conservacionMeses") || 12),
    resumen: { activo: f["resumen.activo"].checked, hora: Number(v("resumen.hora") || 0), para: v("resumen.para") },
    asignacion: { cliente: f["asignacion.cliente"].value, reparto: f["asignacion.reparto"].value },
    recordatorios: { horasAntes: Number(v("recordatorios.horasAntes") || 0), plantilla: v("recordatorios.plantilla") },
    trasVisita: { horasDespues: Number(v("trasVisita.horasDespues") || 0) },
  };
  const s = $("#estado-config");
  try {
    await A("/config", "PUT", { nombre: v("nombre"), config });
    s.className = "ok";
    s.textContent = "Guardado. El asistente ya usa la nueva configuración.";
    cargar();
  } catch (err) {
    s.className = "error";
    s.textContent = err.message;
  }
});

// ---------- Integraciones ----------

const cargarIntegraciones = seguro(async () => {
  const { integraciones: i } = await A("/config");
  $("#email-webhook").textContent = i.emailWebhook;
  $("#email-direccion-p").hidden = !i.emailDireccion;
  $("#email-direccion").textContent = i.emailDireccion ?? "";
  $("#wa-webhook").textContent = i.whatsappWebhook;
  $("#wa-estado").innerHTML = i.whatsappConectado
    ? `<span class="ok">Conectado</span> · phone number ID <b>${esc(i.whatsappPhoneNumberId)}</b>`
    : `Sin conectar. Mientras tanto los WhatsApp salientes se simulan en el panel.`;
  $("#wa-desconectar").hidden = !i.whatsappConectado;
  $("#form-wa-conectar").elements.phoneNumberId.value = i.whatsappPhoneNumberId ?? "";
  const reg = await A("/whatsapp/registro").catch(() => ({ disponible: false }));
  registroMeta = reg;
  $("#wa-registro-fila").hidden = $("#wa-registro-ayuda").hidden = !reg.disponible;
  $("#wa-estado").innerHTML += i.whatsappConectado && i.whatsappModo === "compartido" ? ` · compartido con tu WhatsApp Business del móvil` : "";
  $("#wa-contactos-tarjeta").hidden = !(i.whatsappConectado && i.whatsappModo === "compartido");
  if (i.whatsappConectado && i.whatsappModo === "compartido") cargarContactosWa();
  $("#wa-manual").open = !reg.disponible && !i.whatsappConectado;
  $("#wa-plantillas-tarjeta").hidden = !i.whatsappConectado;
  if (i.whatsappConectado) cargarPlantillasWa(i.whatsappGestionPlantillas);
  $("#tg-estado").innerHTML = i.telegramConectado
    ? `<span class="ok">Conectado</span> · <a href="https://t.me/${esc(i.telegramBot)}" target="_blank" rel="noopener">t.me/${esc(i.telegramBot)}</a>`
    : `Sin conectar.`;
  $("#tg-desconectar").hidden = !i.telegramConectado;
  pintarMetaSocial(i.metaPagina);
  const bz = i.buzon;
  $("#buzon-estado").innerHTML = bz
    ? `<span class="ok">Conectado</span> · <b>${esc(bz.usuario)}</b>` +
      (bz.revisado ? ` · última revisión ${new Date(bz.revisado).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" })}` : "") +
      (bz.error ? `<br><span class="error">Error: ${esc(bz.error)}</span>` : "")
    : "Sin conectar.";
  $("#buzon-revisar").hidden = !bz;
  $("#buzon-desconectar").hidden = !bz;
});
$("#form-buzon").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  const d = Object.fromEntries(new FormData(e.target));
  d.puerto = Number(d.puerto || 993);
  aviso("Comprobando el buzón…");
  const r = await A("/buzon", "PUT", d);
  e.target.elements.contrasena.value = "";
  aviso(`Buzón conectado: ${r.usuario}`);
  cargarIntegraciones();
}));
$("#buzon-revisar").addEventListener("click", seguro(async () => {
  const r = await A("/buzon/revisar", "POST", {});
  aviso(`Revisado: ${r.portal} de portales, ${r.cliente} de clientes, ${r.ignorado} sin contestar`);
  cargarIntegraciones();
}));
$("#buzon-desconectar").addEventListener("click", seguro(async () => {
  if (!confirm("¿Desconectar el buzón? La app dejará de leer los correos de la agencia.")) return;
  await A("/buzon", "DELETE", {});
  cargarIntegraciones();
}));
$("#form-tg-conectar").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  const r = await A("/telegram", "PUT", Object.fromEntries(new FormData(e.target)));
  e.target.elements.token.value = "";
  aviso(`Bot conectado: @${r.bot}`);
  cargarIntegraciones();
  cargar();
}));
$("#tg-desconectar").addEventListener("click", seguro(async () => {
  if (!confirm("¿Desconectar el bot de Telegram? El asistente dejará de recibir y enviar por Telegram.")) return;
  await A("/telegram", "DELETE");
  cargarIntegraciones();
  cargar();
}));
$("#form-wa-conectar").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  const r = await A("/whatsapp", "PUT", Object.fromEntries(new FormData(e.target)));
  e.target.elements.token.value = "";
  aviso(`Conectado: ${r.numero}${r.nombre ? " · " + r.nombre : ""}`);
  cargarIntegraciones();
  cargar();
}));
// ---------- WhatsApp: alta con Embedded Signup y plantillas ----------

let registroMeta = { disponible: false };
const ESTADOS_PLANTILLA = { APPROVED: ["Aprobada", "ok"], PENDING: ["En revisión", ""], IN_APPEAL: ["En apelación", ""], REJECTED: ["Rechazada", "error"], PAUSED: ["Pausada", "error"], DISABLED: ["Desactivada", "error"] };

function cargarSdkMeta(conf = registroMeta) {
  if (window.FB) return Promise.resolve(window.FB);
  return new Promise((ok, mal) => {
    window.fbAsyncInit = () => {
      window.FB.init({ appId: conf.appId, autoLogAppEvents: true, xfbml: false, version: conf.version });
      ok(window.FB);
    };
    const s = document.createElement("script");
    s.src = "https://connect.facebook.net/es_ES/sdk.js";
    s.async = true;
    s.crossOrigin = "anonymous";
    s.onerror = () => mal(new Error("No se pudo cargar el SDK de Meta. Revisa el bloqueador de anuncios."));
    document.head.append(s);
  });
}

/**
 * Abre la ventana de Meta y espera a la vez el código (FB.login) y el número y la WABA (postMessage).
 * compartido: alta en coexistencia, el número sigue funcionando en la app WhatsApp Business del móvil.
 */
async function registroEmbebido(compartido = false) {
  const FB = await cargarSdkMeta();
  let datos = null;
  const alMensaje = (ev) => {
    if (!/(^|\.)facebook\.com$/.test(new URL(ev.origin).hostname)) return;
    try {
      const d = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
      if (d?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (d.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") datos = { ...d.data, compartido: true };
      else if (d.event === "FINISH" || d.event === "FINISH_ONLY_WABA") datos = d.data;
      else if (d.event === "CANCEL") datos = { cancelado: true, paso: d.data?.current_step };
    } catch {}
  };
  window.addEventListener("message", alMensaje);
  try {
    const codigo = await new Promise((ok) => {
      FB.login((r) => ok(r?.authResponse?.code ?? null), {
        config_id: registroMeta.configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, featureType: compartido ? "whatsapp_business_app_onboarding" : "", sessionInfoVersion: "3" },
      });
    });
    // El postMessage puede llegar justo después del callback
    for (let i = 0; i < 20 && !datos; i++) await new Promise((r) => setTimeout(r, 150));
    if (!codigo || datos?.cancelado) throw new Error("Has cerrado la ventana de Meta antes de terminar");
    if (!datos?.phone_number_id || !datos?.waba_id) throw new Error("Meta no devolvió el número. Vuelve a intentarlo y termina todos los pasos.");
    // El modo lo decide el evento que devuelve Meta, no el botón
    return { codigo, phoneNumberId: datos.phone_number_id, wabaId: datos.waba_id, modo: datos.compartido ? "compartido" : "independiente" };
  } finally {
    window.removeEventListener("message", alMensaje);
  }
}

const conectarWhatsApp = (compartido) => seguro(async () => {
  const d = await registroEmbebido(compartido);
  aviso("Conectando el número…");
  const r = await A("/whatsapp/registro", "POST", d);
  if (r.modo === "compartido") {
    aviso(r.agenda === false
      ? `Conectado: ${r.numero}. No se ha podido traer tu agenda: añade a mano los contactos personales.`
      : `Conectado: ${r.numero}. En unos minutos llega tu agenda: revisa abajo qué contactos son personales.`);
  } else aviso(`Conectado: ${r.numero}${r.nombre ? " · " + r.nombre : ""}`);
  await cargarIntegraciones();
  cargar();
  if (r.modo === "compartido") $("#wa-contactos-tarjeta").scrollIntoView({ behavior: "smooth", block: "start" });
});
$("#wa-registro").addEventListener("click", conectarWhatsApp(false));
$("#wa-registro-compartido").addEventListener("click", conectarWhatsApp(true));

// ---------- WhatsApp compartido: contactos personales ----------

const cargarContactosWa = seguro(async () => {
  const { contactos, porRevisar = [] } = await A("/whatsapp/contactos");
  const etiqueta = (c) => `<span title="${esc(c.telefono)}">${esc(c.nombre || "+" + c.telefono)}${c.nombre ? ` <small>+${esc(c.telefono)}</small>` : ""}</span>`;
  const pendientes = contactos.filter((c) => c.estado === "pendiente");
  $("#wa-pendientes").hidden = !pendientes.length;
  $("#wa-pend-lista").innerHTML = pendientes.map((c) => `<label><input type="checkbox" value="${esc(c.telefono)}" checked />${etiqueta(c)}</label>`).join("");
  $("#wa-revisar").hidden = !porRevisar.length;
  $("#wa-revisar-lista").innerHTML = porRevisar.map((p) => `<div class="wa-revisar">
      <div>${etiqueta(p)} <small>${p.motivo === "contestado" ? "le contestaste desde el móvil" : "no parece de inmuebles"} · ${new Date(p.en).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" })}</small></div>
      <blockquote>${p.mensajes.map((m) => esc(m.texto)).join("<br>")}</blockquote>
      <div class="fila-botones"><button type="button" data-revisar="${esc(p.telefono)}" data-como="personal">Es personal</button><button type="button" class="primario" data-revisar="${esc(p.telefono)}" data-como="cliente">Es cliente</button></div>
    </div>`).join("");
  const personales = contactos.filter((c) => c.estado === "personal");
  $("#wa-personales").innerHTML = personales.length
    ? personales.map((c) => `<div class="wa-contacto">${etiqueta(c)}<button type="button" data-quitar="${esc(c.telefono)}" title="Deja de ser personal: el asistente le contestará">Quitar</button></div>`).join("")
    : `<p class="ayuda">Todavía no hay ninguno.</p>`;
});
const marcarPendientes = (v) => $$("#wa-pend-lista input").forEach((x) => (x.checked = v));
$("#wa-pend-todos").addEventListener("click", () => marcarPendientes(true));
$("#wa-pend-ninguno").addEventListener("click", () => marcarPendientes(false));
$("#wa-pend-guardar").addEventListener("click", seguro(async () => {
  const cajas = $$("#wa-pend-lista input");
  const personales = cajas.filter((x) => x.checked).map((x) => x.value);
  const clientes = cajas.filter((x) => !x.checked).map((x) => x.value);
  await A("/whatsapp/contactos/clasificar", "POST", { personales, clientes });
  aviso(`Guardado: ${personales.length} personales y ${clientes.length} clientes`);
  cargarContactosWa();
}));
$("#wa-revisar-lista").addEventListener("click", seguro(async (e) => {
  const b = e.target.closest("[data-revisar]");
  if (!b) return;
  const r = await A(`/whatsapp/por-revisar/${encodeURIComponent(b.dataset.revisar)}/${b.dataset.como}`, "POST", {});
  aviso(b.dataset.como === "cliente" ? "Pasa al CRM como cliente. Contéstale tú; lo siguiente que escriba lo atiende el asistente." : "Marcado como personal");
  cargarContactosWa();
  if (r.leadId) cargar();
}));
$("#wa-personales").addEventListener("click", seguro(async (e) => {
  const tel = e.target.closest("[data-quitar]")?.dataset.quitar;
  if (!tel) return;
  await A(`/whatsapp/contactos/${encodeURIComponent(tel)}`, "DELETE", {});
  cargarContactosWa();
}));
$("#form-wa-personal").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  await A("/whatsapp/contactos", "POST", Object.fromEntries(new FormData(e.target)));
  e.target.reset();
  cargarContactosWa();
}));

// ---------- Facebook Messenger e Instagram ----------

let confSocial = { disponible: false };
const pintarMetaSocial = seguro(async (p) => {
  $("#meta-estado").innerHTML = p
    ? `<span class="ok">Conectado</span> · página <b>${esc(p.nombre ?? p.id)}</b>` +
      (p.instagramUsuario ? ` · Instagram <a href="https://instagram.com/${esc(p.instagramUsuario)}" target="_blank" rel="noopener">@${esc(p.instagramUsuario)}</a>` : ` · <span class="error">sin cuenta de Instagram vinculada a la página</span>`)
    : "Sin conectar.";
  $("#meta-desconectar").hidden = !p;
  $("#meta-elegir").hidden = true;
  confSocial = await A("/meta-social").catch(() => ({ disponible: false }));
  $("#meta-conectar-fila").hidden = !confSocial.disponible && !p;
  $("#meta-conectar").hidden = !confSocial.disponible;
  $("#meta-conectar").textContent = p ? "Cambiar de página" : "Conectar Facebook e Instagram";
  if (!confSocial.disponible && !p) $("#meta-estado").textContent = "Sin conectar. SuarEx aún no ha activado la conexión con Facebook e Instagram.";
});

/** Inicio de sesión de Facebook: devuelve el token de la persona para ver sus páginas. */
async function entrarFacebook() {
  const FB = await cargarSdkMeta(confSocial);
  const opciones = confSocial.configId ? { config_id: confSocial.configId } : { scope: confSocial.permisos.join(","), return_scopes: true, auth_type: "rerequest" };
  const token = await new Promise((ok) => FB.login((r) => ok(r?.authResponse?.accessToken ?? null), opciones));
  if (!token) throw new Error("Has cerrado la ventana de Facebook antes de terminar");
  return token;
}

async function conectarPagina(token, paginaId) {
  aviso("Conectando la página…");
  const r = await A("/meta-social", "POST", { token, ...(paginaId ? { paginaId } : {}) });
  if (r.elegir) {
    $("#meta-paginas").innerHTML = r.elegir.map((p) => `<button type="button" data-pagina="${esc(p.id)}">${esc(p.nombre)}${p.instagram ? ` · @${esc(p.instagram)}` : ""}</button>`).join("");
    $("#meta-elegir").hidden = false;
    $("#meta-paginas").onclick = seguro(async (e) => {
      const b = e.target.closest("[data-pagina]");
      if (b) await conectarPagina(token, b.dataset.pagina);
    });
    aviso("Elige la página de la agencia");
    return;
  }
  aviso(`Conectado: ${r.pagina}${r.instagram ? " · @" + r.instagram : " (sin Instagram vinculado)"}`);
  cargarIntegraciones();
  cargar();
}

$("#meta-conectar").addEventListener("click", seguro(async () => conectarPagina(await entrarFacebook())));
$("#meta-desconectar").addEventListener("click", seguro(async () => {
  if (!confirm("¿Desconectar Facebook e Instagram? El asistente dejará de recibir y contestar los mensajes de la página y de Instagram.")) return;
  await A("/meta-social", "DELETE");
  cargarIntegraciones();
  cargar();
}));

function filaPlantilla(p, enMeta) {
  const [etq, clase] = ESTADOS_PLANTILLA[p.estado] ?? (p.estado ? [p.estado, ""] : ["No está en Meta", "error"]);
  const acciones = `<div class="botones-celda apiladas">${enMeta
    ? `<button class="pequeno" data-borrar-plantilla="${esc(p.nombre)}">Borrar en Meta</button>`
    : `<button class="pequeno primario" data-publicar-plantilla="${esc(p.nombre)}" data-categoria="${esc(p.categoria)}">Enviar a Meta</button><button class="pequeno" data-quitar-plantilla="${esc(p.nombre)}">Borrar</button>`}</div>`;
  return `<tr><td><b>${esc(p.nombre)}</b>${p.categoria ? `<br><small>${p.categoria === "MARKETING" ? "Marketing" : "Servicio"}</small>` : ""}</td>
    <td><span class="${clase}">${esc(etq)}</span>${p.motivoRechazo ? `<br><small class="error">${esc(p.motivoRechazo)}</small>` : ""}</td>
    <td style="white-space:pre-wrap">${esc(p.texto)}</td><td>${acciones}</td></tr>`;
}

let textosPlantillasApp = {};
const cargarPlantillasWa = seguro(async (gestion = true) => {
  const caja = $("#wa-plantillas-lista");
  if (!gestion) {
    caja.innerHTML = `<p class="ayuda">Para gestionar plantillas hace falta el ID de la cuenta de WhatsApp Business. Vuelve a conectar con «Conectar con Meta» o añádelo en «Conectar a mano».</p>`;
    $("#form-wa-plantilla").hidden = true;
    return;
  }
  $("#form-wa-plantilla").hidden = false;
  caja.innerHTML = `<p class="ayuda">Consultando Meta…</p>`;
  const r = await A("/whatsapp/plantillas");
  textosPlantillasApp = Object.fromEntries(r.app.map((p) => [p.nombre, p.texto]));
  const nombresMeta = new Set(r.meta.map((p) => p.nombre));
  const soloApp = r.app.filter((p) => !nombresMeta.has(p.nombre));
  caja.innerHTML = `<div class="tabla-scroll"><table><thead><tr><th>Plantilla</th><th>Estado en Meta</th><th>Texto</th><th></th></tr></thead><tbody>
    ${r.meta.map((p) => filaPlantilla(p, true)).join("")}
    ${soloApp.map((p) => filaPlantilla(p, false)).join("")}
    </tbody></table></div>` + (r.importadas.length ? `<p class="ayuda">Añadidas a la app desde Meta: ${r.importadas.map(esc).join(", ")}</p>` : "");
});
$("#wa-plantillas-actualizar").addEventListener("click", () => cargarPlantillasWa(true));
$("#wa-plantillas-lista").addEventListener("click", seguro(async (e) => {
  const pub = e.target.closest("[data-publicar-plantilla]");
  const bor = e.target.closest("[data-borrar-plantilla]");
  const qui = e.target.closest("[data-quitar-plantilla]");
  if (qui) {
    const nombre = qui.dataset.quitarPlantilla;
    if (!confirm(`¿Borrar la plantilla «${nombre}» de la app? No está en Meta, así que allí no cambia nada.`)) return;
    await A(`/whatsapp/plantillas/${encodeURIComponent(nombre)}?soloApp=1`, "DELETE");
    aviso(`«${nombre}» borrada`);
    cargarPlantillasWa(true);
  } else if (pub) {
    const nombre = pub.dataset.publicarPlantilla;
    pub.disabled = true;
    await A("/whatsapp/plantillas", "POST", { nombre, texto: textosPlantillasApp[nombre], categoria: pub.dataset.categoria });
    aviso(`«${nombre}» enviada a Meta para revisión`);
    cargarPlantillasWa(true);
  } else if (bor) {
    const nombre = bor.dataset.borrarPlantilla;
    if (!confirm(`¿Borrar la plantilla «${nombre}» en Meta? No se podrá volver a crear con el mismo nombre durante 30 días.`)) return;
    await A(`/whatsapp/plantillas/${encodeURIComponent(nombre)}`, "DELETE");
    aviso(`«${nombre}» borrada en Meta`);
    cargarPlantillasWa(true);
  }
}));
$("#form-wa-plantilla").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  const d = Object.fromEntries(new FormData(e.target));
  const r = await A("/whatsapp/plantillas", "POST", d);
  aviso(`«${d.nombre}» enviada a Meta (${ESTADOS_PLANTILLA[r.estado]?.[0] ?? r.estado})`);
  e.target.reset();
  cargarPlantillasWa(true);
}));

$("#wa-desconectar").addEventListener("click", seguro(async () => {
  if (!confirm("¿Desconectar el número de WhatsApp? El asistente dejará de recibir y enviar por WhatsApp.")) return;
  await A("/whatsapp", "DELETE");
  cargarIntegraciones();
  cargar();
}));
$("#regenerar-email").addEventListener("click", seguro(async () => {
  if (!confirm("La URL actual dejará de funcionar y tendrás que cambiarla en el proveedor de email. ¿Seguir?")) return;
  await A("/email/regenerar", "POST");
  cargarIntegraciones();
}));

iniciar().catch((e) => aviso(e.message, true));

// ---------- Ayuda: incidencias hacia SuarEx ----------

const erroresRecientes = [];
window.addEventListener("error", (e) => erroresRecientes.push(String(e.message).slice(0, 300)) && erroresRecientes.length > 5 && erroresRecientes.shift());
window.addEventListener("unhandledrejection", (e) => erroresRecientes.push(String(e.reason?.message ?? e.reason).slice(0, 300)) && erroresRecientes.length > 5 && erroresRecientes.shift());

const TIPO_INC = { fallo: "No funciona", duda: "Duda", peticion: "Petición", automatica: "Aviso automático" };
const ESTADO_INC = { abierta: "Abierta", en_curso: "En curso", resuelta: "Resuelta" };
const fechaCorta = (iso) => new Date(iso).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" });
function verAyuda(parte) {
  for (const id of ["ayuda-lista", "ayuda-form", "ayuda-detalle"]) $("#" + id).hidden = id !== parte;
}
async function abrirAyuda() {
  const lista = await A("/incidencias");
  $("#tabla-incidencias").innerHTML = lista.length ? lista.map((i) => `<tr data-inc="${i.id}" style="cursor:pointer">
    <td><a href="#" data-inc="${i.id}">${esc(i.titulo)}</a>${i.ultimoDe === "suarex" && i.estado !== "resuelta" ? ' <span class="ok">· respuesta nueva</span>' : ""}</td>
    <td>${TIPO_INC[i.tipo]}</td><td>${ESTADO_INC[i.estado]}</td><td>${fechaCorta(i.actualizadaEn)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="vacio">Todavía no has consultado nada.</td></tr>`;
  verAyuda("ayuda-lista");
  if (!$("#dlg-ayuda").open) $("#dlg-ayuda").showModal();
}
async function verIncidencia(id) {
  const i = await A(`/incidencias/${id}`);
  $("#ayuda-detalle").dataset.id = id;
  $("#ayuda-titulo").textContent = i.titulo;
  $("#ayuda-estado").textContent = `${TIPO_INC[i.tipo]} · ${ESTADO_INC[i.estado]} · abierta el ${fechaCorta(i.creadaEn)}${i.autor ? " por " + i.autor : ""}`;
  const quien = { agencia: (m) => m.autor ?? "Agencia", suarex: (m) => `SuarEx${m.autor ? " (" + m.autor + ")" : ""}`, sistema: () => "La app" };
  $("#ayuda-mensajes").innerHTML = i.mensajes.map((m) => `<div class="tarjeta" style="margin:6px 0;padding:10px;${m.de === "suarex" ? "background:#f0fdfa" : ""}">
    <div class="ayuda"><b>${esc(quien[m.de](m))}</b> · ${fechaCorta(m.en)}</div><div style="white-space:pre-wrap">${esc(m.texto)}</div></div>`).join("");
  $("#ayuda-responder").reset();
  verAyuda("ayuda-detalle");
}
$("#btn-ayuda").addEventListener("click", seguro(abrirAyuda));
$("#tabla-incidencias").addEventListener("click", seguro(async (e) => {
  const id = e.target.closest("[data-inc]")?.dataset.inc;
  if (!id) return;
  e.preventDefault();
  await verIncidencia(id);
}));
$("#ayuda-nueva").addEventListener("click", () => {
  $("#ayuda-form").reset();
  verAyuda("ayuda-form");
});
for (const b of document.querySelectorAll(".volver-ayuda")) b.addEventListener("click", seguro(abrirAyuda));
for (const b of document.querySelectorAll(".cerrar-ayuda")) b.addEventListener("click", () => $("#dlg-ayuda").close());
$("#ayuda-form").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const pantalla = document.querySelector("#pestanas .activa")?.textContent ?? "";
  const inc = await A("/incidencias", "POST", {
    tipo: f.tipo.value, titulo: f.titulo.value.trim(), texto: f.texto.value.trim(),
    contexto: { pantalla, navegador: navigator.userAgent.slice(0, 300), errores: erroresRecientes.slice(-5) },
  });
  aviso("Enviado. Te avisaremos por email cuando haya respuesta.");
  await verIncidencia(inc.id);
}));
$("#ayuda-responder").addEventListener("submit", seguro(async (e) => {
  e.preventDefault();
  const id = $("#ayuda-detalle").dataset.id;
  await A(`/incidencias/${id}/mensajes`, "POST", { texto: e.target.elements.texto.value.trim() });
  await verIncidencia(id);
}));

// ---------- Quejas y privacidad ----------

const CAT_QUEJA = { trato: "trato", visita: "visita", inmueble: "inmueble", otro: "otro" };
const DERECHO = { acceso: "ver sus datos", rectificacion: "corregir sus datos", supresion: "borrar sus datos", oposicion: "que no le escribáis", limitacion: "limitar el uso", portabilidad: "llevarse sus datos" };
const hoyYmd = () => new Date().toISOString().slice(0, 10);
function marcarPestanaQuejas(lista) {
  const n = lista.filter((s) => s.estado === "abierta").length;
  $("#tab-quejas").textContent = n ? `Reportes (${n})` : "Reportes";
}
async function contarQuejas() {
  const lista = await A("/solicitudes").catch(() => null);
  if (lista) marcarPestanaQuejas(lista);
}
async function pintarQuejas() {
  if (!esAdmin()) return;
  const lista = await A("/solicitudes");
  marcarPestanaQuejas(lista);
  const com = (id) => estado?.comerciales.find((c) => c.id === id)?.nombre;
  $("#tabla-quejas").innerHTML = lista.length ? lista.map((s) => {
    const dias = s.plazo ? Math.round((Date.parse(s.plazo) - Date.parse(hoyYmd())) / 86_400_000) : null;
    const plazo = !s.plazo ? "—" : s.estado === "resuelta" ? s.plazo.split("-").reverse().join("/")
      : dias < 0 ? `<span class="error">Vencido hace ${-dias} d</span>` : `<span class="${dias <= 7 ? "error" : ""}">${s.plazo.split("-").reverse().join("/")} (${dias} d)</span>`;
    const tipo = s.tipo === "queja" ? `Queja · ${CAT_QUEJA[s.categoria] ?? s.categoria}${s.sobreComercialId ? ` · sobre ${esc(com(s.sobreComercialId) ?? "su comercial")}` : ""}` : `Privacidad · ${DERECHO[s.categoria] ?? s.categoria}`;
    return `<tr><td>${new Date(s.creadaEn).toLocaleDateString("es-ES")}</td><td>${tipo}</td>
      <td>${s.leadId ? `<a href="#" data-ir-lead="${s.leadId}">${esc(s.cliente ?? "Contacto")}</a>` : esc(s.cliente ?? "(borrado)")}</td>
      <td>${esc(s.texto)}${s.nota ? `<br><span class="ayuda">Nota: ${esc(s.nota)}</span>` : ""}</td><td>${plazo}</td>
      <td>${s.estado === "abierta" ? "Pendiente" : "Resuelta"}</td>
      <td>${s.estado === "abierta" ? `<button data-resolver="${s.id}">Marcar resuelta</button>` : `<button data-reabrir="${s.id}">Reabrir</button>`}</td></tr>`;
  }).join("") : `<tr><td colspan="7" class="vacio">Ninguna queja ni petición de privacidad.</td></tr>`;
}
$("#tabla-quejas").addEventListener("click", seguro(async (e) => {
  const lead = e.target.dataset.irLead;
  if (lead) {
    e.preventDefault();
    mostrarVista("conversaciones");
    abrirLead(lead);
    return;
  }
  const r = e.target.dataset.resolver;
  if (r) {
    const nota = prompt("¿Cómo se ha resuelto? (queda anotado; opcional)") ?? "";
    await A(`/solicitudes/${r}`, "PUT", { estado: "resuelta", nota });
  }
  const ab = e.target.dataset.reabrir;
  if (ab) await A(`/solicitudes/${ab}`, "PUT", { estado: "abierta" });
  if (r || ab) await pintarQuejas();
}));

// ---------- CRM: lo que está pasando, de un vistazo ----------
// La nota de intención, la etapa y el siguiente paso de cada contacto vienen
// calculados del servidor (src/crm.ts) a partir de lo que ya hace el asistente.

const NIVEL = { listo: "Listo para visitar", interesado: "Interesado", seguimiento: "En seguimiento", porConocer: "Por conocer", frio: "Frío", descartado: "Baja" };
const COLUMNAS = [
  ["nuevo", "Nuevos", "Acaban de escribir. El asistente ya les contesta."],
  ["conversando", "Conversando", "El asistente les hace las preguntas."],
  ["cualificado", "Cualificados", "Sabemos qué buscan. Toca proponer visita."],
  ["visita", "Visita agendada", "Tienen día y hora con un comercial."],
  ["persona", "Te necesitan", "Los lleva una persona del equipo."],
];
function nombreLead(l) {
  return l.nombre ?? l.telefono ?? l.email ?? `Contacto de ${{ messenger: "Messenger", instagram: "Instagram" }[l.canal] ?? "Telegram"}`;
}
const iniciales = (n) => String(n ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join("") || "·";
function haceCuanto(iso) {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return "ahora";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? "ayer" : `hace ${d} días`;
}
// Esperando de verdad: el cliente escribió lo último hace más de 10 minutos y nadie contestó.
const esperaLarga = (l) => l.crm?.esperandoDesde && Date.now() - Date.parse(l.crm.esperandoDesde) > 10 * 60000;
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const barra = (l) => `<div class="intencion ${l.crm.nivel}" title="Intención ${l.crm.puntos} %"><i style="width:${l.crm.puntos}%"></i></div>`;

function filtrarCrm(leads) {
  const q = $("#crm-buscar").value.trim().toLowerCase();
  const c = $("#crm-comercial").value;
  return leads.filter((l) => {
    if (c === "_sin" ? l.comercialId : c && l.comercialId !== c) return false;
    if (!q) return true;
    return [l.nombre, l.telefono, l.email, l.inmuebleRef].some((x) => String(x ?? "").toLowerCase().includes(q));
  });
}

function pintarCrm() {
  if (!estado) return;
  const { metricas } = estado;
  const leads = leadsVisibles();
  const visitas = soloMios() ? estado.visitas.filter((v) => v.comercialId === yo.usuario.comercialId) : estado.visitas;
  const ahora = Date.now();
  const activos = leads.filter((l) => l.crm && l.estado !== "descartado");
  const teNecesitan = activos.filter((l) => l.estado === "humano");
  const esperando = activos.filter(esperaLarga);
  const listos = activos.filter((l) => l.crm.nivel === "listo");
  const hoy = new Date().toDateString();
  const nuevosHoy = leads.filter((l) => new Date(l.creadoEn).toDateString() === hoy);
  const proximas = visitas.filter((v) => v.estado !== "cancelada" && Date.parse(v.fin) > ahora);
  const visitasHoy = proximas.filter((v) => new Date(v.inicio).toDateString() === hoy);

  // Titular en lenguaje normal: lo más urgente primero.
  const titular = esperando.length
    ? `${esperando.length === 1 ? "Un cliente te está" : `${esperando.length} clientes te están`} esperando`
    : teNecesitan.length
      ? `${teNecesitan.length === 1 ? "Un contacto necesita" : `${teNecesitan.length} contactos necesitan`} a una persona`
      : listos.length
        ? `${listos.length === 1 ? "Hay un contacto listo" : `Hay ${listos.length} contactos listos`} para visitar`
        : leads.length ? "Todo en orden: el asistente lo lleva al día" : "Aún no ha escrito nadie";
  $("#crm-titular").textContent = titular;
  const t = metricas.respuestaMediaSegundos;
  const frases = [
    nuevosHoy.length ? `Hoy han entrado <b>${nuevosHoy.length}</b> ${nuevosHoy.length === 1 ? "contacto nuevo" : "contactos nuevos"}.` : "Hoy no ha entrado ningún contacto nuevo todavía.",
    t !== null ? `El asistente contesta en <b>${t < 120 ? `${t} segundos` : `${Math.round(t / 60)} minutos`}</b> de media, a cualquier hora.` : "",
    visitasHoy.length ? `Hoy hay <b>${visitasHoy.length}</b> ${visitasHoy.length === 1 ? "visita" : "visitas"}; en total quedan <b>${proximas.length}</b> por hacer.` : proximas.length ? `Quedan <b>${proximas.length}</b> ${proximas.length === 1 ? "visita agendada" : "visitas agendadas"}.` : "",
    listos.length && (esperando.length || teNecesitan.length) ? `<b>${listos.length}</b> ${listos.length === 1 ? "está listo" : "están listos"} para visitar.` : "",
  ].filter(Boolean);
  $("#crm-frases").innerHTML = frases.map((f) => `<li>${f}</li>`).join("");
  $(".crm-hoy").classList.toggle("alerta", esperando.length > 0);

  // Cifras clave
  const cualificados = leads.filter(esCualificado).length;
  const respondidos = leads.reduce((s, l) => s + (l.mensajesAgente ?? 0), 0);
  $("#crm-kpis").innerHTML = [
    [leads.length, "contactos", `${nuevosHoy.length} hoy`],
    [t === null ? "–" : t < 120 ? `${t} s` : `${Math.round(t / 60)} min`, "en contestar", "de media"],
    [cualificados, "cualificados", `${pct(cualificados, leads.length)} % del total`],
    [proximas.length, "visitas por hacer", visitasHoy.length ? `${visitasHoy.length} hoy` : "ninguna hoy"],
    [teNecesitan.length, "te necesitan", esperando.length ? `${esperando.length} esperando respuesta` : "nadie esperando", teNecesitan.length ? "aviso" : ""],
    [respondidos, "mensajes del asistente", "que no has escrito tú"],
  ].map(([v, l, s, c]) => `<div class="crm-kpi ${c ?? ""}"><b>${v}</b><span>${l}</span><small>${s}</small></div>`).join("");

  pintarOportunidades();

  // Prioridad: quién merece atención antes (primero los que esperan, luego por intención).
  const orden = [...activos].sort((a, b) => (esperaLarga(b) - esperaLarga(a)) || b.crm.puntos - a.crm.puntos);
  $("#crm-prioridad").innerHTML = orden.length ? orden.slice(0, 7).map((l, i) => `
    <button type="button" class="crm-fila" data-lead="${l.id}">
      <span class="crm-pos">${i + 1}</span>
      <span class="crm-quien"><b>${esc(nombreLead(l))}</b><small>${esc(l.crm.siguientePaso)}</small></span>
      <span class="crm-nota"><span class="nivel ${l.crm.nivel}">${NIVEL[l.crm.nivel]}</span>${barra(l)}<em>${l.crm.puntos} %</em></span>
    </button>`).join("") : `<div class="vacio">Cuando entren contactos verás aquí a quién atender primero.</div>`;

  // Embudo: de todos los que entran, cuántos llegan a cada paso.
  const conVisita = new Set(visitas.filter((v) => v.estado !== "cancelada").map((v) => v.leadId));
  const visitaron = new Set(visitas.filter((v) => v.estado !== "cancelada" && Date.parse(v.fin) <= ahora).map((v) => v.leadId));
  const pasos = [
    ["Entran", leads.length],
    ["Contestados", leads.filter((l) => l.primeraRespuestaEn || l.contestado).length],
    ["Cualificados", cualificados],
    ["Con visita", conVisita.size],
    ["Ya visitaron", visitaron.size],
  ];
  $("#crm-embudo").innerHTML = pasos.map(([n, v], i) => `
    <div class="paso"><span class="paso-n">${n}</span>
      <div class="paso-barra"><i style="width:${Math.max(pct(v, pasos[0][1]), v ? 4 : 0)}%"></i></div>
      <b>${v}</b><small>${i ? `${pct(v, pasos[0][1])} %` : ""}</small></div>`).join("") + consejoEmbudo(pasos);

  // Selector de comercial (se rellena una vez por agencia)
  const sel = $("#crm-comercial");
  const opciones = `<option value="">Todos los comerciales</option>${estado.comerciales.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("")}<option value="_sin">Sin comercial</option>`;
  if (sel.dataset.agencia !== agenciaId) { sel.innerHTML = opciones; sel.dataset.agencia = agenciaId; }

  // Tablero por etapas
  const visibles = filtrarCrm(leads.filter((l) => l.crm));
  const bajas = visibles.filter((l) => l.crm.etapa === "descartado").length;
  // Cada columna tiene su propio scroll: se guarda dónde estaba para no saltar arriba al repintar.
  const scrolls = Object.fromEntries($$("#crm-tablero .col").map((c) => [c.dataset.etapa, c.querySelector(".col-lista")?.scrollTop || 0]));
  $("#crm-tablero").innerHTML = COLUMNAS.map(([etapa, titulo, ayuda]) => {
    const tarjetas = visibles.filter((l) => l.crm.etapa === etapa).sort((a, b) => (esperaLarga(b) - esperaLarga(a)) || b.crm.puntos - a.crm.puntos);
    return `<div class="col ${etapa}" data-etapa="${etapa}">
      <div class="col-cab"><button type="button" class="col-titulo" data-ampliar="${etapa}" title="Ver todos en lista"><b>${titulo}</b></button><span class="cuenta">${tarjetas.length}</span></div>
      <p class="col-ayuda">${ayuda}</p>
      <div class="col-lista">${tarjetas.map((l) => {
        const i = estado.inmuebles.find((x) => x.ref === l.inmuebleRef);
        const com = nombreComercial(l.comercialId);
        const d = l.crm.datos;
        return `<button type="button" class="ctarjeta ${esperaLarga(l) ? "espera" : ""}" data-lead="${l.id}" draggable="true">
          <div class="ct-fila"><b>${esc(nombreLead(l))}</b>${l.temperatura ? `<span class="chip ${l.temperatura}">${l.temperatura}</span>` : ""}</div>
          ${i ? `<div class="ct-piso">${esc(i.ref)} · ${esc(i.titulo)}</div>` : ""}
          <div class="ct-nota">${barra(l)}<em>${l.crm.puntos} %</em></div>
          <div class="ct-paso">${esc(l.crm.siguientePaso)}</div>
          <div class="ct-pie">
            <span title="${d.faltan.length ? "Falta: " + esc(d.faltan.join(", ")) : "Ficha completa"}" class="ct-datos ${d.tiene === d.total ? "ok" : ""}">Ficha ${d.tiene}/${d.total}</span>
            <span>${esperaLarga(l) ? `<b class="ct-espera">Esperando ${haceCuanto(l.crm.esperandoDesde).replace("hace ", "")}</b>` : haceCuanto(l.crm.ultimaActividad)}</span>
            ${com ? `<span class="avatar mini" title="${esc(com)}">${esc(iniciales(com))}</span>` : ""}
          </div>
        </button>`;
      }).join("") || `<div class="col-vacia">Nadie aquí</div>`}</div>
      ${tarjetas.length > 4 ? `<button type="button" class="ver-todos" data-ampliar="${etapa}">Ver los ${tarjetas.length} en lista →</button>` : ""}
    </div>`;
  }).join("") + (bajas ? `<p class="crm-bajas">${bajas} ${bajas === 1 ? "contacto dado" : "contactos dados"} de baja no se muestran.</p>` : "");
  $$("#crm-tablero .col").forEach((c) => {
    const lista = c.querySelector(".col-lista");
    lista.scrollTop = scrolls[c.dataset.etapa] || 0;
    marcarDesborde(lista);
  });
  if ($("#dlg-columna").open) pintarColumna();
}

// ---------- Cruce de la cartera con los contactos ----------

const MOTIVO = { nuevo: "Piso nuevo", bajada: "Ha bajado de precio", disponible: "Vuelve a estar libre", manual: "Elegido por el equipo" };
const CANAL = { whatsapp: "WhatsApp", telegram: "Telegram", email: "email", messenger: "Messenger", instagram: "Instagram" };
// Textos que el usuario ha cambiado y aún no ha enviado (el panel se repinta con cada novedad)
const borradores = new Map();

function tarjetaPropuesta(p) {
  const l = estado.leads.find((x) => x.id === p.leadId);
  const i = estado.inmuebles.find((x) => x.ref === p.ref);
  if (!l || !i) return "";
  const cuerpo = p.sinPlantilla
    ? `<p class="error">Hace más de 24 h que no escribe por WhatsApp y para escribirle hace falta la plantilla «novedad_inmueble» aprobada en Meta. Pídesela a SuarEx desde Ayuda.</p>`
    : p.soloPlantilla
      ? `<p class="ayuda">Hace más de 24 h que no escribe por WhatsApp: Meta solo deja enviar la plantilla aprobada, que saldrá así:</p><div class="prop-plantilla">${esc(p.texto)}</div>`
      : `<textarea class="prop-texto" rows="3" maxlength="2000" aria-label="Mensaje para ${esc(nombreLead(l))}">${esc(borradores.get(p.id) ?? p.texto)}</textarea>`;
  return `<article class="propuesta" data-propuesta="${p.id}">
    <div class="prop-cab">
      ${miniatura(i, "prop-foto")}
      <div class="prop-datos">
        <div class="ct-fila"><button type="button" class="enlace" data-lead="${l.id}"><b>${esc(nombreLead(l))}</b></button><span class="chip ${p.motivo}">${MOTIVO[p.motivo]}</span></div>
        <small>${esc(i.ref)} · ${esc(i.titulo)} · ${fmtEuros(i.precio)}${i.operacion === "alquiler" ? "/mes" : ""}</small>
      </div>
    </div>
    ${p.razones.length ? `<ul class="razones">${p.razones.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
    ${cuerpo}
    <div class="fila-botones">
      <button type="button" data-descartar>Descartar</button>
      <button type="button" class="primario" data-enviar ${p.sinPlantilla ? "disabled" : ""}>Enviar por ${CANAL[l.canal] ?? l.canal}</button>
    </div>
  </article>`;
}

function pintarOportunidades() {
  const ps = estado.propuestas ?? [];
  $("#crm-oportunidades").hidden = !ps.length;
  // No se repinta mientras alguien escribe en una: perdería el foco
  if ($("#lista-oportunidades").contains(document.activeElement) && document.activeElement.tagName === "TEXTAREA") return;
  $("#lista-oportunidades").innerHTML = ps.map(tarjetaPropuesta).join("");
}

async function accionPropuesta(e) {
  const tarjeta = e.target.closest("[data-propuesta]");
  if (!tarjeta) return;
  const id = tarjeta.dataset.propuesta;
  if (e.target.closest("[data-lead]")) {
    $("#dlg-cruce").open && $("#dlg-cruce").close();
    mostrarVista("conversaciones");
    return abrirLead(e.target.closest("[data-lead]").dataset.lead);
  }
  const boton = e.target.closest("button");
  if (!boton || boton.disabled) return;
  if (boton.dataset.enviar !== undefined) {
    boton.disabled = true;
    try {
      await A(`/propuestas/${id}/enviar`, "POST", { texto: tarjeta.querySelector(".prop-texto")?.value ?? "" });
      aviso("Enviado. Si contesta, el asistente sigue la conversación.");
    } catch (err) {
      boton.disabled = false;
      throw err;
    }
  } else if (boton.dataset.descartar !== undefined) {
    await A(`/propuestas/${id}/descartar`, "POST");
  } else return;
  borradores.delete(id);
  tarjeta.remove();
  await cargar();
}
for (const lista of ["#lista-oportunidades", "#lista-cruce", "#encajan-lead"]) {
  $(lista).addEventListener("click", seguro(accionPropuesta));
  $(lista).addEventListener("input", (e) => {
    const t = e.target.closest("[data-propuesta]");
    if (t && e.target.classList.contains("prop-texto")) borradores.set(t.dataset.propuesta, e.target.value);
  });
}

// «¿A quién le encaja?» desde la cartera
async function abrirCruce(ref) {
  const i = estado.inmuebles.find((x) => x.ref === ref);
  const r = await A(`/inmuebles/${encodeURIComponent(ref)}/cruzar`, "POST");
  $("#cruce-titulo").textContent = `¿A quién le encaja ${ref}?`;
  const ya = r.yaEnviadas ? ` Ya se le envió a ${r.yaEnviadas === 1 ? "1 contacto" : `${r.yaEnviadas} contactos`}.` : "";
  $("#cruce-ayuda").textContent = r.propuestas.length
    ? `${r.propuestas.length === 1 ? "Un contacto busca" : `${r.propuestas.length} contactos buscan`} algo como ${i?.titulo ?? ref}. Revisa el mensaje y envíalo a quien quieras.${ya}`
    : `Ningún contacto encaja ahora mismo con este inmueble (por operación, presupuesto, zona y habitaciones).${ya}`;
  estado.propuestas = [...(estado.propuestas ?? []).filter((p) => !r.propuestas.some((x) => x.id === p.id)), ...r.propuestas];
  $("#lista-cruce").innerHTML = r.propuestas.map(tarjetaPropuesta).join("");
  $("#dlg-cruce").showModal();
}
$("#cerrar-cruce").addEventListener("click", () => $("#dlg-cruce").close());
$("#dlg-cruce").addEventListener("close", () => cargar());

// En la ficha: otros pisos de la cartera que le pueden encajar
const encajanCargado = { clave: null };
async function cargarEncajan(lead, forzar = false) {
  const clave = JSON.stringify([lead.id, lead.inmuebleRef, lead.cualificacion, lead.busquedas, estado.inmuebles.map((i) => [i.ref, i.precio, i.estado, i.fotos?.[0]]), (estado.propuestas ?? []).length]);
  if (!forzar && encajanCargado.clave === clave) return;
  encajanCargado.clave = clave;
  if (!tieneF("oportunidades")) {
    $("#encajan-lead").innerHTML = `<div class="vacio">Cruzar la cartera con lo que busca cada contacto es del plan ${esc(enPlan("oportunidades"))}. ${candado("oportunidades")}</div>`;
    return;
  }
  if ($("#encajan-lead").contains(document.activeElement) && document.activeElement.tagName === "TEXTAREA") return;
  let lista;
  try {
    lista = await A(`/leads/${lead.id}/encajan`);
  } catch {
    return;
  }
  if (actual !== lead.id) return;
  $("#encajan-lead").innerHTML = lista.length ? lista.map((x) => {
    const pendiente = x.propuesta?.estado === "pendiente" && (estado.propuestas ?? []).find((p) => p.id === x.propuesta.id);
    if (pendiente) return tarjetaPropuesta(pendiente);
    const i = estado.inmuebles.find((y) => y.ref === x.ref);
    return `<div class="encaja">
      ${miniatura(i, "prop-foto")}
      <div class="prop-datos"><b>${esc(x.ref)} · ${esc(x.titulo)}</b><small>${fmtEuros(x.precio)}${x.operacion === "alquiler" ? "/mes" : ""}${x.barrio ? " · " + esc(x.barrio) : ""}</small>
        <small class="modo">${esc(x.razones.join(" · "))}</small></div>
      ${x.propuesta?.estado === "enviada" ? `<span class="chip visita_agendada" title="${esc(fmtHora(x.propuesta.resueltaEn))}">Enviado</span>` : `<button type="button" data-proponer="${esc(x.ref)}">Proponérselo</button>`}
    </div>`;
  }).join("") : `<div class="vacio">Nada más de la cartera encaja con lo que busca (o aún falta saber su presupuesto).</div>`;
}
$("#encajan-lead").addEventListener("click", seguro(async (e) => {
  const ref = e.target.closest("[data-proponer]")?.dataset.proponer;
  if (!ref || !actual) return;
  const p = await A("/propuestas", "POST", { leadId: actual, ref });
  estado.propuestas = [...(estado.propuestas ?? []).filter((x) => x.id !== p.id), p];
  e.target.closest(".encaja").outerHTML = tarjetaPropuesta(p);
}));

// Dónde se pierde más gente entre un paso y el siguiente, y qué hacer.
const CONSEJOS = {
  Contestados: "Revisa que los canales estén conectados: hay contactos sin respuesta.",
  Cualificados: "Muchos no terminan las preguntas. El asistente les insiste solo; si no, llámales.",
  "Con visita": "Proponer visita a los cualificados es lo que más mueve las ventas.",
  "Ya visitaron": "Confirma las visitas la víspera para que no fallen.",
};
function consejoEmbudo(pasos) {
  if (pasos[0][1] < 3) return "";
  let peor = null;
  for (let i = 1; i < pasos.length - 1; i++) {
    const perdidos = pasos[i - 1][1] - pasos[i][1];
    if (perdidos > 0 && (!peor || perdidos > peor.perdidos)) peor = { perdidos, de: pasos[i - 1], a: pasos[i] };
  }
  if (!peor) return "";
  return `<p class="crm-consejo">Donde más se pierden: entre <b>${peor.de[0].toLowerCase()}</b> y <b>${peor.a[0].toLowerCase()}</b> (de ${peor.de[1]} a ${peor.a[1]}). ${CONSEJOS[peor.a[0]] ?? ""}</p>`;
}

function abrirLeadDesdeCrm(e) {
  const b = e.target.closest("[data-lead]");
  if (!b) return;
  mostrarVista("conversaciones");
  abrirLead(b.dataset.lead);
}
$("#crm-tablero").addEventListener("click", abrirLeadDesdeCrm);

// ---------- Vista ampliada de una columna ----------
// Al pulsar el título de una columna (o «Ver los N en lista») se abre en grande, en forma de lista,
// con buscador, filtros rápidos y acciones para varios contactos a la vez.

const colVista = { etapa: null, filtro: "todos", limite: 50, sel: new Set() };
const FILTROS_COL = [
  ["todos", "Todos", () => true],
  ["esperando", "Esperando respuesta", (l) => esperaLarga(l)],
  ["ficha", "Ficha incompleta", (l) => l.crm.datos.tiene < l.crm.datos.total],
  ["sincomercial", "Sin comercial", (l) => !l.comercialId],
  ["antiguos", "Más de 7 días", (l) => Date.now() - Date.parse(l.crm.ultimaActividad) > 7 * 86400000],
];
const resumenBusca = (l) => Object.entries(l.cualificacion ?? {}).filter(([k, v]) => v && k !== "financiacion").map(([, v]) => v).slice(0, 3).join(" · ");

function contactosColumna() {
  const q = $("#col-buscar").value.trim().toLowerCase();
  const c = $("#col-comercial").value;
  return leadsVisibles().filter((l) => l.crm?.etapa === colVista.etapa).filter((l) => {
    if (c === "_sin" ? l.comercialId : c && l.comercialId !== c) return false;
    if (!q) return true;
    return [l.nombre, l.telefono, l.email, l.inmuebleRef, ...Object.values(l.cualificacion ?? {})].some((x) => String(x ?? "").toLowerCase().includes(q));
  }).sort((a, b) => (esperaLarga(b) - esperaLarga(a)) || b.crm.puntos - a.crm.puntos);
}

function abrirColumna(etapa) {
  const [, titulo, ayuda] = COLUMNAS.find(([e]) => e === etapa);
  Object.assign(colVista, { etapa, filtro: "todos", limite: 50, sel: new Set() });
  $("#dlg-columna").dataset.etapa = etapa;
  $("#col-titulo").textContent = titulo;
  $("#col-ayuda").textContent = `${ayuda} Ordenados por quién merece atención antes.`;
  $("#col-buscar").value = $("#crm-buscar").value;
  const opciones = `<option value="">Todos los comerciales</option>${estado.comerciales.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("")}<option value="_sin">Sin comercial</option>`;
  $("#col-comercial").innerHTML = opciones;
  $("#col-comercial").value = $("#crm-comercial").value;
  $("#col-asignar").innerHTML = `<option value="">Asignar comercial…</option>${estado.comerciales.filter((c) => c.activo).map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("")}<option value="_quitar">Quitar comercial</option>`;
  $("#col-mover").innerHTML = `<option value="">Mover a…</option>` + [["nuevo", "Nuevos"], ["conversando", "Conversando"], ["cualificado", "Cualificados"], ["persona", "Te necesitan"], ["descartado", "Dar de baja"]]
    .filter(([e]) => e !== etapa).map(([e, t]) => `<option value="${e}">${t}</option>`).join("");
  $("#col-lista").scrollTop = 0;
  pintarColumna();
  $("#dlg-columna").showModal();
}

function pintarColumna() {
  if (!estado || !colVista.etapa) return;
  const base = contactosColumna();
  const total = leadsVisibles().filter((l) => l.crm?.etapa === colVista.etapa).length;
  $("#col-cuenta").textContent = total;
  $("#col-chips").innerHTML = FILTROS_COL.map(([id, t, f]) => {
    const n = base.filter(f).length;
    return id !== "todos" && !n ? "" : `<button type="button" class="chipf ${colVista.filtro === id ? "activo" : ""}" data-filtro="${id}" aria-pressed="${colVista.filtro === id}">${t} <small>${n}</small></button>`;
  }).join("");
  const lista = base.filter(FILTROS_COL.find(([id]) => id === colVista.filtro)?.[2] ?? (() => true));
  // Fuera de la selección quien ya no está en la columna (se movió o lo filtró el buscador)
  const ids = new Set(lista.map((l) => l.id));
  for (const id of colVista.sel) if (!ids.has(id)) colVista.sel.delete(id);
  const visibles = lista.slice(0, colVista.limite);
  $("#col-filas").innerHTML = visibles.map((l) => {
    const i = estado.inmuebles.find((x) => x.ref === l.inmuebleRef);
    const com = nombreComercial(l.comercialId);
    const d = l.crm.datos;
    const marcado = colVista.sel.has(l.id);
    return `<tr class="${marcado ? "sel" : ""}" data-fila="${l.id}">
      <td class="dc-check"><input type="checkbox" data-sel="${l.id}" ${marcado ? "checked" : ""} aria-label="Seleccionar ${esc(nombreLead(l))}" /></td>
      <td><button type="button" class="enlace dc-nombre" data-lead="${l.id}"><b>${esc(nombreLead(l))}</b></button>${esperaLarga(l) ? `<small class="ct-espera">Esperando ${haceCuanto(l.crm.esperandoDesde).replace("hace ", "")}</small>` : ""}</td>
      <td><div class="ct-nota dc-nota">${barra(l)}<em>${l.crm.puntos} %</em></div></td>
      <td>${i ? `${esc(i.ref)} · ${esc(i.titulo)}` : `<span class="ayuda">—</span>`}</td>
      <td class="dc-busca">${esc(resumenBusca(l)) || `<span class="ayuda">—</span>`}</td>
      <td><span title="${d.faltan.length ? "Falta: " + esc(d.faltan.join(", ")) : "Ficha completa"}" class="ct-datos ${d.tiene === d.total ? "ok" : ""}">Ficha ${d.tiene}/${d.total}</span></td>
      <td class="ayuda dc-cuando">${haceCuanto(l.crm.ultimaActividad)}</td>
      <td>${com ? `<span class="avatar mini" title="${esc(com)}">${esc(iniciales(com))}</span>` : `<span class="ayuda">—</span>`}</td>
    </tr>`;
  }).join("") || `<tr><td colspan="8" class="vacio">Nadie con estos filtros.</td></tr>`;
  $("#col-mas").hidden = lista.length <= colVista.limite;
  $("#col-mas").textContent = `Mostrando ${visibles.length} de ${lista.length}. Baja para ver más.`;
  $("#col-todos").checked = visibles.length > 0 && visibles.every((l) => colVista.sel.has(l.id));
  $("#col-todos").indeterminate = !$("#col-todos").checked && visibles.some((l) => colVista.sel.has(l.id));
  pintarSeleccionColumna();
}

function pintarSeleccionColumna() {
  const n = colVista.sel.size;
  $("#col-acciones").hidden = !n;
  $("#col-seleccion").textContent = `${n} ${n === 1 ? "seleccionado" : "seleccionados"}`;
  $("#col-acciones [data-accion=visita]").hidden = colVista.etapa === "visita";
  $$("#col-filas tr[data-fila]").forEach((tr) => tr.classList.toggle("sel", colVista.sel.has(tr.dataset.fila)));
}

$("#crm-tablero").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ampliar]");
  if (b) abrirColumna(b.dataset.ampliar);
});
$("#dlg-columna").addEventListener("close", () => { colVista.etapa = null; colVista.sel.clear(); });
$("#col-buscar").addEventListener("input", () => { colVista.limite = 50; pintarColumna(); });
$("#col-comercial").addEventListener("change", () => { colVista.limite = 50; pintarColumna(); });
$("#col-chips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-filtro]");
  if (!b) return;
  colVista.filtro = b.dataset.filtro;
  colVista.limite = 50;
  $("#col-lista").scrollTop = 0;
  pintarColumna();
});
$("#col-lista").addEventListener("scroll", (e) => {
  const l = e.currentTarget;
  if ($("#col-mas").hidden || l.scrollTop + l.clientHeight < l.scrollHeight - 200) return;
  colVista.limite += 50;
  pintarColumna();
});
$("#col-filas").addEventListener("click", (e) => {
  const caja = e.target.closest("[data-sel]");
  if (caja) {
    if (caja.checked) colVista.sel.add(caja.dataset.sel); else colVista.sel.delete(caja.dataset.sel);
    return pintarColumna();
  }
  const nombre = e.target.closest("[data-lead]");
  if (nombre) {
    $("#dlg-columna").close();
    return abrirLeadDesdeCrm(e);
  }
  // Pulsar en cualquier otro sitio de la fila la marca o desmarca
  const tr = e.target.closest("tr[data-fila]");
  if (!tr) return;
  const id = tr.dataset.fila;
  if (colVista.sel.has(id)) colVista.sel.delete(id); else colVista.sel.add(id);
  pintarColumna();
});
$("#col-todos").addEventListener("change", (e) => {
  for (const c of $$("#col-filas [data-sel]")) if (e.target.checked) colVista.sel.add(c.dataset.sel); else colVista.sel.delete(c.dataset.sel);
  pintarColumna();
});

const seleccionados = () => [...colVista.sel].map((id) => estado.leads.find((l) => l.id === id)).filter(Boolean);
// Aplica una acción a cada contacto seleccionado, de uno en uno, y cuenta cuántos salen bien
async function enBloque(fn) {
  let bien = 0;
  const fallos = [];
  for (const l of seleccionados()) {
    try { await fn(l); bien++; } catch (err) { fallos.push(`${nombreLead(l)}: ${err.message}`); }
  }
  return { bien, fallos };
}
function avisoBloque(hecho, { bien, fallos }) {
  if (!fallos.length) return aviso(`${hecho}: ${bien} ${bien === 1 ? "contacto" : "contactos"}`);
  aviso(`${hecho}: ${bien}. No se pudo con ${fallos.length}: ${fallos.slice(0, 3).join(" · ")}${fallos.length > 3 ? "…" : ""}`, true);
}

$("#col-asignar").addEventListener("change", seguro(async (e) => {
  const valor = e.target.value;
  if (!valor) return;
  e.target.disabled = true;
  try {
    const comercialId = valor === "_quitar" ? null : valor;
    const r = await enBloque((l) => A(`/leads/${l.id}`, "PATCH", { comercialId }));
    avisoBloque(comercialId ? `Asignados a ${nombreComercial(comercialId)}` : "Sin comercial", r);
  } finally {
    e.target.value = "";
    e.target.disabled = false;
  }
}));
$("#col-mover").addEventListener("change", seguro(async (e) => {
  const destino = e.target.value;
  if (!destino) return;
  e.target.disabled = true;
  try {
    const r = await enBloque((l) => destino === "persona" ? A(`/leads/${l.id}/pasar-a-persona`, "POST") : A(`/leads/${l.id}`, "PATCH", { estado: destino }));
    avisoBloque(destino === "descartado" ? "Dados de baja" : "Movidos", r);
    colVista.sel.clear();
  } finally {
    e.target.value = "";
    e.target.disabled = false;
  }
}));
$("#col-acciones").addEventListener("click", (e) => {
  const accion = e.target.closest("[data-accion]")?.dataset.accion;
  if (accion === "ninguno") { colVista.sel.clear(); pintarColumna(); }
  if (accion === "csv") exportarSeleccionCsv();
  if (accion === "visita") abrirProponerVisita();
});

function exportarSeleccionCsv() {
  // Sin fórmulas: un nombre como =HYPERLINK(…) escrito por un desconocido no se ejecuta en Excel
  const sinFormula = (s) => (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s.,]+$/.test(s) ? "'" + s : s);
  const celda = (v) => `"${sinFormula(String(v ?? "")).replace(/"/g, '""')}"`;
  const cab = ["Nombre", "Teléfono", "Email", "Canal", "Intención %", "Piso", "Busca", "Ficha", "Última actividad", "Comercial"];
  const filas = seleccionados().map((l) => [nombreLead(l), l.telefono, l.email, l.canal, l.crm.puntos, l.inmuebleRef, resumenBusca(l),
    `${l.crm.datos.tiene}/${l.crm.datos.total}`, new Date(l.crm.ultimaActividad).toLocaleString("es-ES"), nombreComercial(l.comercialId)]);
  const csv = "﻿" + [cab, ...filas].map((f) => f.map(celda).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `${colVista.etapa}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function abrirProponerVisita() {
  const n = colVista.sel.size;
  $("#proponer-quien").textContent = `Se enviará a ${n} ${n === 1 ? "contacto" : "contactos"}.`;
  $("#proponer-texto").value ||= "Hola {nombre}, ¿te vendría bien venir a ver el piso esta semana? Dime qué día y a qué hora te viene mejor y te lo reservo.";
  $("#error-proponer").textContent = "";
  $("#proponer-enviar").disabled = false;
  $("#dlg-proponer").showModal();
}
$("#form-proponer").addEventListener("submit", seguro(async (e) => {
  if (e.submitter?.value !== "ok") return;
  e.preventDefault();
  const plantilla = $("#proponer-texto").value.trim();
  if (!plantilla) return;
  $("#proponer-enviar").disabled = true;
  try {
    const nombrePila = (l) => (l.nombre ?? "").trim().split(/\s+/)[0] ?? "";
    const r = await enBloque((l) => A(`/leads/${l.id}/responder`, "POST", { texto: plantilla.replace(/\{nombre\}/g, nombrePila(l)).replace(/\s+,/g, ",") }));
    $("#dlg-proponer").close();
    avisoBloque("Propuesta de visita enviada", r);
    colVista.sel.clear();
    pintarColumna();
  } finally {
    $("#proponer-enviar").disabled = false;
  }
}));

// Sombra arriba/abajo en las columnas largas para que se note que hay más tarjetas
function marcarDesborde(lista) {
  lista.classList.toggle("hay-arriba", lista.scrollTop > 2);
  lista.classList.toggle("hay-abajo", lista.scrollTop + lista.clientHeight < lista.scrollHeight - 2);
}
$("#crm-tablero").addEventListener("scroll", (e) => {
  if (e.target.classList?.contains("col-lista")) marcarDesborde(e.target);
}, true);

// Arrastrar tarjetas entre columnas para cambiar la etapa a mano
let arrastrando = null;
$("#crm-tablero").addEventListener("dragstart", (e) => {
  const t = e.target.closest(".ctarjeta");
  if (!t) return;
  arrastrando = t.dataset.lead;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", arrastrando);
  t.classList.add("arrastrada");
  $("#crm-tablero").classList.add("arrastrando");
});
$("#crm-tablero").addEventListener("dragend", (e) => {
  e.target.closest(".ctarjeta")?.classList.remove("arrastrada");
  $("#crm-tablero").classList.remove("arrastrando");
  $$(".col.destino").forEach((c) => c.classList.remove("destino"));
  arrastrando = null;
});
$("#crm-tablero").addEventListener("dragover", (e) => {
  const col = e.target.closest(".col");
  if (!col || !arrastrando) return;
  e.preventDefault();
  $$(".col.destino").forEach((c) => c !== col && c.classList.remove("destino"));
  col.classList.add("destino");
});
$("#crm-tablero").addEventListener("drop", seguro(async (e) => {
  const col = e.target.closest(".col");
  const id = e.dataTransfer.getData("text/plain") || arrastrando;
  if (!col || !id) return;
  e.preventDefault();
  col.classList.remove("destino");
  const lead = estado.leads.find((l) => l.id === id);
  const destino = col.dataset.etapa;
  if (!lead || lead.crm?.etapa === destino) return;
  if (destino === "visita") return aviso("Para agendar una visita, ábrele y pídeselo al asistente o díselo tú al cliente.", true);
  if (destino === "persona") {
    await A(`/leads/${id}/pasar-a-persona`, "POST");
    return aviso(`${nombreLead(lead)}: ahora lo llevas tú. El asistente deja de contestarle.`);
  }
  await A(`/leads/${id}`, "PATCH", { estado: destino });
  aviso(lead.estado === "humano" ? `${nombreLead(lead)} vuelve al asistente` : `${nombreLead(lead)} movido`);
}));
$("#crm-prioridad").addEventListener("click", abrirLeadDesdeCrm);
$("#crm-buscar").addEventListener("input", pintarCrm);
$("#crm-comercial").addEventListener("change", pintarCrm);
$("#crm-guia-ok").addEventListener("click", () => $("#crm-guia-btn").click());
$("#crm-guia-btn").addEventListener("click", () => {
  const g = $("#crm-guia");
  g.hidden = !g.hidden;
  $("#crm-guia-btn").setAttribute("aria-expanded", String(!g.hidden));
  localStorage.setItem("crm-guia-vista", "1");
});
// La primera vez que alguien entra, la guía se enseña abierta.
if (!localStorage.getItem("crm-guia-vista")) { $("#crm-guia").hidden = false; $("#crm-guia-btn").setAttribute("aria-expanded", "true"); }

// ---------- Avisos en este dispositivo: notificación, sonido y número en el título ----------
// Se avisa de lo que pide a una persona: alguien quiere hablar con el equipo, un cliente
// escribe en una conversación que lleva una persona, una visita nueva o cambiada, un
// propietario que quiere vender y las quejas. Cada comercial, de lo suyo; la administración, de todo.

const PREF = {
  get notif() { return localStorage.getItem("avisos-notif") === "1"; },
  set notif(v) { localStorage.setItem("avisos-notif", v ? "1" : "0"); },
  get sonido() { return localStorage.getItem("avisos-sonido") !== "0"; },
  set sonido(v) { localStorage.setItem("avisos-sonido", v ? "1" : "0"); },
  get titulo() { return localStorage.getItem("avisos-titulo") !== "0"; },
  set titulo(v) { localStorage.setItem("avisos-titulo", v ? "1" : "0"); },
};
const puedeNotificar = "Notification" in window;
const tituloBase = () => (estado?.agencia?.nombre ? `${estado.agencia.nombre} · SuarEx` : "Asistente de leads");
let vistos = null; // { agencia, avisos: Set, mensajes: Set }
let sinLeer = 0;

function esMio(comercialId) {
  if (esAdmin()) return true;
  return !comercialId || comercialId === yo.usuario.comercialId;
}

function revisarNovedades() {
  const avisosIds = new Set(estado.avisos.map((a) => a.id));
  // Último mensaje del cliente en conversaciones que lleva una persona
  const esperando = estado.leads.filter((l) => l.estado === "humano" && l.mensajes.at(-1)?.de === "lead");
  const mensajesIds = new Set(esperando.map((l) => l.mensajes.at(-1).id));
  if (!vistos || vistos.agencia !== agenciaId) {
    vistos = { agencia: agenciaId, avisos: avisosIds, mensajes: mensajesIds };
    actualizarTitulo();
    return;
  }
  const nuevos = [];
  for (const a of estado.avisos) {
    if (vistos.avisos.has(a.id) || a.tipo === "resumen" || !esMio(a.comercialId)) continue;
    if ((a.tipo === "queja" || a.tipo === "privacidad") && !esAdmin()) continue;
    const l = estado.leads.find((x) => x.id === a.leadId);
    const titulo = { humano: "Te necesitan", visita: "Visita", captacion: "Propietario que quiere vender", queja: "Queja de un cliente", privacidad: "Petición de privacidad" }[a.tipo] ?? "Aviso";
    nuevos.push({ titulo: `${titulo}${l ? ": " + nombreLead(l) : ""}`, texto: a.texto, leadId: a.leadId, tag: `aviso-${a.id}` });
  }
  for (const l of esperando) {
    const m = l.mensajes.at(-1);
    if (vistos.mensajes.has(m.id) || !esMio(l.comercialId)) continue;
    nuevos.push({ titulo: `${nombreLead(l)} te ha escrito`, texto: m.texto.slice(0, 180), leadId: l.id, tag: `lead-${l.id}` });
  }
  vistos.avisos = new Set([...vistos.avisos, ...avisosIds]);
  vistos.mensajes = new Set([...vistos.mensajes, ...mensajesIds]);
  if (!nuevos.length) return;
  const mirando = !document.hidden && document.hasFocus();
  if (!mirando) {
    sinLeer += nuevos.length;
    actualizarTitulo();
  }
  if (PREF.sonido) sonar();
  if (!mirando && PREF.notif) for (const n of nuevos.slice(0, 3)) notificar(n);
  if (mirando) aviso(nuevos.length === 1 ? nuevos[0].titulo : `${nuevos.length} avisos nuevos`);
}

function actualizarTitulo() {
  document.title = (PREF.titulo && sinLeer ? `(${sinLeer}) ` : "") + tituloBase();
}
function alVolver() {
  if (document.hidden) return;
  sinLeer = 0;
  actualizarTitulo();
}
document.addEventListener("visibilitychange", alVolver);
window.addEventListener("focus", alVolver);

let audio = null;
function sonar() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === "suspended") audio.resume();
    const t = audio.currentTime;
    for (const [i, f] of [[0, 880], [1, 1320]]) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.14);
      g.gain.exponentialRampToValueAtTime(0.18, t + i * 0.14 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.14 + 0.32);
      o.connect(g).connect(audio.destination);
      o.start(t + i * 0.14);
      o.stop(t + i * 0.14 + 0.35);
    }
  } catch {}
}

const registroSw = "serviceWorker" in navigator ? navigator.serviceWorker.register("/sw.js").catch(() => null) : Promise.resolve(null);
async function notificar(n) {
  if (!puedeNotificar || Notification.permission !== "granted") return;
  const url = `/app?agencia=${agenciaId}&lead=${n.leadId}`;
  const opciones = { body: n.texto, tag: n.tag, icon: "/iconos/icono-192.png", badge: "/iconos/insignia.png", data: { url } };
  const reg = await registroSw;
  // En Android solo funcionan las notificaciones que lanza el service worker
  if (reg?.showNotification) return reg.showNotification(n.titulo, opciones).catch(() => {});
  const x = new Notification(n.titulo, opciones);
  x.onclick = () => { window.focus(); mostrarVista("conversaciones"); abrirLead(n.leadId); x.close(); };
}
// Al pulsar una notificación con el panel abierto, el service worker avisa para abrir el contacto
navigator.serviceWorker?.addEventListener("message", (e) => {
  if (e.data?.tipo !== "abrir") return;
  const lead = new URL(e.data.url, location.href).searchParams.get("lead");
  if (lead) { mostrarVista("conversaciones"); abrirLead(lead); }
});

const esIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
const instalada = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
function pintarPreferencias() {
  $("#pref-notif").checked = PREF.notif && puedeNotificar && Notification.permission === "granted";
  $("#pref-sonido").checked = PREF.sonido;
  $("#pref-titulo").checked = PREF.titulo;
  $("#pref-notif").disabled = !puedeNotificar || Notification.permission === "denied";
  $("#notif-estado").textContent = !puedeNotificar
    ? "Este navegador no permite notificaciones."
    : Notification.permission === "denied"
      ? "Las bloqueaste para esta web. Para activarlas, pulsa el candado junto a la dirección y permite las notificaciones."
      : Notification.permission === "granted" && PREF.notif ? "Activadas en este dispositivo." : "";
  $("#notif-ios").hidden = !(esIos && !instalada);
}
async function activarNotificaciones() {
  if (!puedeNotificar) return false;
  const permiso = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  PREF.notif = permiso === "granted";
  sonar(); // de paso desbloquea el sonido, que el navegador solo permite tras un clic
  return PREF.notif;
}
$("#mis-avisos").addEventListener("click", () => { pintarPreferencias(); $("#dlg-avisos").showModal(); });
$("#pref-notif").addEventListener("change", async (e) => {
  if (e.target.checked) await activarNotificaciones();
  else PREF.notif = false;
  pintarPreferencias();
});
$("#pref-sonido").addEventListener("change", (e) => { PREF.sonido = e.target.checked; if (e.target.checked) sonar(); });
$("#pref-titulo").addEventListener("change", (e) => { PREF.titulo = e.target.checked; actualizarTitulo(); });
$("#probar-aviso").addEventListener("click", () => {
  if (PREF.sonido) sonar();
  if (PREF.notif && puedeNotificar && Notification.permission === "granted") {
    registroSw.then((reg) => (reg?.showNotification ?? ((t, o) => new Notification(t, o))).call(reg, "Así te avisaremos", { body: "Cuando un cliente te necesite, verás esto aunque tengas el panel en segundo plano.", icon: "/iconos/icono-192.png", tag: "prueba" }));
  } else aviso("Así sonará cuando un cliente te necesite");
});

// Banda para ofrecer los avisos la primera vez (no se insiste si dice «Ahora no»)
function ofrecerAvisos() {
  const yaDecidido = localStorage.getItem("avisos-ofrecido") || !puedeNotificar || Notification.permission !== "default" || (esIos && !instalada);
  $("#banda-avisos").hidden = Boolean(yaDecidido);
}
$("#banda-si").addEventListener("click", async () => {
  localStorage.setItem("avisos-ofrecido", "1");
  $("#banda-avisos").hidden = true;
  aviso((await activarNotificaciones()) ? "Avisos activados en este dispositivo" : "Sin permiso del navegador: puedes activarlos luego en tu perfil", !PREF.notif);
});
$("#banda-no").addEventListener("click", () => {
  localStorage.setItem("avisos-ofrecido", "1");
  $("#banda-avisos").hidden = true;
});
setTimeout(ofrecerAvisos, 4000);

// ---------- Clientes ----------
// Todos los contactos de la agencia en una tabla (no solo los recientes del CRM), con buscador y
// filtros. Cada uno se abre en una ficha desglosada y se puede borrar, de uno en uno o varios a la vez.

let clientes = null;
const clVista = { limite: 100, sel: new Set() };
let pidiendoClientes = null;
let repetirClientes = false;
const fechaDia = (iso) => (iso ? new Date(iso).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" }) : "");

async function cargarClientes() {
  // Si llegan varios cambios seguidos, se pide una vez y, al acabar, otra más con lo último
  if (pidiendoClientes) { repetirClientes = true; return pidiendoClientes; }
  pidiendoClientes = (async () => {
    try {
      clientes = await A("/clientes");
      pintarClientes();
    } catch (err) {
      aviso(err.message, true);
    } finally {
      pidiendoClientes = null;
      if (repetirClientes) { repetirClientes = false; cargarClientes(); }
    }
  })();
  return pidiendoClientes;
}

function opcionesComercialClientes() {
  const sel = $("#cl-comercial");
  const antes = sel.value;
  sel.innerHTML = `<option value="">Todos los comerciales</option>${estado.comerciales.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("")}<option value="_sin">Sin comercial</option>`;
  sel.value = [...sel.options].some((o) => o.value === antes) ? antes : "";
}

function clientesFiltrados() {
  const q = $("#cl-buscar").value.trim().toLowerCase();
  const digitos = q.replace(/\D/g, "");
  const etapa = $("#cl-etapa").value;
  const com = $("#cl-comercial").value;
  const canal = $("#cl-canal").value;
  const lista = clientes.filter((c) => {
    if (etapa && c.estado !== etapa) return false;
    if (com === "_sin" ? c.comercialId : com && c.comercialId !== com) return false;
    if (canal && c.canal !== canal) return false;
    if (!q) return true;
    if (digitos.length >= 3 && String(c.telefono ?? "").replace(/\D/g, "").includes(digitos)) return true;
    return [c.nombre, c.email, c.inmuebleRef, c.origen, c.notas, ...Object.values(c.cualificacion ?? {}), ...(c.busquedas ?? []).flatMap((b) => [b.tipo, ...(b.zonas ?? [])])]
      .some((x) => String(x ?? "").toLowerCase().includes(q));
  });
  const orden = $("#cl-orden").value;
  const por = {
    actividad: (a, b) => b.ultimaActividad.localeCompare(a.ultimaActividad),
    alta: (a, b) => b.creadoEn.localeCompare(a.creadoEn),
    antiguos: (a, b) => a.creadoEn.localeCompare(b.creadoEn),
    nombre: (a, b) => nombreLead(a).localeCompare(nombreLead(b), "es", { sensitivity: "base" }),
  }[orden];
  return por ? lista.sort(por) : lista;
}

function historialCliente(c) {
  const n = c.cuenta;
  const partes = [
    `${n.mensajes} ${n.mensajes === 1 ? "mensaje" : "mensajes"}`,
    n.visitas ? `${n.visitas} ${n.visitas === 1 ? "visita" : "visitas"}` : "",
    n.notas ? `${n.notas} ${n.notas === 1 ? "nota" : "notas"}` : "",
    n.archivos ? `${n.archivos} ${n.archivos === 1 ? "documento" : "documentos"}` : "",
    n.operaciones ? `${n.operaciones} ${n.operaciones === 1 ? "operación" : "operaciones"}` : "",
  ];
  return partes.filter(Boolean).join(" · ");
}

function pintarClientes() {
  if (!clientes || !estado) return;
  opcionesComercialClientes();
  const lista = clientesFiltrados();
  // Fuera de la selección quien ya no existe o no sale con estos filtros
  const ids = new Set(lista.map((c) => c.id));
  for (const id of clVista.sel) if (!ids.has(id)) clVista.sel.delete(id);
  $("#cl-cuenta").textContent = lista.length === clientes.length ? clientes.length : `${lista.length} de ${clientes.length}`;
  const visibles = lista.slice(0, clVista.limite);
  $("#cl-filas").innerHTML = visibles.map((c) => {
    const i = estado.inmuebles.find((x) => x.ref === c.inmuebleRef);
    const com = nombreComercial(c.comercialId);
    const marcado = clVista.sel.has(c.id);
    const busca = [resumenBusca(c), c.busquedas?.length ? `${c.busquedas.length} ${c.busquedas.length === 1 ? "búsqueda guardada" : "búsquedas guardadas"}` : ""].filter(Boolean).join(" · ");
    return `<tr class="${marcado ? "sel" : ""}" data-cliente="${c.id}">
      <td class="dc-check"><input type="checkbox" data-sel="${c.id}" ${marcado ? "checked" : ""} aria-label="Seleccionar ${esc(nombreLead(c))}" /></td>
      <td><button type="button" class="enlace dc-nombre" data-abrir="${c.id}"><b>${esc(nombreLead(c))}</b></button>${c.temperatura ? ` <span class="chip ${c.temperatura}">${c.temperatura}</span>` : ""}<small class="cl-origen">${esc(CANAL[c.canal] ?? c.canal)} · ${esc(c.origen)}</small></td>
      <td class="cl-contacto">${c.telefono ? esc(c.telefono) : ""}${c.telefono && c.email ? "<br>" : ""}${c.email ? `<small>${esc(c.email)}</small>` : ""}${!c.telefono && !c.email ? `<span class="ayuda">${c.instagramId ? "Solo Instagram" : c.messengerId ? "Solo Messenger" : c.telegramChatId ? "Solo Telegram" : "—"}</span>` : ""}</td>
      <td><span class="chip ${c.estado}">${esc(nombreEstado[c.estado] ?? c.estado)}</span></td>
      <td>${i ? `${esc(i.ref)} · ${esc(i.titulo)}` : c.inmuebleRef ? esc(c.inmuebleRef) : `<span class="ayuda">—</span>`}</td>
      <td class="dc-busca">${esc(busca) || `<span class="ayuda">—</span>`}</td>
      <td>${com ? esc(com) : `<span class="ayuda">—</span>`}</td>
      <td class="cl-historial">${historialCliente(c)}</td>
      <td class="dc-cuando">${fechaDia(c.creadoEn)}</td>
      <td class="dc-cuando">${haceCuanto(c.ultimaActividad)}</td>
    </tr>`;
  }).join("") || `<tr><td colspan="10" class="vacio">${clientes.length ? "Nadie con estos filtros." : "Aún no hay clientes. Aparecen aquí en cuanto alguien escribe o lo apuntas a mano."}</td></tr>`;
  $("#cl-mas").hidden = lista.length <= clVista.limite;
  $("#cl-ver-mas").textContent = `Mostrando ${visibles.length} de ${lista.length}. Ver ${Math.min(100, lista.length - visibles.length)} más`;
  $("#cl-todos").checked = visibles.length > 0 && visibles.every((c) => clVista.sel.has(c.id));
  $("#cl-todos").indeterminate = !$("#cl-todos").checked && visibles.some((c) => clVista.sel.has(c.id));
  pintarSeleccionClientes();
}

function pintarSeleccionClientes() {
  const n = clVista.sel.size;
  $("#cl-acciones").hidden = !n;
  // Acciones en bloque y exportar: plan Agencia. Se ven, pero bloqueadas
  const puede = tieneF("acciones_bloque");
  for (const el of $$("#cl-acciones .cl-lote, #cl-acciones [data-accion=csv]")) el.disabled = !puede;
  // Borrar uno está en todos los planes; varios a la vez, no
  $("#cl-acciones [data-accion=borrar]").disabled = !puede && n > 1;
  $("#cl-lote-candado").hidden = puede;
  $("#cl-lote-candado").innerHTML = puede ? "" : candado("acciones_bloque");
  $("#cl-exportar").disabled = !puede;
  $("#cl-exportar").title = puede ? "" : `Disponible en ${enPlan("acciones_bloque")}`;
  const sel = $("#cl-lote-comercial");
  if (sel.options.length !== estado.comerciales.length + 1) sel.innerHTML = `<option value="">Asignar a…</option>` + estado.comerciales.filter((c) => c.activo).map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
  $("#cl-seleccion").textContent = `${n} ${n === 1 ? "seleccionado" : "seleccionados"}`;
  $$("#cl-filas tr[data-cliente]").forEach((tr) => tr.classList.toggle("sel", clVista.sel.has(tr.dataset.cliente)));
}

for (const id of ["#cl-etapa", "#cl-comercial", "#cl-canal", "#cl-orden"]) $(id).addEventListener("change", () => { clVista.limite = 100; pintarClientes(); });
$("#cl-buscar").addEventListener("input", () => { clVista.limite = 100; pintarClientes(); });
$("#cl-ver-mas").addEventListener("click", () => { clVista.limite += 100; pintarClientes(); });
$("#cl-nuevo").addEventListener("click", () => $("#btn-nuevo-lead").click());
$("#cl-todos").addEventListener("change", (e) => {
  for (const c of $$("#cl-filas [data-sel]")) if (e.target.checked) clVista.sel.add(c.dataset.sel); else clVista.sel.delete(c.dataset.sel);
  pintarClientes();
});
$("#cl-filas").addEventListener("click", (e) => {
  const caja = e.target.closest("[data-sel]");
  if (caja) {
    if (caja.checked) clVista.sel.add(caja.dataset.sel); else clVista.sel.delete(caja.dataset.sel);
    $("#cl-todos").checked = false;
    return pintarSeleccionClientes();
  }
  if (e.target.closest(".dc-check")) return;
  const tr = e.target.closest("tr[data-cliente]");
  if (tr) abrirCliente(tr.dataset.cliente);
});

function csvClientes(lista, nombre) {
  // Sin fórmulas: un nombre como =HYPERLINK(…) escrito por un desconocido no se ejecuta en Excel
  const sinFormula = (s) => (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s.,]+$/.test(s) ? "'" + s : s);
  const celda = (v) => `"${sinFormula(String(v ?? "")).replace(/"/g, '""')}"`;
  const cab = ["Nombre", "Teléfono", "Email", "Canal", "Origen", "Etapa", "Temperatura", "Piso", "Busca", "Búsquedas guardadas", "Comercial", "Mensajes", "Visitas", "Notas", "Alta", "Última actividad"];
  const filas = lista.map((c) => [c.nombre, c.telefono, c.email, CANAL[c.canal] ?? c.canal, c.origen, nombreEstado[c.estado] ?? c.estado, c.temperatura, c.inmuebleRef,
    Object.entries(c.cualificacion ?? {}).map(([k, v]) => `${etiquetaPregunta(k)}: ${v}`).join(" | "),
    (c.busquedas ?? []).map((b) => textoBusqueda(b).replace(/&[a-z#0-9]+;/g, " ")).join(" | "),
    nombreComercial(c.comercialId), c.cuenta.mensajes, c.cuenta.visitas, c.cuenta.notas,
    new Date(c.creadoEn).toLocaleString("es-ES"), new Date(c.ultimaActividad).toLocaleString("es-ES")]);
  const csv = "\ufeff" + [cab, ...filas].map((f) => f.map(celda).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `${nombre}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("#cl-exportar").addEventListener("click", () => clientes && csvClientes(clientesFiltrados(), "clientes"));

async function borrarClientes(ids) {
  const n = ids.length;
  const quien = n === 1 ? `a ${nombreLead(clientes?.find((c) => c.id === ids[0]) ?? clienteAbierto ?? {})}` : `a ${n} clientes`;
  if (!confirm(`Vas a borrar ${quien} con su conversación, visitas, notas y documentos. No se puede deshacer. ¿Seguir?`)) return false;
  const r = await A("/clientes/borrar", "POST", { ids });
  aviso(r.borrados === 1 ? "Cliente borrado" : `${r.borrados} clientes borrados`);
  for (const id of ids) clVista.sel.delete(id);
  if (ids.includes(actual)) { actual = null; detalle = null; }
  await cargar();
  if (vista === "clientes") await cargarClientes();
  return true;
}
// Cambia comercial, etapa o temperatura de todos los seleccionados
async function loteClientes(cambios, el) {
  const ids = [...clVista.sel];
  el.disabled = true;
  try {
    const r = await A("/clientes/lote", "POST", { ids, cambios });
    aviso(`${r.cambiados} ${r.cambiados === 1 ? "cliente actualizado" : "clientes actualizados"}${r.saltados ? `. ${r.saltados} con visita pendiente no se han movido de etapa` : ""}`);
    await cargar();
    await cargarClientes();
  } finally {
    el.value = "";
    el.disabled = false;
  }
}
$("#cl-lote-comercial").addEventListener("change", seguro((e) => e.target.value && loteClientes({ comercialId: e.target.value }, e.target)));
$("#cl-lote-etapa").addEventListener("change", seguro((e) => e.target.value && loteClientes({ estado: e.target.value }, e.target)));
$("#cl-lote-temperatura").addEventListener("change", seguro((e) => e.target.value && loteClientes({ temperatura: e.target.value }, e.target)));
$("#cl-acciones").addEventListener("click", seguro(async (e) => {
  const accion = e.target.closest("[data-accion]")?.dataset.accion;
  if (accion === "ninguno") { clVista.sel.clear(); pintarClientes(); }
  if (accion === "csv") csvClientes(clientes.filter((c) => clVista.sel.has(c.id)), "clientes-seleccion");
  if (accion === "borrar") {
    e.target.disabled = true;
    try { await borrarClientes([...clVista.sel]); } finally { e.target.disabled = false; }
  }
}));

// Ficha completa de un cliente
let clienteAbierto = null;
const RESULTADO_VISITA = { hecha: "Hecha", no_vino: "No vino" };
const fila = (t, v) => (v ? `<dt>${t}</dt><dd>${v}</dd>` : "");
const seccion = (titulo, cuerpo, clase = "") => `<div class="cli-seccion ${clase}"><h3>${titulo}</h3>${cuerpo}</div>`;

async function abrirCliente(id) {
  const c = await A(`/clientes/${id}`).catch((err) => { aviso(err.message, true); return null; });
  if (!c) return;
  clienteAbierto = c;
  const nombre = nombreLead(c);
  $("#cli-nombre").textContent = nombre;
  $("#cli-avatar").textContent = iniciales(c.nombre ?? nombre);
  $("#cli-sub").textContent = [`Cliente desde el ${fechaDia(c.creadoEn)}`, `entró por ${CANAL[c.canal] ?? c.canal} (${c.origen})`].join(", ");
  const i = estado.inmuebles.find((x) => x.ref === c.inmuebleRef);
  const tel = c.telefono ? `<a href="tel:${esc(c.telefono.replace(/[^\d+]/g, ""))}">${esc(c.telefono)}</a>` : "";
  const mail = c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : "";
  const conv = c.conversacion;
  const primeraResp = c.primeraRespuestaEn ? Math.max(0, Math.round((Date.parse(c.primeraRespuestaEn) - Date.parse(c.creadoEn)) / 1000)) : null;
  const cual = Object.entries(c.cualificacion ?? {}).filter(([, v]) => v);
  const ahora = Date.now();

  const contacto = `<dl class="ficha">
    ${fila("Nombre", esc(c.nombre ?? "—"))}
    ${fila("Teléfono", tel || `<span class="ayuda">—</span>`)}
    ${fila("Email", mail || `<span class="ayuda">—</span>`)}
    ${c.telegramChatId ? fila("Telegram", "Escribe por Telegram") : ""}
    ${c.messengerId ? fila("Messenger", "Escribe por la página de Facebook") : ""}
    ${c.instagramId ? fila("Instagram", "Escribe por mensaje directo de Instagram") : ""}
    ${fila("Canal", esc(CANAL[c.canal] ?? c.canal))}
    ${fila("Cómo llegó", esc(c.origen))}
    ${fila("Alta", fmtHora(c.creadoEn))}
  </dl>`;
  const situacion = `<dl class="ficha">
    ${fila("Etapa", `<span class="chip ${c.estado}">${esc(nombreEstado[c.estado] ?? c.estado)}</span>`)}
    ${fila("Intención", `<span class="nivel ${c.crm.nivel}">${NIVEL[c.crm.nivel]}</span><div class="ct-nota">${barra(c)}<em>${c.crm.puntos} %</em></div>`)}
    ${fila("Temperatura", c.temperatura ? `<span class="chip ${c.temperatura}">${c.temperatura}</span>` : `<span class="ayuda">sin valorar</span>`)}
    ${fila("Siguiente paso", esc(c.crm.siguientePaso))}
    ${fila("Comercial", esc(nombreComercial(c.comercialId)) || `<span class="ayuda">sin asignar</span>`)}
    ${fila("Piso de interés", i ? `${esc(i.ref)} · ${esc(i.titulo)}${i.precio ? ` · ${fmtEuros(i.precio)}` : ""}` : c.inmuebleRef ? esc(c.inmuebleRef) : `<span class="ayuda">ninguno</span>`)}
    ${c.seguimientosEnviados ? fila("Seguimientos", `El asistente le ha escrito ${c.seguimientosEnviados} ${c.seguimientosEnviados === 1 ? "vez" : "veces"} sin respuesta`) : ""}
    ${c.crm.datos.faltan.length ? fila("Le falta", esc(c.crm.datos.faltan.map(etiquetaPregunta).join(", "))) : fila("Ficha", "Completa")}
  </dl>`;
  const busca = (cual.length ? `<dl class="ficha">${cual.map(([k, v]) => fila(esc(etiquetaPregunta(k)), esc(v))).join("")}</dl>` : "")
    + ((c.busquedas ?? []).length ? `<ul class="cli-lista">${c.busquedas.map((b) => `<li><b>${textoBusqueda(b)}</b>${b.notas ? `<br><small class="modo">${esc(b.notas)}</small>` : ""}</li>`).join("")}</ul>` : "")
    + (c.notas ? `<p class="cli-asistente"><b>Notas del asistente:</b> ${esc(c.notas)}</p>` : "")
    || `<p class="ayuda">Todavía no sabemos qué busca.</p>`;
  const quien = { lead: nombre, agente: "Asistente", comercial: "Equipo" };
  const conversacion = conv.lead + conv.agente + conv.comercial
    ? `<dl class="ficha">
        ${fila("Mensajes", `${conv.lead} del cliente · ${conv.agente} del asistente · ${conv.comercial} del equipo`)}
        ${fila("Canales", esc(conv.canales.map((x) => CANAL[x] ?? x).join(", ")))}
        ${fila("Primer mensaje", conv.primero ? fmtHora(conv.primero) : "")}
        ${primeraResp !== null ? fila("Primera respuesta", primeraResp < 120 ? `en ${primeraResp} s` : `en ${Math.round(primeraResp / 60)} min`) : ""}
        ${conv.ultimo ? fila("Último", `<b>${esc(quien[conv.ultimo.de] ?? conv.ultimo.de)}</b>, ${haceCuanto(conv.ultimo.en)}: <span class="cli-cita">${esc(conv.ultimo.texto)}</span>`) : ""}
        ${conv.noEntregados ? fila("Sin entregar", `<span class="error">${conv.noEntregados} ${conv.noEntregados === 1 ? "mensaje" : "mensajes"}</span>`) : ""}
      </dl>`
    : `<p class="ayuda">Sin mensajes todavía.</p>`;
  const visitas = c.visitas.length
    ? `<ul class="cli-lista">${c.visitas.map((v) => {
        const pasada = Date.parse(v.fin) <= ahora;
        const est = v.estado === "cancelada" ? "Cancelada" : pasada ? (RESULTADO_VISITA[v.resultado] ?? "Pasada, sin marcar") : "Pendiente";
        return `<li class="${v.estado === "cancelada" ? "tachada" : ""}"><b>${fmtHora(v.inicio)}</b> · ${esc(refVisita(v.ref))} <span class="chip">${est}</span><br><small class="modo">con ${esc(nombreComercial(v.comercialId) || "—")}</small>${v.opinion ? `<br><small>Le pareció${v.interes ? ` (interés ${esc(v.interes)})` : ""}: ${esc(v.opinion)}</small>` : ""}</li>`;
      }).join("")}</ul>`
    : `<p class="ayuda">Sin visitas.</p>`;
  const operaciones = c.operaciones.length
    ? `<ul class="cli-lista">${c.operaciones.map((o) => `<li><b>${o.tipo === "venta" ? "Venta" : "Alquiler"}</b> · ${esc(o.ref)}${o.precio ? ` · ${fmtEuros(o.precio)}` : ""} <small class="modo">${fechaDia(o.fecha)}</small>${o.notas ? `<br><small>${esc(o.notas)}</small>` : ""}</li>`).join("")}</ul>`
    : "";
  const notas = c.notasEquipo.length
    ? `<ul class="cli-lista">${c.notasEquipo.map((n) => `<li><small class="modo">${esc(n.autor)} · ${fmtHora(n.en)}</small><br>${esc(n.texto)}</li>`).join("")}</ul>`
    : `<p class="ayuda">Sin notas del equipo.</p>`;
  const archivos = c.archivos.length
    ? `<ul class="cli-lista">${c.archivos.map((f) => `<li><a href="/api/agencias/${agenciaId}/archivos/${f.id}" target="_blank" rel="noopener">${/^image\//.test(f.tipo) ? "🖼" : "📄"} ${esc(f.nombre || (f.tipo === "application/pdf" ? "Documento PDF" : /^image\//.test(f.tipo) ? "Foto" : "Archivo"))}</a> <small class="modo">${fechaDia(f.en)}</small></li>`).join("")}</ul>`
    : "";

  $("#cli-cuerpo").innerHTML = [
    seccion("Datos de contacto", contacto),
    seccion("Situación", situacion),
    seccion("Lo que busca", busca),
    seccion("Conversación", conversacion),
    seccion(`Visitas <span class="cuenta">${c.visitas.length}</span>`, visitas),
    seccion(`Notas del equipo <span class="cuenta">${c.notasEquipo.length}</span>`, notas),
    operaciones ? seccion("Operaciones cerradas", operaciones) : "",
    archivos ? seccion(`Documentos que ha mandado <span class="cuenta">${c.archivos.length}</span>`, archivos) : "",
  ].join("");
  if (!$("#dlg-cliente").open) $("#dlg-cliente").showModal();
}

$("#cli-conversacion").addEventListener("click", () => {
  if (!clienteAbierto) return;
  $("#dlg-cliente").close();
  mostrarVista("conversaciones");
  abrirLead(clienteAbierto.id);
});
$("#cli-editar").addEventListener("click", () => clienteAbierto && abrirEditarLead(clienteAbierto));
$("#cli-borrar").addEventListener("click", seguro(async () => {
  if (!clienteAbierto) return;
  if (await borrarClientes([clienteAbierto.id])) $("#dlg-cliente").close();
}));
$("#dlg-cliente").addEventListener("close", () => { clienteAbierto = null; });
