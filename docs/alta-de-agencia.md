# Alta de una agencia nueva

Lista para cada cliente, de la firma al primer lead atendido. Lo que hace SuarEx va marcado con **(SuarEx)**; lo que tiene que aportar la agencia, con **(agencia)**.

## 1. Datos y papeles

- [ ] **(agencia)** Contrato de encargo del tratamiento (RGPD) firmado: SuarEx trata los datos de sus leads por cuenta de la agencia.
- [ ] **(agencia)** URL de su política de privacidad, que mencione que atiende con un asistente automático.
- [ ] **(agencia)** Cartera en Excel o CSV (ref, título, operación, precio, zona, m², habitaciones, baños, extras, estado, comercial).
- [ ] **(agencia)** Comerciales: nombre, email, teléfono, zonas y franjas en las que enseñan pisos.
- [ ] **(agencia)** Cómo quiere que hable el asistente, qué preguntas de cualificación hacer y cuándo pasar a una persona.
- [ ] **(agencia)** WhatsApp: ¿número compartido (el mismo WhatsApp Business que ya usa en el móvil) o una línea aparte solo para el asistente? Ver el punto 4.

## 2. Crear la agencia (SuarEx)

1. En `/admin`, **Crear agencia** con el nombre y el email del administrador. Pásale la contraseña inicial por un canal seguro (no por el mismo email).
2. En su panel: **Equipo** → comerciales; **Inmuebles** → *Importar CSV*; **Configuración** → tono, horarios, preguntas, seguimientos y política de privacidad.
3. Si quieres enseñárselo antes de conectar nada, marca *modo demo* en `/admin` y prueba con *Llega un lead de portal*. Quítalo antes de conectar los canales reales.

## 3. Email (portales y buzón de contacto)

**Lo normal: conectar el buzón de la agencia** (Canales, «Buzón de la agencia»). No hace falta dominio ni proveedor de email entrante.

1. **(agencia)** Con Gmail: activar la verificación en dos pasos y crear una contraseña de aplicación en https://myaccount.google.com/apppasswords. Con otro correo (Hostinger, Outlook…): su servidor IMAP y la contraseña del buzón.
2. **(agencia)** Pegar el email y esa contraseña en el panel. La escribe la agencia; se guarda cifrada y nunca vuelve a mostrarse.
3. La app lee el buzón cada 2 minutos, solo lo que llegue desde que se conecta. No marca nada como leído, ni mueve ni borra.
4. Contesta a los **avisos de portales** (crea el contacto) y a los **correos de quien ya es contacto** (sigue la conversación). Lo demás (proveedores, bancos, boletines, respuestas automáticas) se queda en el correo de la agencia sin contestar.
5. Los emails que envía el asistente llevan como «responder a» el buzón de la agencia, así las respuestas vuelven a él.
6. Si el buzón da error (contraseña cambiada, por ejemplo), se ve en Canales. «Revisar ahora» fuerza una lectura.

**Alternativa avanzada: reenvío a un webhook** (si la agencia no quiere dar acceso a su buzón):

1. **(SuarEx)** En la pestaña *Canales* está la URL secreta de entrada de la agencia (y su dirección, si hay `EMAIL_DOMINIO_ENTRANTE`).
2. **(SuarEx)** En el proveedor de email entrante, una ruta que haga `POST` a esa URL. Se entienden directamente Postmark Inbound (JSON), CloudMailin (JSON normalizado) y Mailgun Routes (formulario), además del formato propio `{from, fromName, subject, text}`. Las citas del hilo anterior se quitan solas y las respuestas automáticas (vacaciones, rebotes) no se contestan.
3. **(agencia)** En su correo, una regla que reenvíe a esa dirección los avisos de lead de cada portal (Idealista, Fotocasa, Habitaclia, pisos.com) y, si quiere, el buzón de contacto de la web.
4. **(SuarEx)** Con los primeros 2 o 3 emails reales de cada portal, comprobar que se leen bien el nombre, el email, el teléfono y la referencia. Si no, ajustar `src/portal.ts`.

## 3a. Privacidad

1. **(agencia)** Firmar el contrato de encargo del tratamiento con SuarEx (`docs/contrato-encargo-tratamiento.md`).
2. **(SuarEx)** En *Configuración > Datos legales y privacidad*, rellenar titular, NIF, dirección y email de privacidad de la agencia, y el plazo de conservación. La app genera su política en `/privacidad/<slug>` y el asistente la enlaza sola.

## 3b. Telegram (opcional, sin trámites)

Sirve para probar el asistente con clientes reales sin esperar a Meta, o como canal extra.

