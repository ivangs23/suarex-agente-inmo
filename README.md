# Asistente de leads para inmobiliarias (demo)

Demo de SuarEx Soluciones Digitales. Un agente de IA que atiende los contactos de una inmobiliaria por WhatsApp y email en segundos, los cualifica, agenda la visita en la agenda del comercial y le deja un resumen.

La demo usa una inmobiliaria ficticia de Valencia (*Inmobiliaria Brisa Mediterránea*) con 8 inmuebles y 2 comerciales. Trae un panel web que simula WhatsApp y el email de los portales, así que se puede enseñar sin conectar nada real.

## Qué hace

1. **Entra un lead.** Por el email de aviso de un portal (Idealista, Fotocasa…), por email directo o por WhatsApp.
2. **Responde en segundos** con los datos reales del inmueble. Si el lead vino de un portal y dejó teléfono, le abre también un WhatsApp con una plantilla aprobada para seguir por ahí.
3. **Cualifica** sin interrogar: compra o alquiler, presupuesto, financiación y plazo. Puntúa al contacto como caliente, templado o frío.
4. **Agenda la visita** en un hueco real del comercial del inmueble (horario de la agencia, antelación mínima, sin solapes). Nunca se inventa una hora.
5. **Avisa al comercial** con un resumen y manda cada evento a un webhook (CRM, Zapier, Make o n8n).
6. **Hace seguimiento** si el contacto deja de contestar (4 h, 24 h y 72 h por defecto). En WhatsApp, fuera de la ventana de 24 h usa una plantilla aprobada.
7. **Pasa a una persona** si piden hablar con alguien, quieren negociar, hay una queja o es un propietario que quiere vender (captación). Desde ese momento el agente se calla hasta que el comercial lo devuelve.

Si un inmueble está reservado, propone alternativas de la cartera. Si escriben varios mensajes seguidos, espera unos segundos y responde a todos juntos.

## Arrancarlo

Necesitas Node 22 o superior y una clave de la API de Anthropic.

```bash
npm install
cp .env.example .env     # y pon tu ANTHROPIC_API_KEY
npm run dev              # http://localhost:3000
```

Si no quieres usar clave en el `.env`, `ant auth login` también vale.

## Guion para el vídeo demo (3 minutos)

1. Pulsa **Llega un lead de portal**, escenario *Compra con prisa (Ruzafa)*. Se ve al asistente «escribiendo» y en unos segundos sale el email de respuesta y el WhatsApp de primer contacto. Señala la métrica de *1ª respuesta media*.
2. Contesta como el cliente por WhatsApp: «Es para vivir, tengo hipoteca preaprobada hasta 300.000 y querría mudarme en 1-2 meses». El asistente propone horas reales.
3. Elige una hora. Aparece la visita en la agenda del comercial y el resumen en *Avisos*. La ficha queda cualificada y marcada como caliente.
4. Escenario *Piso reservado*: propone alternativas parecidas.
5. Escenario *Propietario que quiere vender*: pasa a una persona y salta un aviso de captación.
6. Pulsa **Seguimientos ahora** para enseñar el seguimiento automático sin esperar 4 horas.

Para enseñarlo con los inmuebles de un cliente en la llamada de venta, cambia `data/inmuebles.json` y `config/agencia.json` y reinicia.

## Cómo está hecho

| Archivo | Qué hace |
|---|---|
| `src/agente.ts` | Bucle del agente con la API de Claude (Messages API + herramientas). El historial solo se añade al final, nunca se reescribe. |
| `src/prompt.ts` | Prompt de sistema generado desde la configuración. No lleva la fecha, para aprovechar la caché de prompts. |
| `src/herramientas.ts` | Herramientas del agente: buscar y ver inmuebles, guardar datos del lead, ver huecos, agendar, avisar y pasar a persona. Valida cada entrada. |
| `src/calendario.ts` | Huecos libres por comercial según horario, antelación y visitas ya agendadas. |
| `src/motor.ts` | Entrada de mensajes, cola por contacto, agrupado, envíos, seguimientos y paso a persona. |
| `src/canales.ts` | WhatsApp Cloud API, email por SMTP y webhook del CRM. Sin credenciales no envía nada fuera. |
| `src/portal.ts` | Lectura del email de aviso de los portales. |
| `src/app.ts` | API, webhooks y simulador. |
| `public/index.html` | Panel de la demo. |
| `config/agencia.json` | Todo lo de cada cliente: nombre, tono, horarios, comerciales, preguntas, seguimientos, plantillas y cuándo pasar a persona. |

