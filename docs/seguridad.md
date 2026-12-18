# Seguridad

## Panel de SuarEx (`/admin`)

- **Solo el superadmin.** Para cualquier otra persona (sin sesión, administrador o comercial de una agencia) `/admin` responde 404, igual que una página que no existe, y no se sirve nada del panel. La página y su JavaScript ya no están en `public/`: viven en `src/paginas/` y el servidor los entrega solo tras comprobar la sesión. La API `/api/admin/*` también responde 404 a los demás.
- **Verificación en dos pasos obligatoria.** El superadmin entra con su contraseña y un código de 6 cifras de una app de verificación (Google Authenticator, Microsoft Authenticator, 1Password, Authy). La primera vez, `/admin` le pide activarla escaneando un QR, con el primer código y su contraseña. Hasta entonces la sesión no tiene ningún permiso de SuarEx: no ve agencias, no abre paneles de clientes y no usa la API de admin.
  - Cada código vale una sola vez (no se puede reutilizar uno que alguien haya visto).
  - Al activarla se cierran las demás sesiones y llega un email de aviso.
  - Se entregan 8 códigos de recuperación de un solo uso. Desde `/admin` se pueden generar otros (pide la contraseña).
  - El enlace de «¿Has olvidado tu contraseña?» cambia la contraseña pero no abre sesión: después hay que entrar con el código.
- **Sesión de 12 horas** para el superadmin (14 días para el resto).
- **Registro de seguridad** en `/admin`: entradas del superadmin, intentos fallidos de cualquier cuenta, bloqueos, accesos denegados a `/admin` (con la cuenta que lo intentó) y cada cambio que se hace en el panel (altas, planes, activar o desactivar agencias, incidencias). Con IP y navegador. No se borra desde la app.
- **Sesiones abiertas** del superadmin a la vista, con un botón para cerrar todas menos la actual.
- **Restricción por IP (opcional).** Con `ADMIN_IPS=1.2.3.4,5.6.7.8` solo se puede usar `/admin` desde esas IPs.
- Cabeceras estrictas en el panel: `Content-Security-Policy` sin scripts en línea ni de terceros, `Cache-Control: no-store` y `noindex`.

### Si se pierde el móvil

1. Entra con un código de recuperación en lugar del código del móvil.
2. Si tampoco los tienes, desde el servidor:
   ```bash
   docker compose -p suarex-inmo exec app npx tsx src/quitarDosPasos.ts tu@email.es
   ```
   Cierra todas tus sesiones. Al volver a entrar en `/admin` te pedirá activarla con el móvil nuevo.

## Entrada al panel (todas las cuentas)

- Contraseñas con scrypt y sal; sesiones con token aleatorio de 256 bits, guardado solo como hash; cookie `HttpOnly`, `SameSite=Lax` y `Secure` en producción.
- Bloqueo: 10 fallos por IP o 8 por cuenta en 15 minutos (aunque el atacante cambie de IP). Mientras dura, ni la contraseña buena entra.
- Las peticiones que cambian datos tienen que ser JSON: junto con `SameSite=Lax` evita CSRF.
- La API no se guarda en la caché del navegador (`Cache-Control: no-store`). Con `URL_BASE` en https se envía `Strict-Transport-Security`.

## Datos de las agencias

- Todas las consultas filtran por agencia y van con parámetros (`$1`, `$2`…): no hay SQL construido con texto del usuario.
- El panel escapa todo lo que pinta (nombres, mensajes, notas…) antes de meterlo en la página.
- Los CSV exportados (clientes, CRM, informe, cartera) no ejecutan fórmulas en Excel: una celda que empieza por `=`, `+`, `-` o `@` lleva un apóstrofo delante (salvo números y teléfonos).
- El webhook del CRM y el servidor IMAP del buzón no pueden apuntar a la red interna del servidor (localhost, Docker, red local, metadatos de la nube). El webhook no sigue redirecciones y tiene 10 s de límite. El IMAP solo acepta los puertos 143, 993 o uno alto.
- Tokens de WhatsApp, Telegram, buzón y el secreto de la verificación en dos pasos, cifrados con AES-256-GCM (`CLAVE_CIFRADO`).
- Todas las páginas llevan `Content-Security-Policy`: solo scripts propios (y el SDK de Meta para el botón «Conectar con Meta»), sin scripts en línea. Aunque se colara HTML de un cliente en la página, el navegador no lo ejecutaría.

## Webhooks entrantes

- WhatsApp: firma HMAC de Meta (`WHATSAPP_APP_SECRET`).
- Telegram: URL secreta por agencia y cabecera secreta.
- Email entrante: URL secreta por agencia y, con `MAILGUN_SIGNING_KEY`, firma de Mailgun obligatoria (HMAC-SHA256, de menos de 15 minutos y sin repetir). Sin la clave se acepta como antes y el servidor avisa al arrancar si `EMAIL_DOMINIO_ENTRANTE` está puesto.