1. **(agencia o SuarEx)** En Telegram, abrir @BotFather, mandar `/newbot`, elegir nombre (p. ej. «Inmobiliaria Brisa») y usuario (debe acabar en `bot`). BotFather devuelve un token.
2. **(SuarEx)** Pestaña *Canales* > *Telegram*: pegar el token y *Conectar bot*. La app comprueba el token y registra el webhook sola (hace falta `URL_BASE` con https).
3. Compartir el enlace `t.me/<usuario_del_bot>` en la web, la ficha de Google o los anuncios. Con `t.me/<bot>?start=<REF>` el asistente sabe por qué piso pregunta.

Diferencias con WhatsApp: no hay ventana de 24 h ni plantillas, y el contacto no comparte su teléfono salvo que lo pida el asistente. «BAJA» o `/stop` lo dan de baja.

## 3b-bis. Telegram del equipo (avisos y asistente interno)

Con el bot conectado, cada persona del equipo pulsa su nombre arriba a la derecha → **Mi Telegram** → «Vincular mi Telegram» y abre el enlace en el móvil (caduca en 15 minutos). Desde ese momento:

- le llegan al instante los avisos de sus contactos (a los administradores, los que no tienen comercial);
- puede preguntarle al bot por sus visitas, un cliente o un piso, cambiar el estado de un piso (solo administradores), quedarse o devolver una conversación, y preparar respuestas a clientes, que solo se envían cuando confirma en el mensaje siguiente.

Comandos: `/olvidar` empieza la conversación de cero y `/desvincular` quita el chat.

## 3b-ter. Calendario de cada comercial (Google, Outlook, iCloud)

Para que el asistente no ofrezca visitas cuando el comercial tiene otra cita:

1. **(comercial)** En Google Calendar, desde el ordenador: ⚙ Configuración → su calendario → «Integrar el calendario» → copiar la **Dirección secreta en formato iCal** (`…/private-…/basic.ics`). En Outlook o iCloud, la dirección de publicación ICS equivalente.
2. **(admin)** En Equipo, botón «Su calendario» del comercial: pegar la dirección y «Conectar». La app comprueba que se descarga antes de guardarla, cifrada.
3. La app lo relee cada 10 minutos y, antes de agendar una visita, otra vez si hace más de 2 minutos. Solo guarda las horas ocupadas: ni títulos ni descripciones.
4. No bloquean los eventos marcados como «Disponible» ni los cancelados. Los de todo el día bloquean el día entero. Se respetan los eventos repetidos y sus excepciones.
5. Si la dirección deja de funcionar (por ejemplo, porque se ha restablecido), en Equipo sale «Error» y se siguen usando las últimas horas conocidas hasta que se pegue la nueva.

Es solo lectura: las visitas llegan a su Google con la suscripción de «Visitas en su calendario» (apartado anterior). Escribirlas directamente en Google, con invitación, necesitaría registrar una aplicación en Google y queda para más adelante.

## 3c. Resumen diario

En **Configuración → Resumen diario por email**, la agencia recibe cada mañana (a las 8 por defecto) los contactos nuevos de las últimas 24 h, las visitas del día, quién está esperando a una persona y los pisos disponibles sin ningún contacto en 30 días. Sin emails puestos, va a los administradores. «Enviarme uno ahora» sirve para probarlo. Las agencias en modo demo no lo reciben.

## 3d. Reparto entre comerciales, operaciones e informe

Los comerciales van a comisión, así que el reparto tiene que ser predecible:

- **Cliente que pregunta por un piso**: lo atiende quien captó ese piso.
- **Cliente que ya tiene comercial**: por defecto se queda con el primero que le atendió, aunque luego pregunte por pisos de otro (incluidas las visitas). En **Configuración → Reparto entre comerciales** se puede cambiar a «pasa al comercial de cada piso».
- **Cliente sin piso concreto**: por turnos (al que menos clientes ha recibido en 30 días; si empatan, al que hace más que no recibe uno) o, si la agencia lo elige, por zona (las zonas de cada comercial se ponen en Equipo) y por turnos dentro de la zona.
- Un comercial marcado como inactivo no recibe clientes nuevos.

En **Equipo → Operaciones del mes → Registrar operación** se apunta cada venta o alquiler con su **captador** y su **vendedor**, que pueden ser distintos. Por defecto el captador es el comercial del piso y el vendedor el del cliente, y el piso pasa a vendido o alquilado. **Informe del mes** muestra por comercial los contactos recibidos, las visitas (y cuántas ya hechas), lo captado y lo cerrado con sus importes, y se descarga en CSV.

## 4. WhatsApp Business (Cloud API)

Una sola vez, para todas las agencias **(SuarEx)**:

