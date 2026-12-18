import test from "node:test";
import assert from "node:assert/strict";
import { montar, CLAVE } from "./montaje.js";
import { codigoTotp, pasoDe, verificarTotp, base32 } from "../src/dosPasos.js";
import { sinFormula } from "../src/csv.js";
import { esIpInterna, comprobarHostPublico } from "../src/redSegura.js";

const json = { "Content-Type": "application/json" };

test("seguridad: /admin no existe para quien no es superadmin con dos pasos", async (t0) => {
  const t = await montar(t0);
  const ver = async (ruta: string, cookie?: string) => fetch(t.base + ruta, { headers: cookie ? { Cookie: cookie } : {}, redirect: "manual" });

  // Sin sesión, con sesión de administrador de agencia y por el nombre del archivo: 404 sin pistas
  for (const ruta of ["/admin", "/admin.html", "/admin/panel.js"]) {
    const r = await ver(ruta);
    assert.equal(r.status, 404, ruta);
    assert.doesNotMatch(await r.text(), /Agencias|SuarEx|incidencias/i, `${ruta} no enseña nada del panel`);
  }
  const cookieAdmin = (await t.entrar("admin@brisa.es"))!;
  assert.equal((await ver("/admin", cookieAdmin)).status, 404, "un administrador de agencia no ve /admin");
  assert.equal((await ver("/admin/panel.js", cookieAdmin)).status, 404);
  assert.equal((await t.pedir("GET", "/api/admin/agencias", undefined, cookieAdmin)).status, 404);
  assert.equal((await t.pedir("GET", "/api/admin/registro", undefined, cookieAdmin)).status, 404);

  // El superadmin con dos pasos sí, con cabeceras estrictas
  const sa = (await t.entrar("yo@suarex.es"))!;
  const r = await ver("/admin", sa);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Panel de SuarEx/);
  assert.match(r.headers.get("content-security-policy")!, /script-src 'self'/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal((await ver("/admin/panel.js", sa)).status, 200);

  // Los accesos denegados quedan en el registro, que solo ve el superadmin
  const reg = (await t.pedir("GET", "/api/admin/registro", undefined, sa)).json;
  assert.ok(reg.some((x: any) => x.accion === "acceso_denegado" && x.email === "admin@brisa.es"));
  assert.ok(reg.some((x: any) => x.accion === "entrada" && x.email === "yo@suarex.es" && x.detalle.dosPasos === true));
  // La API no se guarda en caché
  const api = await fetch(t.base + "/api/yo", { headers: { Cookie: sa } });
  assert.equal(api.headers.get("cache-control"), "no-store");
});

test("seguridad: el superadmin necesita el código del móvil y no se puede reutilizar", async (t0) => {
  const t = await montar(t0);
  const entrar = (cuerpo: object) => fetch(t.base + "/api/auth/entrar", { method: "POST", headers: json, body: JSON.stringify({ email: "yo@suarex.es", contrasena: CLAVE, ...cuerpo }) });

  let r = await entrar({});
  assert.equal(r.status, 401);
  assert.equal((await r.json()).necesitaCodigo, true);
  assert.equal(r.headers.get("set-cookie"), null, "sin código no hay sesión");

  r = await entrar({ codigo: "000000" === t.codigoSuperadmin() ? "111111" : "000000" });
  assert.equal(r.status, 401);

  const codigo = t.codigoSuperadmin();
  r = await entrar({ codigo });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("set-cookie")!, /Max-Age=43200/, "la sesión del superadmin dura 12 horas");
  r = await entrar({ codigo });
  assert.equal(r.status, 401, "el mismo código no vale dos veces");

  // Contraseña mal con código bien: tampoco
  r = await fetch(t.base + "/api/auth/entrar", { method: "POST", headers: json, body: JSON.stringify({ email: "yo@suarex.es", contrasena: "otra-cosa-larga", codigo: t.codigoSuperadmin() }) });
  assert.equal(r.status, 401);
});

