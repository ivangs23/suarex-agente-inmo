# Asistente de leads para inmobiliarias

SaaS de SuarEx Soluciones Digitales. Un agente de IA que atiende los contactos de cada inmobiliaria por WhatsApp y email en segundos, los cualifica, agenda la visita en la agenda del comercial y le deja un resumen.

Es **multitenant**: una sola instalación sirve a todas las agencias. Cada agencia tiene sus datos separados, su número de WhatsApp, su dirección de email de entrada, su cartera, su equipo y su configuración, y lo gestiona todo desde su panel.

Trae una agencia de demostración (*Inmobiliaria Brisa Mediterránea*, Valencia, 8 inmuebles y 2 comerciales) en **modo demo**: un simulador de WhatsApp y de emails de portales para enseñarlo sin conectar nada real.
## Qué hace

1. **Entra un lead.** Por el email de aviso de un portal (Idealista, Fotocasa…), por email directo o por WhatsApp.
2. **Responde en segundos** con los datos reales del inmueble. Si el lead vino de un portal y dejó teléfono, le abre también un WhatsApp con una plantilla aprobada para seguir por ahí.
3. **Cualifica** sin interrogar: compra o alquiler, presupuesto, financiación y plazo. Puntúa al contacto como caliente, templado o frío.
4. **Agenda la visita** en un hueco real del comercial del inmueble (horario de la agencia, antelación mínima, sin solapes). Nunca se inventa una hora.
5. **Avisa al comercial** con un resumen y manda cada evento a un webhook (CRM, Zapier, Make o n8n).
6. **Hace seguimiento** si el contacto deja de contestar (4 h, 24 h y 72 h por defecto). En WhatsApp, fuera de la ventana de 24 h usa una plantilla aprobada.
7. **Pasa a una persona** si piden hablar con alguien, quieren negociar, hay una queja o es un propietario que quiere vender (captación). Desde ese momento el agente se calla hasta que el comercial lo devuelve.

Si un inmueble está reservado, propone alternativas de la cartera. Si escriben varios mensajes seguidos, espera unos segundos y responde a todos juntos.

## Arrancarlo en local

Necesitas Node 22 o superior y una clave de la API de Anthropic.

```bash
npm install
cp .env.example .env     # pon ANTHROPIC_API_KEY, SUPERADMIN_EMAIL y SUPERADMIN_PASSWORD
npm run dev              # http://localhost:3000
```

En el primer arranque se crean tu usuario de SuarEx y la agencia demo. Sin `DATABASE_URL` usa un Postgres embebido que guarda en `./datos/` (no hace falta instalar nada).

## Usuarios y paneles

| Quién | Qué ve |
|---|---|
| **SuarEx** (superadmin) | `/admin` (con verificación en dos pasos obligatoria; para cualquier otro usuario `/admin` no existe): da de alta agencias con su primer administrador, las activa o desactiva y pone o quita el modo demo. Puede abrir el panel de cualquier agencia. |
| **Administrador de la agencia** | `/app`: conversaciones, inmuebles, equipo (comerciales y usuarios), configuración del asistente y conexión de WhatsApp y email. |
| **Comercial** | `/app`: conversaciones, agenda, avisos y cartera. Puede tomar una conversación y responder él. No configura nada. |

**Seguridad.** Ver [docs/seguridad.md](docs/seguridad.md): verificación en dos pasos del superadmin, bloqueo por intentos, registro de seguridad y qué hacer si se pierde el móvil.

**Accesos.** Al crear un usuario sin contraseña le llega un email para ponerla él (caduca en 3 días). En la entrada, «¿Has olvidado tu contraseña?» manda un enlace de un solo uso que caduca en 1 hora. Ambos necesitan el email saliente (`SMTP_HOST`); sin él, al crear el usuario el panel enseña el enlace para pasárselo a mano.

**En el móvil.** El panel se puede instalar en la pantalla de inicio como una app. Cada persona activa en su perfil, en *Avisos en este dispositivo*, la notificación del navegador, el sonido y el número en el título de la pestaña: avisa cuando un cliente pide una persona, escribe en una conversación que lleva alguien del equipo, se agenda o cambia una visita o escribe un propietario. Con el panel cerrado, los avisos llegan por Telegram.