- App en developers.facebook.com con el producto WhatsApp, a nombre de SuarEx Soluciones Digitales.
- Webhook `https://TU-DOMINIO/webhooks/whatsapp`, campos `messages`, `smb_app_state_sync`, `smb_message_echoes`, `history` y `account_update` (los cuatro últimos son del número compartido), con el mismo `WHATSAPP_VERIFY_TOKEN` que en el servidor. `WHATSAPP_APP_SECRET` = el secreto de la app.
- Registro integrado (*Embedded Signup*): en la app, **Inicio de sesión con Facebook para empresas → Configuraciones → Crear configuración** con el tipo *WhatsApp Embedded Signup*. Su ID va en `META_ES_CONFIG_ID` y el ID de la app en `META_APP_ID`. En **Configuración de la app → Básica**, añade tu dominio en *Dominios de la app*, y en *Inicio de sesión con Facebook → Configuración* añade `https://TU-DOMINIO/` como dominio permitido para el SDK de JavaScript.

Cada agencia elige uno de los dos casos con su botón en **Canales → WhatsApp**:

- **Número nuevo solo para el asistente** (independiente): el asistente contesta a todo el que escribe. Es el alta de siempre.
- **Usar mi WhatsApp Business (lo sigo usando en el móvil)** (compartido, *coexistencia* de Meta): la agencia sigue usando el número en la app WhatsApp Business y el asistente no contesta a sus contactos personales. El modo lo fija el evento que devuelve Meta al terminar, no el botón.

Número compartido, requisitos de Meta: SuarEx dado de alta como Tech Provider; app WhatsApp Business 2.24.17 o superior; el número usado en la app al menos 7 días (Meta recomienda 30); el número sin conectar a la bandeja de Meta Business Suite ni a Business AI y sin mensajes de marketing; abrir la app al menos cada 13 días y no desinstalarla. Al conectar se desvinculan los dispositivos enlazados, las listas de difusión pasan a solo lectura y lo que se escriba desde WhatsApp para Windows no llega a SuarEx.

Número compartido, al conectar:

1. La app no registra el número (ya está en el móvil) y pide a Meta la agenda del móvil al momento. Meta solo la da una vez y en las 24 h siguientes; si falla, se abre una incidencia automática y hay que desconectar y volver a conectar.
2. **(agencia)** En **Canales → Contactos personales del WhatsApp** aparecen los contactos de la agenda sin clasificar, todos marcados como personales salvo los que ya son clientes en el CRM. Desmarca los clientes y **Guardar**. Mientras un contacto esté sin clasificar, el asistente no le contesta.
3. A los personales el asistente no les contesta, y sus mensajes no se guardan ni entran en el CRM. Se pueden añadir a mano o con **Es personal** en la ficha de una conversación (que además la borra del CRM).
4. El historial de chats de la app no se importa.

Número compartido, en el día a día:

- **Si el dueño contesta desde el móvil** a un cliente, su mensaje sale en la conversación del panel y el asistente no le contesta el resto del día (hasta las 00:00, hora de la agencia), ni le manda seguimientos. Lo que escriba el cliente mientras tanto llega como aviso. **Devolver al asistente** quita la pausa antes. Lo que se escribe desde WhatsApp para Windows no llega a SuarEx y no pausa.
- **Números que no están en la agenda ni en el CRM**: la IA (modelo rápido, `CLAUDE_MODEL_RAPIDO`) lee el primer mensaje. Si va de inmuebles, contesta el asistente como siempre. Si claramente no va de inmuebles, no se contesta y queda en **Canales → Contactos personales del WhatsApp → Por revisar**, sin entrar en el CRM; desde ahí, **Es cliente** lo pasa al CRM (los mensajes viejos los contesta el equipo) y **Es personal** lo añade a los personales. Si no se decide nada, se borra a los 7 días.
- **«Hola» a secas y otros mensajes dudosos**: se esperan 10 minutos. Si en ese rato el dueño contesta desde el móvil, la conversación es suya y queda en «Por revisar». Si no, contesta el asistente. La espera se guarda en memoria: si la app se reinicia en esos 10 minutos, ese contacto se queda sin respuesta automática hasta que vuelva a escribir.
- El resumen diario dice cuántos números hay por revisar y cuántos contactos de la agenda siguen sin clasificar.

Por cada agencia (número independiente):

1. **(agencia)** Un número que no esté en la app normal de WhatsApp (una SIM nueva vale).
2. **(agencia)** En **Canales → WhatsApp → Número nuevo solo para el asistente**: se abre la ventana de Meta, entra con su Facebook, elige o crea su cuenta de Meta Business y de WhatsApp Business y verifica el número con un código. Al terminar, la app canjea el código por un token, suscribe la app de SuarEx a su cuenta y registra el número en la Cloud API. Sin `META_APP_ID` y `META_ES_CONFIG_ID` el botón no sale y queda **Conectar a mano** (*phone number id*, ID de la cuenta de WhatsApp Business y token permanente de un usuario del sistema).
3. **(agencia o SuarEx)** En **Canales → Plantillas de WhatsApp**, **Enviar a Meta** cada plantilla de la configuración (por defecto `primer_contacto_lead`, `seguimiento_visita`, `recordatorio_visita`, `opinion_visita` y `novedad_inmueble`) y esperar a que salgan como *Aprobada*. Desde ahí también se crean plantillas nuevas y se borran; las aprobadas en Meta que la app no conocía se añaden solas.
4. **(agencia)** Método de pago en su cuenta de Meta para las plantillas fuera de la ventana de 24 h.

