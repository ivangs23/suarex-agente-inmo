// El token va detrás de # para que no llegue a los registros del servidor ni a otras webs
const token = location.hash.slice(1);
const $ = (id) => document.getElementById(id);
const form = $("form");
async function post(ruta, cuerpo) {
  const r = await fetch(ruta, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(json.error ?? "No se pudo completar");
  return json;
}
(async () => {
  try {
    if (!token) throw new Error("Falta el enlace. Ábrelo desde el email que te hemos enviado.");
    const d = await post("/api/auth/enlace", { token });
    if (d.motivo === "invitacion") {
      const nombre = Object.assign(document.createElement("span"), { className: "serif", textContent: d.nombre.split(" ")[0] });
      $("titulo").replaceChildren("Hola, ", nombre);
    } else $("titulo").innerHTML = `Pon tu <span class="serif">contraseña nueva</span>`;
    $("para").textContent = d.motivo === "invitacion" ? `Elige la contraseña con la que entrarás como ${d.email}.` : `Para ${d.email}. Al guardarla se cierran tus sesiones abiertas en otros dispositivos.`;
    form.elements.email.value = d.email;
    $("campos").hidden = false;
    $("boton").hidden = false;
    form.elements.contrasena.focus();
  } catch (e) {
    $("para").textContent = "";
    $("error").textContent = e.message;
  }
})();
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = form.elements;
  $("error").textContent = "";
  if (f.contrasena.value !== f.repetida.value) return ($("error").textContent = "Las dos contraseñas no coinciden");
  $("boton").disabled = true;
  try {
    const r = await post("/api/auth/contrasena-nueva", { token, contrasena: f.contrasena.value });
    history.replaceState(null, "", "/contrasena");
    // Con verificación en dos pasos hay que entrar con la contraseña nueva y el código del móvil
    location.href = r.entrar ? "/entrar" : "/app";
  } catch (err) {
    $("error").textContent = err.message;
    $("boton").disabled = false;
  }
});
