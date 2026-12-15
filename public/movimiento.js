// Movimiento del panel: pantalla de entrada, indicador que se desliza en la barra
// lateral, entrada escalonada al cambiar de pestaña, contadores que suben y
// mensajes nuevos que aparecen. Solo observa el DOM que pinta app.js: no cambia
// ningún dato ni ningún comportamiento.

const quieto = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ---------- Pantalla de entrada ----------
const splash = $("#splash");
if (splash) {
  const visto = sessionStorage.getItem("splash-visto");
  sessionStorage.setItem("splash-visto", "1");
  if (visto) splash.classList.add("rapido");
  const inicio = performance.now();
  const minimo = quieto ? 0 : visto ? 0 : 900;
  let hecho = false;
  const revelar = () => {
    if (hecho) return;
    hecho = true;
    const espera = Math.max(0, minimo - (performance.now() - inicio));
    setTimeout(() => {
      splash.classList.add("revelar");
      document.body.classList.add("listo");
      entrar($$(".vista").find((v) => !v.hidden));
      setTimeout(() => splash.remove(), 1100);
    }, espera);
  };
  // Se abre cuando llegan los primeros datos (las métricas), o a los 3 s pase lo que pase.
  const metricas = $("#metricas");
  if (metricas) new MutationObserver((_, o) => { o.disconnect(); revelar(); }).observe(metricas, { childList: true });
  setTimeout(revelar, 3000);
  if (quieto) splash.remove();
}

// ---------- Entrada escalonada de una vista ----------
function entrar(vista) {
  if (!vista || quieto) return;
  const piezas = vista.classList.contains("conversaciones")
    ? $$(":scope > section", vista)
    : $$(".contenedor > *", vista).filter((e) => !e.hidden);
  piezas.forEach((p, i) => { p.classList.add("anima"); p.style.setProperty("--i", Math.min(i, 8)); });
  vista.classList.remove("entrando");
  void vista.offsetWidth;
  vista.classList.add("entrando");
  clearTimeout(vista._t);
  vista._t = setTimeout(() => {
    vista.classList.remove("entrando");
    piezas.forEach((p) => p.classList.remove("anima"));
  }, 1400);
}
new MutationObserver((cambios) => {
  for (const c of cambios) {
    const v = c.target;
    if (v.classList.contains("vista") && !v.hidden && c.oldValue !== null && document.body.classList.contains("listo")) entrar(v);
  }
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });

// ---------- Indicador de la barra lateral ----------
const nav = $("#pestanas");
if (nav) {
  const ind = document.createElement("span");
  ind.className = "indicador";
  ind.setAttribute("aria-hidden", "true");
  nav.prepend(ind);
  const colocar = (animar = true) => {
    const b = $("button.activa", nav);
    if (!b || b.hidden || getComputedStyle(ind).display === "none") { ind.style.opacity = 0; return; }
    if (!animar) ind.style.transition = "none";
    ind.style.opacity = 1;
    ind.style.transform = `translateY(${b.offsetTop}px)`;
    ind.style.height = `${b.offsetHeight}px`;
    if (!animar) { void ind.offsetWidth; ind.style.transition = ""; }
  };
  new MutationObserver(() => colocar()).observe(nav, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  addEventListener("resize", () => colocar(false));
  document.fonts?.ready.then(() => colocar(false));
  colocar(false);
}

// ---------- Contadores de las métricas ----------
const previos = new Map();
const facil = (t) => 1 - Math.pow(2, -10 * t);
function contar(el, desde, hasta, sufijo) {
  if (quieto || desde === hasta) { el.textContent = `${hasta}${sufijo}`; return; }
  const t0 = performance.now(), dur = 1100;
  const paso = (ahora) => {
    const t = Math.min(1, (ahora - t0) / dur);
    el.textContent = `${Math.round(desde + (hasta - desde) * facil(t))}${sufijo}`;
    if (t < 1 && el.isConnected) requestAnimationFrame(paso);
  };
  el.textContent = `${desde}${sufijo}`;
  requestAnimationFrame(paso);
}
const cajaMetricas = $("#metricas");
if (cajaMetricas) new MutationObserver(() => {
  for (const m of $$(".metrica", cajaMetricas)) {
    const b = $("b", m), etiqueta = $("span", m)?.textContent ?? "";
    const r = /^(\d+)(.*)$/.exec(b.textContent.trim());
    if (!r) { previos.delete(etiqueta); continue; }
    const valor = Number(r[1]);
    const antes = previos.get(etiqueta);
    previos.set(etiqueta, valor);
    if (antes === undefined) contar(b, 0, valor, r[2]);
    else if (antes !== valor) { contar(b, antes, valor, r[2]); m.classList.add("cambia"); setTimeout(() => m.classList.remove("cambia"), 900); }
  }
}).observe(cajaMetricas, { childList: true });

// ---------- Contactos nuevos en la lista ----------
const listaLeads = $("#leads");
if (listaLeads) {
  let conocidos = null;
  new MutationObserver(() => {
    const items = $$(".lead[data-id]", listaLeads);
    const ids = new Set(items.map((e) => e.dataset.id));
    if (conocidos === null) {
      // Primera vez: entran todos en cascada.
      if (!quieto) items.slice(0, 14).forEach((e, i) => { e.classList.add("nuevo"); e.style.setProperty("--i", i); });
    } else if (!quieto) {
      let i = 0;
      for (const e of items) if (!conocidos.has(e.dataset.id)) { e.classList.add("nuevo"); e.style.setProperty("--i", i++); }
    }
    conocidos = ids;
  }).observe(listaLeads, { childList: true });
}

// ---------- Mensajes nuevos en el chat ----------
const mensajes = $("#mensajes");
if (mensajes) {
  let clave = null, cuantos = 0;
  new MutationObserver(() => {
    const msgs = $$(".msg", mensajes);
    const nueva = $("#chat-nombre")?.textContent ?? "";
    if (!quieto) {
      if (nueva !== clave) msgs.slice(-8).forEach((m, i) => { m.classList.add("nuevo"); m.style.setProperty("--i", i); });
      else msgs.slice(cuantos).forEach((m, i) => { m.classList.add("nuevo"); m.style.setProperty("--i", i); });
    }
    clave = nueva;
    cuantos = msgs.length;
  }).observe(mensajes, { childList: true });
}
