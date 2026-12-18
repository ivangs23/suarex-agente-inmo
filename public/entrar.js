document.getElementById("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("error");
  err.textContent = "";
  const r = await fetch("/api/auth/entrar", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.fromEntries(new FormData(e.target))),
  });
  if (r.ok) return (location.href = "/app");
  const j = await r.json().catch(() => ({}));
  if (j.necesitaCodigo) {
    const campo = document.getElementById("campo-codigo");
    const yaVisible = !campo.hidden;
    campo.hidden = false;
    e.target.elements.codigo.required = true;
    e.target.elements.codigo.focus();
    if (!yaVisible) return;
  }
  err.textContent = j.error ?? "No se pudo entrar";
});
const entrar = document.getElementById("form");
const recuperar = document.getElementById("form-recuperar");
document.getElementById("olvide").addEventListener("click", () => {
  recuperar.elements.email.value = entrar.elements.email.value;
  entrar.hidden = true;
  recuperar.hidden = false;
  recuperar.elements.email.focus();
});
document.getElementById("volver").addEventListener("click", () => {
  recuperar.hidden = true;
  entrar.hidden = false;
});
recuperar.addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("error-recuperar");
  err.textContent = "";
  const email = recuperar.elements.email.value.trim();
  const r = await fetch("/api/auth/recuperar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
  if (!r.ok) return (err.textContent = (await r.json().catch(() => ({}))).error ?? "No se pudo enviar");
  document.getElementById("recuperar-texto").textContent = `Si ${email} tiene cuenta, en unos minutos te llega un email con el enlace (mira también en spam). Caduca en 1 hora.`;
  document.getElementById("recuperar-campo").hidden = true;
  document.getElementById("recuperar-boton").hidden = true;
});