## 4 bis. Facebook Messenger e Instagram

Usan la misma app de Meta que WhatsApp (mismo `META_APP_ID`, `WHATSAPP_APP_SECRET` y `WHATSAPP_VERIFY_TOKEN`).

**Una vez, SuarEx en su app de Meta:**
1. Añadir los productos **Messenger** e **Instagram** (API de Instagram «con inicio de sesión de Facebook»).
2. **Webhooks**: en *Page* y en *Instagram*, URL de devolución `https://TU-DOMINIO/webhooks/meta` (también vale la de WhatsApp) con el mismo token de verificación. Suscribir los campos `messages` y `messaging_postbacks`.
3. Pedir en **Revisión de la app** los permisos `pages_show_list`, `pages_manage_metadata`, `pages_messaging`, `pages_read_engagement`, `instagram_basic`, `instagram_manage_messages` y `business_management`, con un vídeo del flujo (conectar en Canales, mensaje que entra, respuesta del asistente). Mientras no estén aprobados solo funciona con cuentas que tengan un rol en la app.
4. Opcional: una configuración de *Inicio de sesión con Facebook para empresas* con esos permisos; su ID va en `META_LOGIN_CONFIG_ID`. Sin ella se piden los permisos directamente.

**Cada agencia:**
1. Página de Facebook y cuenta de Instagram **profesional vinculada a esa página** (en Meta Business Suite) y, en Instagram, *Configuración → Mensajes → Permitir acceso a los mensajes* activado.
2. En **Canales → Facebook e Instagram → Conectar Facebook e Instagram**: entra con quien administra la página y marca la página y su Instagram. Si tiene varias páginas, elige la de la agencia.

Igual que en WhatsApp, Meta solo deja contestar en las 24 h siguientes al último mensaje del cliente; aquí no hay plantillas, así que pasado ese plazo el panel lo indica y hay que contactar por otra vía.

## 5. Prueba antes de abrir

- [ ] Un lead de prueba desde cada portal (o reenviando un email real antiguo) recibe respuesta por email en menos de un minuto.
- [ ] Un WhatsApp al número recibe respuesta, el asistente se presenta como automático y agenda una visita en un hueco real.
- [ ] La visita aparece en la agenda del comercial y le llega el aviso.
- [ ] «Tomar la conversación» y «Devolver al asistente» funcionan.
- [ ] Responder «BAJA» por WhatsApp da de baja al contacto.
- [ ] Un mensaje a la página de Facebook y otro por Instagram aparecen en Conversaciones y el asistente los contesta por el mismo canal.

## Soporte: incidencias hacia SuarEx

- **La agencia** abre una incidencia desde «Ayuda» (arriba a la derecha del panel) o escribiendo `/incidencia lo que pasa` al bot del equipo en Telegram. Elige si es un fallo, una duda o una petición. La app añade sola la pantalla, el navegador, los últimos errores y el estado de WhatsApp, Telegram, buzón y calendarios.
- **SuarEx** las ve todas en `/admin` → «Incidencias» (las que esperan respuesta llevan «te toca»), recibe un email con cada una nueva o cada respuesta de la agencia, y contesta desde ahí. A la agencia le llega la respuesta por email y la ve en «Ayuda». Si la agencia escribe en una resuelta, se reabre.
- **Automáticas**: si falla el buzón, el calendario de un comercial, el token de WhatsApp o el asistente, la app abre una incidencia (una por problema, sin duplicados) y avisa a SuarEx por email. Cuando vuelve a funcionar se cierra sola.
- Los clientes finales nunca llegan aquí: sus quejas van a la agencia.

## Quejas y privacidad de los clientes

- Si un cliente se queja (del trato, de una visita, de un comercial, del piso), el asistente la registra con `registrar_queja`: se disculpa sin culpar a nadie, para la conversación y avisa a la **administración** de la agencia (email y Telegram de los administradores), no al comercial, por si la queja es sobre él.
- Si pide ver, corregir o borrar sus datos, o que no le escriban, la registra con `solicitud_privacidad`, con el **plazo legal de un mes** calculado, y avisa también a la administración.
- Todo queda en la pestaña **Quejas y privacidad** (solo administradores), con el plazo en rojo si quedan 7 días o menos, y en el resumen diario mientras esté sin resolver. Al marcarla como resuelta se puede dejar una nota de cómo se resolvió.
- Responder «BAJA» sigue funcionando como antes: deja de escribirle al momento.
