# Despliegue en el VPS con Coolify

El VPS ya tiene Coolify con su proxy (Traefik) en los puertos 80 y 443. El asistente se añade como un recurso más de Coolify: no toca los otros servicios ni abre puertos nuevos.

Consumo esperado: unos 300 a 500 MB de RAM entre la app y su Postgres (límite de 512 MB cada uno) y menos de 1 GB de disco al principio.

## 1. Antes de empezar

- Un subdominio apuntando a la IP del VPS (registro A), por ejemplo `inmo.tudominio.es`.
- Genera dos secretos en tu PC o en el VPS y guárdalos en tu gestor de contraseñas:
  ```bash
  openssl rand -base64 32   # CLAVE_CIFRADO (si se pierde, hay que reconectar el WhatsApp de cada agencia)
  openssl rand -hex 24      # POSTGRES_PASSWORD
  ```

## 2. Crear el recurso en Coolify

1. **Projects → (tu proyecto) → + New → Docker Compose**, origen **GitHub** (con la GitHub App de Coolify, porque el repositorio es privado), repo `ivangs23/suarex-agente-inmo`, rama `main`, archivo `docker-compose.yml`.
2. En el servicio **app**: dominio `https://inmo.tudominio.es:3000` (Coolify publica el puerto 3000 del contenedor en ese dominio con HTTPS).
3. **Environment Variables**:

   | Variable | Valor |
   |---|---|
   | `ANTHROPIC_API_KEY` | tu clave de la consola de Anthropic |
   | `URL_BASE` | `https://inmo.tudominio.es` |
   | `CLAVE_CIFRADO` | la del paso 1 |
   | `POSTGRES_PASSWORD` | la del paso 1 |
   | `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD` | tu usuario (solo se usa en el primer arranque; luego puedes borrarlas) |
   | `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` | de la app de Meta (ver la guía de alta) |
   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | del proveedor de envío |
   | `EMAIL_DOMINIO_ENTRANTE` | opcional |

4. **Deploy**. Cuando acabe, `https://inmo.tudominio.es/salud` debe responder `{"ok":true}` y `https://inmo.tudominio.es/entrar` mostrar la entrada.

## 2b. Alternativa: sin pasar por la interfaz de Coolify (la que está en uso)

El piloto está desplegado así, en `/opt/suarex-inmo` del VPS, como proyecto de Docker `suarex-inmo`:

- El código es una copia de `main` (sin credenciales de GitHub en el servidor).
- `.env` con permisos 600, generado en el servidor, con las mismas variables de la tabla de arriba y además `DOMINIO`.
- `docker-compose.vps.yml` añade las etiquetas para que el Traefik de Coolify lo publique con HTTPS.

Para actualizar desde el PC (PowerShell, con el alias `suarex-vps-root` de `~/.ssh/config`):

```powershell
cd C:\Users\Nitropc\Documents\suarex-agente-inmo
git fetch origin
git archive -o $env:TEMP\suarex-inmo.tar origin/main
scp $env:TEMP\suarex-inmo.tar suarex-vps-root:/opt/suarex-inmo/
ssh suarex-vps-root "cd /opt/suarex-inmo && tar -xf suarex-inmo.tar && rm suarex-inmo.tar && docker compose -p suarex-inmo -f docker-compose.yml -f docker-compose.vps.yml up -d --build"
```

Para cambiar de dominio: registro A al VPS, y en `.env` cambiar `DOMINIO` y `URL_BASE`; luego el mismo `up -d`.

## 3. Copias de seguridad

El servicio `copias` hace un `pg_dump` comprimido cada noche en el volumen `copias` y guarda 14 días. Para sacar una copia del servidor:

```bash
docker ps --format '{{.Names}}' | grep copias          # nombre del contenedor
docker cp <contenedor>:/copias ./copias-suarex
```

Para restaurar en una base vacía: `gunzip -c suarex-AAAA-MM-DD.sql.gz | docker exec -i <contenedor-db> psql -U suarex suarex`.

Recomendado: llevarse esas copias fuera del VPS (por ejemplo, con un cron que las suba a un almacenamiento externo).

## 4. Actualizar

Merge a `main` y **Redeploy** en Coolify (o activa el despliegue automático con cada push). El esquema de la base de datos se actualiza solo al arrancar.
