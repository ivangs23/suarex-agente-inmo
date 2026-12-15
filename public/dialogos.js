// Ventanas (diálogos) del panel:
// - Todas llevan una X arriba a la derecha para cerrarlas (cierra como «Cancelar»).
// - Los formularios largos, en ordenador, se ven anchos y en columnas en vez de en una
//   tira muy alta. En el móvil siguen en una sola columna.
// No cambia nombres ni ids de los campos: app.js los sigue leyendo igual.

const CAMPOS = "input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea";

for (const dlg of document.querySelectorAll("dialog")) {
  if (!dlg.querySelector(":scope > .cerrar-x")) {
    const x = document.createElement("button");
    x.type = "button";
    x.className = "cerrar-x";
    x.setAttribute("aria-label", "Cerrar");
    x.title = "Cerrar";
    x.addEventListener("click", () => dlg.close("cancel"));
    dlg.prepend(x);
  }

  const form = dlg.querySelector(":scope > form");
  if (!form) continue;

  // Junta cada etiqueta suelta con su campo, para poder ponerlos en columnas
  let pares = 0;
  for (const label of [...form.querySelectorAll(":scope > label")]) {
    const campo = label.nextElementSibling;
    if (label.querySelector("input") || !campo?.matches(CAMPOS)) continue;
    const par = document.createElement("div");
    par.className = "par" + (campo.matches("textarea") ? " entero" : "");
    label.before(par);
    par.append(label, campo);
    pares++;
  }
  if (pares >= 6) {
    dlg.classList.add("ancho");
    if (pares >= 12) dlg.classList.add("muy-ancho");
  }
}