**Ficha del contacto.** El equipo puede corregir los datos, la temperatura, la etapa, el comercial y el piso, dejar notas internas (no las ve el cliente ni el asistente), cambiar la hora de una visita y marcar si se hizo o el cliente no vino. En el tablero del CRM las tarjetas se arrastran de una etapa a otra. Cada columna tiene su propio scroll, y al pulsar su título (o «Ver los N en lista») se abre en grande como lista, con buscador, filtros rápidos (esperando respuesta, ficha incompleta, sin comercial, más de 7 días) y acciones para varios contactos a la vez: proponer visita con un mensaje común, asignar comercial, moverlos de etapa o exportarlos a CSV.

**Ficha única por cliente.** Si la misma persona escribe por WhatsApp, email, Telegram, Messenger e Instagram, queda en una sola ficha con una sola conversación (cada mensaje dice por qué canal llegó). Se unen solas en cuanto coinciden el teléfono o el email (lo da en la conversación, se pone en la ficha o ya coincidían de antes). Si solo coinciden datos débiles (mismo nombre y apellidos, o el mismo piso por otro canal con pocas horas de diferencia), la ficha avisa de un posible duplicado con «Unir» y «No es la misma». Al contestar a mano se elige el canal («Responder por»). Una unión por error se deshace con «Separar»: cada ficha recupera su conversación y sus datos, y no se vuelven a unir solas.

**Fotos y anuncio.** Cada inmueble lleva hasta 24 fotos y el enlace a su anuncio. Cuando el cliente pide fotos, el asistente se las envía por WhatsApp o Telegram (en email, los enlaces). Las fotos se sirven en `/fotos/<id>.jpg` sin sesión para que Meta y Telegram puedan descargarlas, así que `URL_BASE` tiene que ser https y pública.

**Oportunidades.** Cuando entra un piso nuevo, baja de precio o vuelve a estar libre, el panel cruza la cartera con lo que buscan los contactos (operación, presupuesto, zona y habitaciones) y deja en el CRM un mensaje preparado para cada uno al que le encaja, con las razones. Nada se envía hasta que alguien del equipo lo revisa y lo pulsa. En la cartera, «¿A quién le encaja?» hace lo mismo a mano, y la ficha de cada contacto enseña otros pisos que le pueden interesar. Por WhatsApp, pasadas 24 h desde su último mensaje, se usa la plantilla aprobada `novedad_inmueble`.

Cada agencia nueva arranca con una configuración por defecto, sin inmuebles ni comerciales. El administrador los completa desde el panel, sin tocar código.

## Guion para el vídeo demo (3 minutos)

Entra con tu usuario, abre la agencia demo y:

1. Pulsa **Llega un lead de portal**, escenario *Compra con prisa (Ruzafa)*. Se ve al asistente «escribiendo» y en unos segundos sale el email de respuesta y el WhatsApp de primer contacto. Señala la métrica de *1ª respuesta media*.
2. Contesta como el cliente por WhatsApp: «Es para vivir, tengo hipoteca preaprobada hasta 300.000 y querría mudarme en 1-2 meses». El asistente propone horas reales.
3. Elige una hora. Aparece la visita en la agenda del comercial y el resumen en *Avisos*. La ficha queda cualificada y marcada como caliente.
4. Escenario *Piso reservado*: propone alternativas parecidas.
5. Escenario *Propietario que quiere vender*: pasa a una persona y salta un aviso de captación.
6. Pulsa **Seguimientos ahora** para enseñar el seguimiento automático sin esperar 4 horas.

Para enseñarlo con los inmuebles de un cliente en la llamada de venta, crea una agencia en modo demo desde `/admin` y carga sus inmuebles desde la pestaña *Inmuebles*.

## Cómo está hecho