test("seguridad: un superadmin sin dos pasos no tiene permisos hasta activarla", async (t0) => {
  const t = await montar(t0);
  await t.usuarios.crear({ email: "nuevo@suarex.es", nombre: "Nuevo", contrasena: CLAVE, rol: "superadmin", agenciaId: null });
  const cookie = (await t.entrar("nuevo@suarex.es"))!;
  assert.ok(cookie);

  // Ni agencias, ni API de SuarEx, ni el panel de una agencia
  assert.deepEqual((await t.pedir("GET", "/api/yo", undefined, cookie)).json.agencias, []);
  const r = await t.pedir("GET", "/api/admin/agencias", undefined, cookie);
  assert.equal(r.status, 403);
  assert.equal(r.json.dosPasos, true);
  assert.equal((await t.pedir("GET", `${t.A}/estado`, undefined, cookie)).status, 403);
  assert.equal((await t.pedir("GET", `${t.A}/clientes`, undefined, cookie)).status, 403);
  // /admin le enseña solo la página para activarla
  const pag = await fetch(t.base + "/admin", { headers: { Cookie: cookie } });
  assert.match(await pag.text(), /Activa la/);
  assert.equal((await fetch(t.base + "/admin/panel.js", { headers: { Cookie: cookie } })).status, 404);

  // Otra sesión abierta antes de activarla (p. ej. de quien le robó la contraseña)
  const otra = (await t.entrar("nuevo@suarex.es"))!;

  const prep = (await t.pedir("POST", "/api/admin/dos-pasos/preparar", {}, cookie)).json;
  assert.match(prep.qr, /^<svg/);
  assert.match(prep.url, /^otpauth:\/\/totp\//);
  const secreto = prep.secreto.replace(/\s/g, "");
  const codigo = codigoTotp(secreto, pasoDe(t.ahora().getTime()));
  assert.equal((await t.pedir("POST", "/api/admin/dos-pasos/activar", { codigo, contrasena: "mal-mal-mal-mal" }, cookie)).status, 400, "pide la contraseña");
  assert.equal((await t.pedir("POST", "/api/admin/dos-pasos/activar", { codigo: "123456" === codigo ? "654321" : "123456", contrasena: CLAVE }, cookie)).status, 400);
  const act = (await t.pedir("POST", "/api/admin/dos-pasos/activar", { codigo, contrasena: CLAVE }, cookie)).json;
  assert.equal(act.codigosRecuperacion.length, 8);
  assert.ok(t.correos.some((c) => c.para === "nuevo@suarex.es" && /dos pasos activada/i.test(c.asunto)), "avisa por email");

  // La sesión actual queda verificada; la otra se cierra
  assert.equal((await t.pedir("GET", "/api/admin/agencias", undefined, cookie)).status, 200);
  assert.equal((await t.pedir("GET", `${t.A}/estado`, undefined, cookie)).status, 200);
  assert.equal((await t.pedir("GET", "/api/yo", undefined, otra)).status, 401, "las demás sesiones se cierran");
  assert.equal((await t.pedir("POST", "/api/admin/dos-pasos/preparar", {}, cookie)).status, 409, "no se puede cambiar el móvil desde el panel");

  // Un código de recuperación vale en lugar del código del móvil, una sola vez
  const rec = act.codigosRecuperacion[0];
  assert.ok(await t.entrar("nuevo@suarex.es", CLAVE, rec));
  assert.equal(await t.entrar("nuevo@suarex.es", CLAVE, rec), null);
  assert.equal((await t.pedir("GET", "/api/admin/dos-pasos", undefined, cookie)).json.codigosRestantes, 7);

  // El enlace de «he olvidado la contraseña» cambia la contraseña pero no abre sesión
  const token = await t.usuarios.crearEnlaceContrasena(act ? (await t.usuarios.paraRecuperar("nuevo@suarex.es"))!.id : "", "recuperar", 1, t.ahora());
  const r2 = await fetch(t.base + "/api/auth/contrasena-nueva", { method: "POST", headers: json, body: JSON.stringify({ token, contrasena: "contrasena-nueva-1" }) });
  assert.deepEqual(await r2.json(), { ok: true, entrar: true });
  assert.equal(r2.headers.get("set-cookie"), null);
});

test("seguridad: una agencia no puede leer ni abrir incidencias de otra", async (t0) => {
  const t = await montar(t0);
  await t.post(`${t.A}/incidencias`, { tipo: "fallo", titulo: "Secreto de Brisa", texto: "Datos internos de Brisa" });
  const otra = await t.agencias.crear({ nombre: "Otra", slug: "otra", modoDemo: false, config: (await t.agencias.porId(t.demo.id))!.config });
  await t.usuarios.crear({ email: "admin@otra.es", nombre: "Admin Otra", contrasena: CLAVE, rol: "admin", agenciaId: otra.id });
  const cookieOtra = (await t.entrar("admin@otra.es"))!;
  const [inc] = (await t.pedir("GET", `${t.A}/incidencias`)).json;
  assert.equal((await t.pedir("GET", `${t.A}/incidencias`, undefined, cookieOtra)).status, 403);
  assert.equal((await t.pedir("GET", `${t.A}/incidencias/${inc.id}`, undefined, cookieOtra)).status, 403);
  assert.equal((await t.pedir("POST", `${t.A}/incidencias/${inc.id}/mensajes`, { texto: "hola" }, cookieOtra)).status, 403);
  assert.equal((await t.pedir("POST", `${t.A}/incidencias`, { tipo: "duda", titulo: "xxx", texto: "yyy" }, cookieOtra)).status, 403);
});

test("seguridad: bloqueo por cuenta tras muchos intentos", async (t0) => {
  const t = await montar(t0);
  const entrar = (contrasena: string) =>
    fetch(t.base + "/api/auth/entrar", { method: "POST", headers: json, body: JSON.stringify({ email: "admin@brisa.es", contrasena }) });
  for (let i = 0; i < 8; i++) assert.equal((await entrar("no-es-la-buena-" + i)).status, 401);
  assert.equal((await entrar(CLAVE)).status, 429, "bloqueada aunque ahora acierte");
  const sa = (await t.entrar("yo@suarex.es"))!;
  const reg = (await t.pedir("GET", "/api/admin/registro", undefined, sa)).json;
  assert.ok(reg.some((x: any) => x.accion === "cuenta_bloqueada" && x.email === "admin@brisa.es"));
  assert.equal(reg.filter((x: any) => x.accion === "entrada_fallida").length, 8);
});

test("seguridad: TOTP del RFC 6238 y ventana de ±30 s", () => {
  const s = base32(Buffer.from("12345678901234567890"));
  assert.equal(codigoTotp(s, Math.floor(59 / 30)), "287082");
  assert.equal(codigoTotp(s, Math.floor(1111111109 / 30)), "081804");
  const ahora = 1_800_000_000_000;
  const paso = pasoDe(ahora);
  assert.equal(verificarTotp(s, codigoTotp(s, paso - 1), ahora), paso - 1);
  assert.equal(verificarTotp(s, codigoTotp(s, paso + 2), ahora), null);
  assert.equal(verificarTotp(s, codigoTotp(s, paso), ahora, paso), null, "un paso ya usado no vale");
  assert.equal(verificarTotp(s, "12a456", ahora), null);
});

test("seguridad: CSV sin fórmulas", () => {
  assert.equal(sinFormula('=HYPERLINK("http://x","clic")'), `'=HYPERLINK("http://x","clic")`);
  assert.equal(sinFormula("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(sinFormula("-2+3+cmd|' /C calc'!A0"), "'-2+3+cmd|' /C calc'!A0");
  assert.equal(sinFormula("+34 600 111 222"), "+34 600 111 222");
  assert.equal(sinFormula("-5"), "-5");
  assert.equal(sinFormula("Ana"), "Ana");
});

test("seguridad: el webhook y el buzón no llegan a la red interna", async () => {
  for (const ip of ["127.0.0.1", "10.0.0.5", "172.17.0.2", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0"]) assert.ok(esIpInterna(ip), ip);
  for (const ip of ["8.8.8.8", "157.240.1.1", "2a03:2880::1"]) assert.ok(!esIpInterna(ip), ip);
  await assert.rejects(comprobarHostPublico("localhost"));
  await assert.rejects(comprobarHostPublico("db", async () => [{ address: "172.18.0.3" }]), /no es pública/);
  await assert.rejects(comprobarHostPublico("rebind.example", async () => [{ address: "93.184.216.34" }, { address: "127.0.0.1" }]));
  await comprobarHostPublico("imap.gmail.com", async () => [{ address: "142.250.1.108" }]);
});

test("seguridad: el buzón solo acepta puertos de IMAP", async (t0) => {
  const t = await montar(t0, [], { imap: { probar: async () => {}, leer: async () => ({ posicion: { uidValidity: "1", ultimoUid: 0 }, correos: [] }) } });
  const r = await t.pedir("PUT", `${t.A}/buzon`, { usuario: "a@b.es", contrasena: "x", servidor: "imap.b.es", puerto: 22 });
  assert.equal(r.status, 400);
});

test("seguridad: con MAILGUN_SIGNING_KEY solo entra el email firmado por Mailgun, reciente y una vez", async (t0) => {
  const { entorno } = await import("../src/config.js");
  const crypto = await import("node:crypto");
  const t = await montar(t0, [[{ texto: "Hola Carlos, sí." }]]);
  const clave = "clave-de-firma-de-mailgun";
  entorno.email.mailgunClave = clave;
  t0.after(() => (entorno.email.mailgunClave = ""));
  const ag = await t.agencias.porId(t.demo.id);
  const url = `${t.base}/webhooks/email/${ag!.emailToken}`;
  const firmar = (segundos: number, token = crypto.randomBytes(25).toString("hex")) => ({
    timestamp: String(segundos),
    token,
    signature: crypto.createHmac("sha256", clave).update(String(segundos) + token).digest("hex"),
  });
  const ahora = Math.floor(t.ahora().getTime() / 1000);
  const enviar = (extra: Record<string, string>) =>
    fetch(url, { method: "POST", body: new URLSearchParams({ sender: "carlos@y.es", from: "Carlos <carlos@y.es>", subject: "Mascotas", "body-plain": "¿Admitís perros?", ...extra }) });

  assert.equal((await enviar({})).status, 401, "sin firma");
  assert.equal((await enviar({ ...firmar(ahora), signature: "0".repeat(64) })).status, 401, "firma falsa");
  assert.equal((await enviar(firmar(ahora - 3600))).status, 401, "firma de hace una hora");
  const buena = firmar(ahora);
  assert.equal((await enviar(buena)).status, 202);
  await t.motor.esperar();
  const r = await enviar(buena);
  assert.deepEqual(await r.json(), { ignorado: "repetido" }, "la misma firma no vale dos veces");
  assert.equal((await t.repo.leads()).filter((l) => l.email === "carlos@y.es").length, 1);
});

test("seguridad: las páginas llevan Content-Security-Policy sin scripts en línea", async (t0) => {
  const t = await montar(t0);
  for (const ruta of ["/app", "/entrar", "/contrasena"]) {
    const r = await fetch(t.base + ruta);
    const csp = r.headers.get("content-security-policy")!;
    assert.match(csp, /script-src 'self' https:\/\/connect\.facebook\.net(;|$)/, ruta);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(await r.text(), /<script>(?!<\/script>)/, `${ruta} no tiene scripts en línea`);
  }
  assert.equal((await fetch(t.base + "/entrar.js")).status, 200);
  assert.equal((await fetch(t.base + "/contrasena.js")).status, 200);
});
