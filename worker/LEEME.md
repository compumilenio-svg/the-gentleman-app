# The Gentleman en Cloudflare

App de barberías con su propio login (teléfono y clave) y datos en Cloudflare. No necesita cuenta de Claude.

## Qué hay aquí
- `src/index.js`: el servidor (Worker) y la base de datos (Durable Object con SQLite, se crea sola al desplegar).
- `app/app.html`: las pantallas de la app (la misma app de la versión en Claude).
- `shim/shim.js`: el puente que conecta las pantallas con el servidor y muestra la pantalla de ingreso.
- `public/`: lo que se publica (se arma con `python3 build.py`).

## Publicarla (una sola vez)
1. Entra a https://dash.cloudflare.com con la misma cuenta de Hito Whymper.
2. Ve a **Workers y Pages** → **Crear** → **Importar un repositorio**. Conecta GitHub si te lo pide y elige `the-gentleman-app`.
3. En la configuración:
   - Nombre del proyecto: `the-gentleman`
   - Directorio raíz (Root directory): `worker`
   - Comando de despliegue: `npx wrangler deploy` (viene por defecto)
4. Toca **Desplegar**. En uno o dos minutos queda en `https://the-gentleman.<tu-subdominio>.workers.dev`.
5. Abre ese enlace y toca **Crear cuenta** con tu teléfono. **La primera cuenta creada es la del administrador.** Hazlo apenas despliegues, o pon tu teléfono en `ADMIN_TELEFONOS` antes de desplegar.

Después de esto, cada cambio que se suba a la rama `main` se publica solo.

## Administrador
- La primera cuenta creada administra la app (precio del plan, extender planes, cambiar claves olvidadas).
- Para fijar administradores por teléfono, pon sus números en `ADMIN_TELEFONOS` dentro de `wrangler.toml` (separados por coma).

## Probar en tu computadora
```
cd worker
npm install
python3 build.py
npx wrangler dev
```
Abre http://localhost:8787

## Seguridad y privacidad
Ver `SEGURIDAD.md`. Antes de vender a un negocio nuevo, completa los datos resaltados en `public/privacidad.html`.

## Permisos (los aplica el servidor)
- Dueño: todo lo de su barbería. Solo él ve los códigos del equipo.
- Barbero: agenda, clientes y cobros; no puede tocar servicios, caja ni plan.
- Cliente: ve servicios, barberos y horarios libres (sin datos de otros clientes); solo crea y cancela sus propios turnos.
- Planes y precio: solo el administrador. Si el plan vence, la barbería queda en solo lectura (lo revisa el servidor).
