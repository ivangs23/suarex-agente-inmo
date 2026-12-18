# Contrato de encargo del tratamiento (art. 28 RGPD)

> Plantilla. Revísala con un asesor antes de firmarla con el primer cliente. Rellena lo que va entre corchetes.

En [lugar], a [fecha].

**De una parte**, [RAZÓN SOCIAL DE LA AGENCIA], con NIF [NIF] y domicilio en [DIRECCIÓN], representada por [NOMBRE Y CARGO] (en adelante, el **Responsable**).

**De otra parte**, [TITULAR DE SUAREX], con NIF [NIF], domicilio en [DIRECCIÓN] y email [EMAIL], que actúa con el nombre comercial SuarEx Soluciones Digitales (en adelante, el **Encargado**).

Ambas partes acuerdan lo siguiente.

## 1. Objeto

El Encargado presta al Responsable el servicio de asistente automático de atención de contactos inmobiliarios (la **Plataforma**). Con él, el Encargado trata datos personales por cuenta del Responsable para:

- recibir y responder las consultas que llegan por los portales inmobiliarios, el email, WhatsApp y Telegram;
- cualificar la consulta y agendar visitas en el calendario de los comerciales;
- avisar al equipo del Responsable y enviar recordatorios y seguimientos de la consulta.

## 2. Datos y personas afectadas

- **Interesados:** personas que contactan con el Responsable por un inmueble (compradores, inquilinos y propietarios), y los empleados del Responsable que usan la Plataforma.
- **Datos:** identificativos y de contacto (nombre, teléfono, email, identificador de mensajería), contenido de los mensajes, preferencias y datos económicos declarados por el interesado (presupuesto, financiación, plazos) y citas.
- **WhatsApp compartido:** si el Responsable conecta el mismo número que usa en la app WhatsApp Business, el Encargado guarda solo el número y el nombre de los contactos de su agenda y cómo los ha clasificado (personal o cliente), para no contestar a los personales. Los mensajes de los contactos personales no se guardan. Cuando escribe un número que no está en la agenda, un modelo de IA lee su primer mensaje para saber si trata de inmuebles; si no, el número y sus mensajes se guardan aparte durante un máximo de 7 días para que el Responsable decida si es un cliente, y después se borran. Lo que el Responsable escribe a sus clientes desde la app del móvil se guarda en la conversación del cliente.
- No se tratan categorías especiales de datos. Si un interesado las comparte por iniciativa propia, el Encargado no las usa para ninguna finalidad.

## 3. Duración

Mientras dure el contrato de servicio. Al terminar, el Encargado entrega al Responsable una exportación de sus datos si la pide en los 30 días siguientes, y después los suprime, incluidas las copias de seguridad, en un máximo de 30 días más. Solo los conserva bloqueados si una ley lo exige.

## 4. Obligaciones del Encargado

El Encargado se compromete a:

1. Tratar los datos solo siguiendo las instrucciones documentadas del Responsable: este contrato y la configuración que el Responsable hace en la Plataforma (textos, plazos de conservación y canales). Si una instrucción le parece contraria a la normativa, avisará al Responsable.
2. No usar los datos para fines propios ni cederlos, salvo a los subencargados del apartado 6.
3. Garantizar que quien acceda a los datos se haya comprometido a la confidencialidad.
4. Aplicar las medidas de seguridad del apartado 5.
5. Ayudar al Responsable a atender los derechos de los interesados. La Plataforma permite borrar un contacto y todos sus datos, y respeta la baja con «BAJA». Si el Encargado recibe una solicitud directamente, se la reenvía al Responsable en un máximo de 5 días hábiles.
6. Notificar al Responsable cualquier violación de seguridad que afecte a sus datos sin dilación indebida y, en todo caso, en un máximo de 48 horas desde que la conozca, con la información disponible para que pueda notificarla a la AEPD si procede.
7. Ayudar al Responsable con las evaluaciones de impacto y consultas previas, si fueran necesarias.
8. Poner a disposición del Responsable la información necesaria para demostrar que cumple, y permitir auditorías razonables con un preaviso de 30 días.
9. Llevar el registro de actividades de tratamiento como encargado (art. 30.2 RGPD).

## 5. Medidas de seguridad

- Comunicaciones cifradas (HTTPS/TLS).
- Credenciales de los canales (tokens de WhatsApp y Telegram) cifradas en la base de datos con AES-256-GCM.
- Acceso a la Plataforma con usuario y contraseña personal, roles separados (administrador y comercial) y aislamiento de los datos de cada cliente.
- Copias de seguridad diarias de la base de datos, conservadas 14 días.
- Borrado automático de los contactos que superan el plazo de conservación configurado por el Responsable (12 meses por defecto).
- Acceso al servidor limitado al Encargado, con clave SSH.

## 6. Subencargados

El Responsable autoriza al Encargado a usar estos subencargados:

| Subencargado | Servicio | Ubicación y garantías |
|---|---|---|
| Anthropic, PBC | Modelo de IA que redacta las respuestas. No entrena con los datos de la API. | EE. UU. Cláusulas contractuales tipo (art. 46 RGPD). |
| Hostinger International Ltd. | Servidor y base de datos | UE ([confirmar la región del servidor]) |
| Sendinblue SAS (Brevo) | Envío de emails | Francia (UE) |
| Meta Platforms Ireland Ltd. | WhatsApp Business, si se activa | Irlanda (UE) |
| Telegram | Mensajería, si se activa | Telegram actúa como responsable de su servicio |

El Encargado avisará al Responsable con 15 días de antelación antes de añadir o cambiar un subencargado. El Responsable podrá oponerse y, si no hay acuerdo, resolver el contrato. El Encargado impondrá a cada subencargado las mismas obligaciones de protección de datos.

## 7. Obligaciones del Responsable

- Informar a los interesados. La Plataforma genera la política de privacidad del Responsable con los datos que este introduce, y el asistente la enlaza en su primer mensaje.
- Asegurarse de que tiene base legal para el tratamiento y de que los textos y plantillas que configura son correctos.
- Configurar el plazo de conservación y atender los derechos de los interesados.

## 8. Responsabilidad

Cada parte responde de los daños que cause por incumplir este contrato o la normativa, en los términos del art. 82 RGPD.

Y en prueba de conformidad, firman por duplicado.

| El Responsable | El Encargado |
|---|---|
| [firma] | [firma] |
