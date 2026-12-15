// Perfil del usuario: bloque abajo en la barra lateral, menú y ventana «Mi perfil»
// con foto, nombre, cargo y teléfono. Contraseña, Telegram, Ayuda y Salir siguen
// siendo los botones de siempre (los maneja app.js), ahora dentro del menú.

const $ = (s) => document.querySelector(s);
const ROL = { superadmin: "SuarEx", admin: "Administrador", comercial: "Comercial" };
let yo = null;
let agencia = "";

async function api(ruta, metodo = "GET", cuerpo) {
  const r = await fetch(ruta, {
    method: metodo,
    headers: metodo === "GET" ? undefined : { "Content-Type": "application/json" },
    body: metodo === "GET" ? undefined : JSON.stringify(cuerpo ?? {}),
  });
  const json = await r.json().catch(() => null);
  if (!r.ok) throw new Error(json?.error ?? `Error ${r.status}`);
  return json;
}

const iniciales = (nombre) =>
  (nombre ?? "?").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join("") || "?";

// Color estable por persona para el avatar sin foto
function tono(texto) {
  let h = 0;
  for (const c of texto ?? "") h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function pintarAvatar(el) {
  el.replaceChildren();
  el.style.removeProperty("--tono");
  if (yo.fotoVersion) {
    const img = new Image();
    img.alt = "";
    img.decoding = "async";
    img.src = `/api/yo/foto?v=${yo.fotoVersion}`;
    el.append(img);
    el.classList.add("con-foto");
  } else {
    el.textContent = iniciales(yo.nombre);
    el.style.setProperty("--tono", tono(yo.email));
    el.classList.remove("con-foto");
  }
}

function pintar() {
  for (const id of ["#perfil-avatar", "#perfil-avatar-menu", "#perfil-avatar-grande"]) pintarAvatar($(id));
  const nombreCorto = yo.nombre.trim().split(/\s+/)[0];
  $("#perfil-nombre").textContent = nombreCorto;
  $("#perfil-menu-nombre").textContent = yo.nombre;
  $("#perfil-menu-rol").textContent = [yo.cargo || ROL[yo.rol], agencia].filter(Boolean).join(" · ");
  $("#perfil-btn").title = `${yo.nombre} · ${ROL[yo.rol]}`;
  $("#perfil-titulo").textContent = yo.nombre;
  $("#perfil-sub").textContent = [ROL[yo.rol], agencia].filter(Boolean).join(" · ");
  $("#perfil-quitar-foto").hidden = !yo.fotoVersion;
  $("#perfil-tg").textContent = yo.telegramVinculado ? "Vinculado: te llegan los avisos al móvil." : "Sin vincular.";
  $("#perfil-abrir-tg").hidden = !yo.agenciaId;
  $("#perfil-tg").parentElement.parentElement.hidden = !yo.agenciaId;
}

async function cargar() {
  const r = await api("/api/yo");
  yo = r.usuario;
  const guardada = localStorage.getItem("agencia");
  agencia = (r.agencias.find((a) => a.id === (yo.agenciaId ?? guardada)) ?? (yo.agenciaId ? r.agencias[0] : null))?.nombre ?? "";
  pintar();
}

// ---------- Menú ----------
const boton = $("#perfil-btn");
const menu = $("#perfil-menu");
function abrirMenu(abrir) {
  menu.hidden = !abrir;
  boton.setAttribute("aria-expanded", String(abrir));
  if (abrir) menu.querySelector("[role=menuitem]:not([hidden])")?.focus({ preventScroll: true });
}
boton.addEventListener("click", (e) => {
  e.stopPropagation();
  abrirMenu(menu.hidden);
});
document.addEventListener("click", (e) => {
  if (!menu.hidden && !menu.contains(e.target)) abrirMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !menu.hidden) {
    abrirMenu(false);
    boton.focus();
  }
});
// Al elegir algo del menú, se cierra
menu.addEventListener("click", (e) => {
  if (e.target.closest("[role=menuitem]")) abrirMenu(false);
});

$("#menu-contrasena").addEventListener("click", () => $("#quien").click());

// ---------- Ventana «Mi perfil» ----------
const dlg = $("#dlg-perfil");
const form = $("#form-perfil");
function abrirPerfil() {
  const f = form.elements;
  f.nombre.value = yo.nombre;
  f.cargo.value = yo.cargo ?? "";
  f.telefono.value = yo.telefono ?? "";
  f.email.value = yo.email;
  $("#error-perfil").textContent = "";
  pintar();
  dlg.showModal();
}
$("#abrir-perfil").addEventListener("click", abrirPerfil);
$("#perfil-abrir-contrasena").addEventListener("click", () => {
  dlg.close();
  $("#quien").click();
});
$("#perfil-abrir-tg").addEventListener("click", () => {
  dlg.close();
  $("#mi-telegram").click();
});
// Al cerrar Telegram puede haber cambiado si está vinculado
$("#dlg-telegram")?.addEventListener("close", () => cargar().catch(() => {}));

form.addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "ok") return;
  e.preventDefault();
  const f = form.elements;
  try {
    yo = await api("/api/yo", "PATCH", { nombre: f.nombre.value, cargo: f.cargo.value, telefono: f.telefono.value });
    pintar();
    dlg.close();
    aviso("Perfil guardado");
  } catch (err) {
    $("#error-perfil").textContent = err.message;
  }
});

// Foto: se recorta al centro y se reduce a 320×320 en el navegador antes de subirla
async function prepararFoto(archivo) {
  if (!/^image\/(jpeg|png|webp)$/.test(archivo.type)) throw new Error("Elige una foto JPG, PNG o WebP");
  if (archivo.size > 15 * 1024 * 1024) throw new Error("La foto pesa demasiado (máximo 15 MB)");
  const bmp = await createImageBitmap(archivo);
  const lado = Math.min(bmp.width, bmp.height);
  const c = document.createElement("canvas");
  c.width = c.height = 320;
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, (bmp.width - lado) / 2, (bmp.height - lado) / 2, lado, lado, 0, 0, 320, 320);
  bmp.close?.();
  return c.toDataURL("image/jpeg", 0.86);
}
$("#perfil-archivo").addEventListener("change", async (e) => {
  const archivo = e.target.files?.[0];
  e.target.value = "";
  if (!archivo) return;
  $("#error-perfil").textContent = "";
  const grande = $("#perfil-avatar-grande");
  grande.classList.add("cargando");
  try {
    yo = await api("/api/yo/foto", "PUT", { foto: await prepararFoto(archivo) });
    pintar();
  } catch (err) {
    $("#error-perfil").textContent = err.message;
  } finally {
    grande.classList.remove("cargando");
  }
});
$("#perfil-quitar-foto").addEventListener("click", async () => {
  try {
    yo = await api("/api/yo/foto", "DELETE", {});
    pintar();
  } catch (err) {
    $("#error-perfil").textContent = err.message;
  }
});

function aviso(texto) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = texto;
  document.body.append(t);
  setTimeout(() => t.remove(), 3000);
}

// Cambiar de agencia (superadmin) cambia el nombre que se enseña
$("#agencia")?.addEventListener("change", () => setTimeout(() => cargar().catch(() => {}), 50));

cargar().catch(() => {});
