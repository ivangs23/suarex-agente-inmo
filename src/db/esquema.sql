-- Esquema multitenant: cada tabla de negocio lleva agencia_id y toda consulta filtra por ella.

create table if not exists agencias (
  id uuid primary key,
  slug text not null unique,
  nombre text not null,
  config jsonb not null,
  modo_demo boolean not null default false,
  activa boolean not null default true,
  email_token text not null unique,
  whatsapp_phone_number_id text unique,
  whatsapp_credenciales text, -- JSON cifrado: { token, appSecret? }
  creada_en timestamptz not null default now()
);

create table if not exists comerciales (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  nombre text not null,
  email text not null default '',
  telefono text not null default '',
  zonas jsonb not null default '[]',
  activo boolean not null default true
);
create index if not exists comerciales_agencia on comerciales(agencia_id);

create table if not exists usuarios (
  id uuid primary key,
  agencia_id uuid references agencias(id) on delete cascade, -- null = superadmin de SuarEx
  email text not null unique,
  nombre text not null,
  hash text not null,
  rol text not null check (rol in ('superadmin', 'admin', 'comercial')),
  comercial_id uuid references comerciales(id) on delete set null,
  creado_en timestamptz not null default now()
);

create table if not exists sesiones (
  id text primary key, -- hash del token de la cookie
  usuario_id uuid not null references usuarios(id) on delete cascade,
  expira timestamptz not null
);

create table if not exists inmuebles (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  ref text not null,
  datos jsonb not null,
  actualizado_en timestamptz not null default now(),
  unique (agencia_id, ref)
);

create table if not exists leads (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  nombre text,
  telefono text,
  telefono_norm text,
  email text,
  canal text not null,
  origen text not null,
  inmueble_ref text,
  estado text not null default 'nuevo',
  temperatura text,
  cualificacion jsonb not null default '{}',
  notas text,
  comercial_id uuid references comerciales(id) on delete set null,
  asunto_email text,
  seguimientos_enviados int not null default 0,
  creado_en timestamptz not null,
  primera_respuesta_en timestamptz,
  ultimo_mensaje_lead_en timestamptz,
  ultimo_mensaje_agente_en timestamptz,
  historial jsonb not null default '[]'
);
create index if not exists leads_agencia on leads(agencia_id, creado_en desc);
create index if not exists leads_telefono on leads(agencia_id, telefono_norm);
create index if not exists leads_email on leads(agencia_id, lower(email));