Cada cliente nuevo es configuración (`config/` y `data/`), no desarrollo.

Modelo por defecto: `claude-opus-5-5` con esfuerzo bajo, que va rápido para chat. Se cambia con `CLAUDE_MODEL` y `CLAUDE_EFFORT`. Las peticiones llevan caché de prompts y el respaldo automático del servidor si el modelo rechaza una respuesta. Si aun así no responde, el contacto pasa a una persona con un aviso.

Se usa la Messages API con el bucle en tu servidor (no Managed Agents) porque cada mensaje es un turno corto que tiene que responder en segundos, y así controlas tú el paso a persona y los datos.

## Tests

```bash
npm test         # 15 tests: calendario, portales, webhook de WhatsApp y flujos completos con un modelo simulado
npm run typecheck
```

## Pasarlo a un cliente real

### WhatsApp (Cloud API de Meta)

1. Cuenta de Meta Business del cliente verificada y un número que no esté en la app normal de WhatsApp.
2. App en developers.facebook.com con el producto WhatsApp. Copia el token permanente (usuario del sistema), el `phone number id` y el secreto de la app a `.env`.
3. Webhook: `https://TU-DOMINIO/webhooks/whatsapp`, con el mismo `WHATSAPP_VERIFY_TOKEN`, suscrito a `messages`.
4. Plantillas: da de alta en Meta las de `config/agencia.json` (`primer_contacto_lead` y `seguimiento_visita`) con el mismo texto y parámetros, y espera a que las aprueben.

**Política de Meta.** Desde el 15 de enero de 2026 Meta no permite chatbots de IA de uso general en la API de WhatsApp Business. Sí permite asistentes de un negocio concreto, como este. Por eso el prompt limita al asistente a los inmuebles y las visitas de la agencia y le hace presentarse como asistente automático. No lo amplíes a temas generales.

**Coste.** Las respuestas dentro de las 24 h siguientes a un mensaje del cliente no se cobran. Las plantillas que se envían fuera de esa ventana sí, según su categoría y la tabla de precios de Meta para España.

### Email

- **Entrada.** Reenvía los avisos de los portales y el buzón de contacto a un proveedor de email entrante (Postmark, Mailgun, CloudMailin…) que haga `POST /webhooks/email` con `{from, fromName, subject, text}` y la cabecera `x-webhook-token`. Si su formato es otro, se adapta en `src/app.ts`.
- **Portales.** `src/portal.ts` lee un formato genérico «Clave: valor». Con cada cliente, guarda 2 o 3 emails reales de cada portal que use y ajusta el lector.
- **Salida.** SMTP en `.env`, desde un dominio del cliente con SPF, DKIM y DMARC.

### CRM

`CRM_WEBHOOK_URL` recibe un POST por cada visita agendada, aviso, paso a persona y mensaje enviado. Con Zapier, Make o n8n se lleva a cualquier CRM. Si el CRM inmobiliario del cliente tiene API, se puede escribir el conector directo.

### Producción

- Guardado: `data/db.json` vale para la demo y para un piloto pequeño. Para varios clientes, pásalo a Postgres (por ejemplo, Supabase).
- Calendario: la agenda vive en la app. El siguiente paso natural es sincronizarla con Google Calendar u Outlook de cada comercial.
- Publicación: cualquier servidor con Node (un VPS pequeño basta). Si publicas la demo, pon `DEMO_PASSWORD`.
- Seguridad: pon siempre `WHATSAPP_APP_SECRET` y `EMAIL_WEBHOOK_TOKEN` en producción.

## Legal (revisar con un asesor antes del primer cliente)

- **Transparencia de IA.** El asistente dice que es automático en el primer mensaje y siempre que se lo pregunten.
- **RGPD.** Tú eres encargado del tratamiento de los datos de los leads de la inmobiliaria: hace falta un contrato de encargo. El primer mensaje enlaza la política de privacidad del cliente.
- **WhatsApp.** Escribir primero a alguien que dejó su teléfono en un portal requiere su consentimiento para recibir WhatsApp. Si no está claro, desactiva `primerContactoTrasLeadDePortal` y deja que el cliente escriba primero. Responder «BAJA» da de baja al contacto.
