const $ = (s) => document.querySelector(s);
async function api(ruta, cuerpo) {
  const r = await fetch(ruta, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo ?? {}) });
  if (r.status === 401 || r.status === 404) return (location.href = "/entrar");
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? `Error ${r.status}`), { status: r.status });
  return j;
}
async function preparar() {
  try {
    const r = await api("/api/admin/dos-pasos/preparar");
    // El SVG lo genera el servidor (librería qrcode) con la URL otpauth: no lleva datos de terceros
    const doc = new DOMParser().parseFromString(r.qr, "image/svg+xml");
    const svg = doc.documentElement;
    svg.setAttribute("width", "220");
    svg.setAttribute("height", "220");
    $("#qr").replaceChildren(document.importNode(svg, true));
    $("#secreto").textContent = r.secreto;
  } catch (e) {
    if (e.status === 409) location.href = "/admin";
    else $("#error").textContent = e.message;
  }
}
$("#form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#error").textContent = "";
  const f = e.target.elements;
  try {
    const r = await api("/api/admin/dos-pasos/activar", { codigo: f.codigo.value, contrasena: f.contrasena.value });
    $("#form").hidden = true;
    $("#hecho").hidden = false;
    $("#codigos").textContent = r.codigosRecuperacion.join("\n");
  } catch (err) {
    $("#error").textContent = err.message;
  }
});
$("#seguir").addEventListener("click", () => (location.href = "/admin"));
$("#salir").addEventListener("click", async () => {
  await fetch("/api/auth/salir", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  location.href = "/entrar";
});
preparar();