create table if not exists mensajes (
  id uuid primary key,
  seq bigserial, -- orden de llegada (varios mensajes pueden compartir marca de tiempo)
  agencia_id uuid not null references agencias(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  de text not null,
  canal text not null,
  texto text not null,
  asunto text,
  plantilla text,
  en timestamptz not null
);
create index if not exists mensajes_lead on mensajes(lead_id, seq);

create table if not exists visitas (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  ref text not null,
  comercial_id uuid not null references comerciales(id) on delete cascade,
  inicio timestamptz not null,
  fin timestamptz not null,
  estado text not null default 'agendada',
  creada_en timestamptz not null
);
create index if not exists visitas_agencia on visitas(agencia_id, inicio);

create table if not exists avisos (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  comercial_id uuid references comerciales(id) on delete set null,
  tipo text not null,
  urgencia text not null,
  texto text not null,
  en timestamptz not null
);
create index if not exists avisos_agencia on avisos(agencia_id, en desc);

-- Calendario de cada comercial (URL secreta para suscribirse desde Google Calendar u Outlook)
alter table comerciales add column if not exists calendario_token text;
create unique index if not exists comerciales_calendario on comerciales(calendario_token);

-- Recordatorio al cliente antes de la visita (se envía una sola vez)
alter table visitas add column if not exists recordatorio_en timestamptz;

-- Telegram: cada agencia conecta su propio bot (token cifrado) y recibe en /webhooks/telegram/<secreto>
alter table agencias add column if not exists telegram_credenciales text;
alter table agencias add column if not exists telegram_secreto text;
alter table agencias add column if not exists telegram_bot text;
create unique index if not exists agencias_telegram_secreto on agencias(telegram_secreto);
alter table leads add column if not exists telegram_chat_id text;
create index if not exists leads_telegram on leads(agencia_id, telegram_chat_id);

-- Resumen diario: último día (local de la agencia) en que se envió
alter table agencias add column if not exists resumen_enviado text;

-- Asistente interno por Telegram: cada usuario del panel puede vincular su chat con el bot de la agencia
alter table usuarios add column if not exists telegram_chat_id text;
alter table usuarios add column if not exists telegram_codigo text;
alter table usuarios add column if not exists telegram_codigo_hasta timestamptz;
create table if not exists chat_interno (
  usuario_id uuid primary key references usuarios(id) on delete cascade,
  turno integer not null default 0,
  historial jsonb not null default '[]',
  borradores jsonb not null default '[]',
  actualizado_en timestamptz not null default now()
);

-- Reparto entre comerciales: cuándo se asignó el contacto (para repartir por turnos)
alter table leads add column if not exists asignado_en timestamptz;
-- Operaciones cerradas, con quién captó el piso y quién lo vendió o alquiló (comisiones)
create table if not exists operaciones (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  ref text not null,
  tipo text not null check (tipo in ('venta', 'alquiler')),
  lead_id uuid references leads(id) on delete set null,
  captador_id uuid references comerciales(id) on delete set null,
  vendedor_id uuid references comerciales(id) on delete set null,
  precio numeric,
  fecha date not null,
  notas text,
  creada_en timestamptz not null default now()
);
create index if not exists operaciones_agencia_fecha on operaciones(agencia_id, fecha);

-- Buzón de la agencia por IMAP (credenciales cifradas; la posición evita leer dos veces)
alter table agencias add column if not exists buzon_credenciales text;
alter table agencias add column if not exists buzon_usuario text;
alter table agencias add column if not exists buzon_posicion jsonb;
alter table agencias add column if not exists buzon_revisado timestamptz;
alter table agencias add column if not exists buzon_error text;

-- Calendario externo de cada comercial (dirección secreta iCal, cifrada) y sus franjas ocupadas
alter table comerciales add column if not exists calendario_url text;
alter table comerciales add column if not exists calendario_ocupado jsonb;
alter table comerciales add column if not exists calendario_revisado timestamptz;
alter table comerciales add column if not exists calendario_error text;

-- Incidencias de las agencias hacia SuarEx (soporte), con su hilo de mensajes
create table if not exists incidencias (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  tipo text not null check (tipo in ('fallo', 'duda', 'peticion', 'automatica')),
  titulo text not null,
  estado text not null default 'abierta' check (estado in ('abierta', 'en_curso', 'resuelta')),
  autor_id uuid references usuarios(id) on delete set null,
  autor text,
  contexto jsonb not null default '{}'::jsonb,
  clave text,
  creada_en timestamptz not null,
  actualizada_en timestamptz not null
);
create index if not exists incidencias_agencia on incidencias(agencia_id, actualizada_en desc);
create table if not exists incidencia_mensajes (
  id uuid primary key,
  incidencia_id uuid not null references incidencias(id) on delete cascade,
  de text not null check (de in ('agencia', 'suarex', 'sistema')),
  autor text,
  texto text not null,
  en timestamptz not null,
  n bigserial
);
create index if not exists incidencia_mensajes_inc on incidencia_mensajes(incidencia_id, en);

-- Quejas y peticiones de privacidad de los clientes finales hacia la agencia
create table if not exists solicitudes (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  lead_id uuid references leads(id) on delete set null,
  cliente text,
  tipo text not null check (tipo in ('queja', 'privacidad')),
  categoria text not null,
  texto text not null,
  sobre_comercial_id uuid references comerciales(id) on delete set null,
  estado text not null default 'abierta' check (estado in ('abierta', 'resuelta')),
  plazo date,
  nota text,
  creada_en timestamptz not null,
  resuelta_en timestamptz
);
create index if not exists solicitudes_agencia on solicitudes(agencia_id, estado, creada_en desc);

-- Perfil de cada usuario del panel: foto y datos de contacto
alter table usuarios add column if not exists telefono text;
alter table usuarios add column if not exists cargo text;
alter table usuarios add column if not exists foto bytea;
alter table usuarios add column if not exists foto_tipo text;
alter table usuarios add column if not exists foto_version integer not null default 0;

-- Notas del equipo en la ficha de cada contacto (las escribe una persona, no el asistente)
create table if not exists notas_lead (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  autor_id uuid references usuarios(id) on delete set null,
  autor text not null,
  texto text not null,
  en timestamptz not null
);
create index if not exists notas_lead_lead on notas_lead(agencia_id, lead_id, en);

-- Cómo fue la visita, según el comercial: hecha o el cliente no vino (null = sin marcar)
alter table visitas add column if not exists resultado text;

-- Enlaces de un solo uso para poner contraseña: recuperarla o la primera vez (invitación)
create table if not exists enlaces_contrasena (
  id text primary key, -- hash del token del enlace
  usuario_id uuid not null references usuarios(id) on delete cascade,
  motivo text not null check (motivo in ('recuperar', 'invitacion')),
  expira timestamptz not null
);

-- Fotos de cada inmueble. Se sirven en /fotos/<id>.jpg sin sesión para que WhatsApp y Telegram las descarguen.
create table if not exists fotos_inmueble (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  ref text not null,
  orden integer not null default 0,
  tipo text not null,
  datos bytea not null,
  creada_en timestamptz not null
);
create index if not exists fotos_inmueble_ref on fotos_inmueble(agencia_id, ref, orden);

-- Fotos u otros adjuntos que salen en un mensaje (lista de { tipo, id })
alter table mensajes add column if not exists adjuntos jsonb;

-- Cruce de la cartera con lo que buscan los contactos: un piso nuevo, que baja de precio o
-- que vuelve a estar libre se propone a quien le encaja. El equipo decide si se envía.
create table if not exists propuestas_cruce (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  ref text not null,
  motivo text not null check (motivo in ('nuevo', 'bajada', 'disponible', 'manual')),
  puntos integer not null,
  razones jsonb not null default '[]',
  precio numeric,
  estado text not null default 'pendiente' check (estado in ('pendiente', 'enviada', 'descartada')),
  creada_en timestamptz not null,
  resuelta_en timestamptz,
  resuelta_por text,
  unique (agencia_id, lead_id, ref, motivo, precio)
);
create index if not exists propuestas_cruce_agencia on propuestas_cruce(agencia_id, estado, creada_en desc);

-- Mensajes de WhatsApp salientes: el id que da Meta, para saber si luego no se entregó
alter table mensajes add column if not exists id_externo text;
alter table mensajes add column if not exists error text;
create index if not exists mensajes_id_externo on mensajes(id_externo) where id_externo is not null;

-- Mensajes entrantes ya procesados: Meta y Telegram reintentan y a veces repiten el mismo
create table if not exists entrantes_vistos (
  clave text primary key,
  en timestamptz not null
);

-- Fotos y documentos que manda el cliente (DNI, nóminas, capturas). Solo los ve el equipo con
-- sesión; se borran con el contacto.
create table if not exists archivos_lead (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  tipo text not null,
  nombre text,
  datos bytea not null,
  en timestamptz not null
);
create index if not exists archivos_lead_lead on archivos_lead(lead_id);

-- Después de la visita: el asistente pregunta qué le pareció y guarda la respuesta
alter table visitas add column if not exists opinion_pedida_en timestamptz;
alter table visitas add column if not exists opinion text;
alter table visitas add column if not exists interes text;

-- Contacto del chat de prueba del asistente (Configuración): no sale en listas ni se le escribe
alter table leads add column if not exists prueba boolean not null default false;

-- Consumo del modelo por agencia, mes y modelo (panel de SuarEx)
create table if not exists consumo_ia (
  agencia_id uuid not null references agencias(id) on delete cascade,
  mes text not null, -- AAAA-MM
  modelo text not null,
  llamadas integer not null default 0,
  entrada bigint not null default 0,
  salida bigint not null default 0,
  cache_lectura bigint not null default 0,
  cache_escritura bigint not null default 0,
  primary key (agencia_id, mes, modelo)
);

-- Búsquedas guardadas de cada contacto (lo que busca: operación, tipo, precio, dormitorios y zonas)
alter table leads add column if not exists busquedas jsonb not null default '[]';

-- Plan contratado (Esencial, Asistente o Agencia) y plazo de pago. La app no cobra: solo guarda
-- el plan y activa o limita funciones según src/planes.ts. Las agencias que ya existían quedan en
-- «agencia» para que nadie pierda funciones al desplegar. plan_hasta: hasta cuándo está pagado (opcional).
alter table agencias add column if not exists plan text not null default 'agencia' check (plan in ('esencial', 'asistente', 'agencia'));
alter table agencias add column if not exists plazo text not null default 'mensual' check (plazo in ('mensual', 'anual', 'bianual'));
alter table agencias add column if not exists plan_desde timestamptz not null default now();
alter table agencias add column if not exists plan_hasta date;

-- Plan Esencial: el asistente no contesta solo; deja aquí la respuesta sugerida para que una persona
-- la revise y la envíe. Se borra al enviar cualquier respuesta del equipo.
alter table leads add column if not exists borrador text;
alter table leads add column if not exists borrador_en timestamptz;

-- Seguridad del panel de SuarEx (superadmin): verificación en dos pasos (TOTP), códigos de
-- recuperación y registro de lo que pasa en el panel. El secreto va cifrado como los tokens.
alter table usuarios add column if not exists totp_secreto text;
alter table usuarios add column if not exists totp_activo boolean not null default false;
alter table usuarios add column if not exists totp_ultimo_paso bigint not null default 0;
alter table usuarios add column if not exists codigos_recuperacion jsonb not null default '[]';
-- La sesión sabe si se abrió con el segundo paso: sin él, un superadmin no tiene permisos de SuarEx
alter table sesiones add column if not exists dos_pasos boolean not null default false;
alter table sesiones add column if not exists ip text;
alter table sesiones add column if not exists creada_en timestamptz not null default now();

create table if not exists registro_seguridad (
  id bigserial primary key,
  en timestamptz not null default now(),
  usuario_id uuid references usuarios(id) on delete set null,
  email text,
  accion text not null,
  detalle jsonb not null default '{}',
  ip text,
  navegador text
);
create index if not exists registro_seguridad_en on registro_seguridad(en desc);

-- Facebook Messenger e Instagram: cada agencia conecta su página de Facebook (y la cuenta de
-- Instagram profesional vinculada a ella) con la app de Meta de SuarEx. El token de la página va cifrado.
alter table agencias add column if not exists meta_pagina_id text;
alter table agencias add column if not exists meta_pagina_nombre text;
alter table agencias add column if not exists meta_pagina_credenciales text;
alter table agencias add column if not exists instagram_id text;
alter table agencias add column if not exists instagram_usuario text;
create unique index if not exists agencias_meta_pagina on agencias(meta_pagina_id);
create unique index if not exists agencias_instagram on agencias(instagram_id);
-- Id del contacto en la página (PSID) o en la cuenta de Instagram (IGSID)
alter table leads add column if not exists messenger_id text;
alter table leads add column if not exists instagram_id text;
create index if not exists leads_messenger on leads(agencia_id, messenger_id);
create index if not exists leads_instagram on leads(agencia_id, instagram_id);

-- WhatsApp: «independiente» = número solo para el asistente; «compartido» = el mismo número que la
-- agencia sigue usando en la app WhatsApp Business del móvil (coexistencia de Meta).
alter table agencias add column if not exists whatsapp_modo text not null default 'independiente' check (whatsapp_modo in ('independiente', 'compartido'));

-- Agenda del WhatsApp compartido. personal: familia y amigos, el asistente no les contesta y sus
-- mensajes no se guardan; pendiente: llegó de la agenda del móvil y la agencia aún no lo ha
-- clasificado (tampoco se le contesta); cliente: la agencia dice que es cliente. Solo número y nombre.
create table if not exists contactos_whatsapp (
  agencia_id uuid not null references agencias(id) on delete cascade,
  telefono_norm text not null,
  nombre text,
  estado text not null check (estado in ('personal', 'pendiente', 'cliente')),
  origen text not null check (origen in ('agenda', 'manual', 'conversacion')),
  creado_en timestamptz not null default now(),
  primary key (agencia_id, telefono_norm)
);

-- Ficha única de cliente: la misma persona que escribe por varios canales (WhatsApp, email, Telegram,
-- Messenger, Instagram) queda en una sola ficha. Al unir, la ficha absorbida se borra, pero se guarda
-- aquí entera (y qué filas se movieron y qué datos se rellenaron) para poder separarla si fue un error.
create table if not exists uniones (
  id uuid primary key,
  agencia_id uuid not null references agencias(id) on delete cascade,
  principal_id uuid not null references leads(id) on delete cascade,
  absorbido_id uuid not null,
  motivo text not null check (motivo in ('telefono', 'email', 'manual')),
  quien text,
  ficha jsonb not null, -- la fila completa del contacto absorbido
  antes jsonb not null default '{}', -- columnas de la principal que cambiaron, con su valor anterior
  despues jsonb not null default '{}', -- y el valor que se les puso
  historial_principal jsonb, -- historial del asistente de la principal, si se sustituyó por el de la absorbida
  canales jsonb not null default '[]', -- canales que solo tenía la absorbida
  movidos jsonb not null default '{}', -- ids de mensajes, visitas, notas… que se pasaron a la principal
  en timestamptz not null,
  separada_en timestamptz
);
create index if not exists uniones_principal on uniones(agencia_id, principal_id);
create index if not exists uniones_absorbido on uniones(agencia_id, absorbido_id);
-- Parejas que alguien del equipo ha dicho que no son la misma persona (o que se separaron):
-- no se vuelven a unir solas ni se proponen como posible duplicado. a < b.
create table if not exists leads_distintos (
  agencia_id uuid not null references agencias(id) on delete cascade,
  a uuid not null references leads(id) on delete cascade,
  b uuid not null references leads(id) on delete cascade,
  en timestamptz not null default now(),
  primary key (agencia_id, a, b)
);

-- WhatsApp compartido: si el dueño contesta desde la app del móvil, el asistente no contesta a ese
-- contacto hasta el final del día (hora de la agencia).
alter table leads add column if not exists pausa_hasta timestamptz;

-- WhatsApp compartido: números desconocidos cuyo primer mensaje no va de inmuebles (lo decide la IA)
-- o a los que el dueño contestó desde el móvil. No entran en el CRM ni se les contesta hasta que la
-- agencia diga si es cliente o personal. Se borran solos a los 7 días.
create table if not exists whatsapp_por_revisar (
  agencia_id uuid not null references agencias(id) on delete cascade,
  telefono_norm text not null,
  nombre text,
  mensajes jsonb not null default '[]', -- [{ texto, en }], como mucho los 20 primeros
  motivo text not null check (motivo in ('personal', 'contestado')),
  en timestamptz not null,
  primary key (agencia_id, telefono_norm)
);