| Archivo | Qué hace |
|---|---|
| `src/agente.ts` | Bucle del agente con la API de Claude (Messages API + herramientas). El historial solo se añade al final, nunca se reescribe. |
| `src/prompt.ts` | Prompt de sistema generado desde la configuración de cada agencia. No lleva la fecha, para aprovechar la caché de prompts. |
| `src/herramientas.ts` | Herramientas del agente: buscar y ver inmuebles, guardar datos del lead, ver huecos, agendar, avisar y pasar a persona. Valida cada entrada. |
| `src/calendario.ts` | Huecos libres por comercial según horario, antelación y visitas ya agendadas. |
| `src/motor.ts` | Entrada de mensajes de todas las agencias, cola por contacto, agrupado, envíos, seguimientos y paso a persona. |
| `src/canales.ts` | WhatsApp Cloud API, email por SMTP y webhook del CRM. Sin credenciales no envía nada fuera. |
| `src/portal.ts` | Lectura del email de aviso de los portales. |
| `src/db/` | Esquema de Postgres y conexión (`pg` en producción, PGlite en local y en tests). |
| `src/repo.ts` | Acceso a datos, siempre filtrado por agencia. |
| `src/agencias.ts`, `src/auth.ts` | Agencias, usuarios, contraseñas (scrypt), sesiones y permisos. |
| `src/cifrado.ts` | Cifrado AES-256-GCM de los tokens de WhatsApp de cada agencia. |
| `src/app.ts` | API, webhooks, simulador y páginas. |
| `public/` | Panel de la agencia (`app.html`), entrada (`entrar.html`) y panel de SuarEx (`admin.html`). |
| `demo/` | Datos de la agencia de demostración. |

**Separación de datos.** Todas las tablas llevan `agencia_id` y todo el acceso pasa por un repositorio que filtra por agencia. La API comprueba en cada petición que el usuario pertenece a la agencia que pide. Los tests lo cubren.

Modelo por defecto: `claude-opus-5-5` con esfuerzo bajo, que va rápido para chat. Se cambia con `CLAUDE_MODEL` y `CLAUDE_EFFORT`. Para tareas cortas (decidir si el primer WhatsApp de un desconocido va de inmuebles, con número compartido) se usa `CLAUDE_MODEL_RAPIDO`, por defecto `claude-haiku-5-5`. Las peticiones llevan caché de prompts y el respaldo automático del servidor si el modelo rechaza una respuesta. Si aun así no responde, el contacto pasa a una persona con un aviso.

Se usa la Messages API con el bucle en tu servidor (no Managed Agents) porque cada mensaje es un turno corto que tiene que responder en segundos, y así controlas tú el paso a persona y los datos.

## Tests

```bash
npm test         # 23 tests: calendario, portales, flujos completos con un modelo simulado,
                 # separación entre agencias, sesiones, roles y webhooks
TEST_DATABASE_URL=postgres://usuario@localhost:5432/postgres npm test   # lo mismo contra un Postgres real
npm run typecheck
```

## Dar de alta un cliente

La lista completa está en [docs/alta-de-agencia.md](docs/alta-de-agencia.md). El despliegue en el VPS con Coolify, en [docs/despliegue.md](docs/despliegue.md).

1. En `/admin`, **Crear agencia** con el nombre y el email del administrador. Pásale la contraseña inicial por un canal seguro.
2. Él (o tú, desde su panel) añade comerciales, inmuebles y ajusta la configuración: tono, horarios de visita, preguntas de cualificación, seguimientos y cuándo pasar a persona.
3. **Email.** En *WhatsApp y email* está su URL secreta de entrada. Se configura en el proveedor de email entrante.
4. **WhatsApp.** Se conecta su número con el *phone number id* y un token permanente. Mira abajo.

### WhatsApp (Cloud API de Meta)

Hay una sola app de Meta (la de SuarEx) y un solo webhook para todas las agencias: `https://TU-DOMINIO/webhooks/whatsapp`, suscrito a `messages`, con `WHATSAPP_VERIFY_TOKEN` y `WHATSAPP_APP_SECRET` en `.env`. Cada mensaje se reparte a su agencia por el número que lo recibe.

Por cada agencia:

1. Cuenta de Meta Business de la agencia verificada y un número que no esté en la app normal de WhatsApp.
2. Su número dado de alta en WhatsApp Business con acceso para la app de SuarEx. Para pocos clientes basta con hacerlo a mano. Con más, el camino es hacerse *Tech Provider* de Meta y usar el registro integrado (*Embedded Signup*), para que la agencia lo conecte sola.
3. En su panel: *phone number id* y token permanente (usuario del sistema). El token se guarda cifrado.
4. Plantillas: dar de alta en Meta las de la configuración (`primer_contacto_lead` y `seguimiento_visita` por defecto) con el mismo texto y parámetros, y esperar a que las aprueben.

**Política de Meta.** Desde el 15 de enero de 2026 Meta no permite chatbots de IA de uso general en la API de WhatsApp Business. Sí permite asistentes de un negocio concreto, como este. Por eso el prompt limita al asistente a los inmuebles y las visitas de la agencia y le hace presentarse como asistente automático. No lo amplíes a temas generales.

**Coste.** Las respuestas dentro de las 24 h siguientes a un mensaje del cliente no se cobran. Las plantillas que se envían fuera de esa ventana sí, según su categoría y la tabla de precios de Meta para España. Lo paga la cuenta de Meta de cada agencia.

### Email

- **Entrada.** Cada agencia reenvía los avisos de los portales y su buzón de contacto a un proveedor de email entrante (Postmark, Mailgun, CloudMailin…) que haga `POST /webhooks/email/<token-de-la-agencia>` con `{from, fromName, subject, text}`. Con `EMAIL_DOMINIO_ENTRANTE`, cada agencia tiene además su dirección `<token>@tu-dominio`.
- **Portales.** `src/portal.ts` lee un formato genérico «Clave: valor». Cualquier otro email que venga de un portal (Idealista, Fotocasa, Habitaclia, pisos.com, Milanuncios, yaencontre, Kyero…, por el remitente o porque el asunto lo nombra, también reenviado) lo lee la IA (`src/portalIA.ts`): si es una persona interesada saca nombre, email, teléfono, referencia y mensaje y entra como lead; si es publicidad o un aviso de la cuenta no se contesta. Si no se puede leer o no trae cómo contactar, queda en el CRM pasado a una persona con un aviso urgente, y se abre una incidencia automática.
- **Salida.** SMTP en `.env`. El remitente lleva el nombre de la agencia y el *Reply-To* apunta a su dirección de entrada.

### CRM

Cada agencia puede poner en su configuración un webhook que recibe un POST por cada visita agendada, aviso, paso a persona y mensaje enviado. Con Zapier, Make o n8n se lleva a cualquier CRM.

### Producción

- `NODE_ENV=production` con `DATABASE_URL` (Postgres 14 o superior, por ejemplo Supabase o Neon), `URL_BASE`, `CLAVE_CIFRADO` y `WHATSAPP_APP_SECRET`. Sin ellas el servidor no arranca o rechaza los webhooks.
- Cualquier servidor con Node detrás de HTTPS (la cookie de sesión va con `Secure`). Un VPS pequeño basta para empezar.
- Copias de seguridad de la base de datos, y guarda `CLAVE_CIFRADO` aparte: sin ella hay que volver a conectar el WhatsApp de cada agencia.

### Siguiente

- Cobro de la suscripción (Stripe) y alta de agencias desde la web.
- Registro integrado de WhatsApp (Tech Provider de Meta).
- Sincronizar la agenda con Google Calendar u Outlook de cada comercial.

## Legal (revisar con un asesor antes del primer cliente)

- **Transparencia de IA.** El asistente dice que es automático en el primer mensaje y siempre que se lo pregunten.
- **RGPD.** Tú eres encargado del tratamiento de los datos de los leads de la inmobiliaria: hace falta un contrato de encargo. El primer mensaje enlaza la política de privacidad del cliente.
- **WhatsApp.** Escribir primero a alguien que dejó su teléfono en un portal requiere su consentimiento para recibir WhatsApp. Si no está claro, desactiva en la configuración de la agencia «Escribir por WhatsApp a los leads de portal con teléfono» y deja que el cliente escriba primero. Responder «BAJA» da de baja al contacto.
