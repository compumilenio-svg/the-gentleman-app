# Seguridad y datos personales

Resumen de cómo protege la app los datos. Aplica a todas las apps hechas con esta plantilla.

## Lo que hace el servidor
- **Claves**: PBKDF2-SHA256 con sal por usuario (100.000 iteraciones, el máximo de Workers). Mínimo 6 caracteres. Comparación en tiempo constante.
- **Sesiones**: cookie `HttpOnly`, `Secure`, `SameSite=Lax`, solo para este dominio. En la base se guarda el SHA-256 del token, no el token. Cambiar la clave cierra las demás sesiones.
- **Peticiones de otras páginas (CSRF)**: toda escritura exige `Origin` igual al de la app y `content-type: application/json`. Importante porque todas las apps comparten `*.appmini.app`.
- **Fuerza bruta**: 5 claves erradas por teléfono o 30 por IP cada 15 minutos; 10 cuentas nuevas por IP por hora; 10 códigos de barbería errados por usuario por hora; 600 cambios por usuario cada 10 minutos. Los contadores se guardan en SQLite (sobreviven reinicios).
- **Aislamiento entre barberías**: cada lectura y escritura pasa por `view()` y `canWrite()` según el rol en esa barbería. Solo se aceptan las rutas que usa la app. Un cliente solo puede filtrar por campos que puede ver.
- **Códigos de barbería**: únicos en toda la app (nadie puede copiar el código de otra barbería para robarle clientes). Un barbero dado de baja por el dueño no vuelve a entrar con el código del equipo.
- **Plan**: la fecha de creación la pone el servidor y la vigencia del plan se revisa en el servidor; con el plan vencido la barbería queda en solo lectura.
- **Turnos de clientes**: fecha dentro de 120 días, duración de 5 a 480 minutos, barbero activo, máximo 5 turnos reservados por cliente y barbería.
- **Cabeceras**: `public/_headers` (CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy).
- **Errores**: el usuario ve un mensaje genérico; el detalle va a los registros de Cloudflare.

## Entrar con Google
- Botón "Continuar con Google" en la pantalla de ingreso. Solo se usa el nombre, el correo y el identificador de Google (alcances `openid email profile`); no se pide Gmail ni contactos.
- El servidor verifica la firma del token de Google con sus llaves públicas, el emisor, la audiencia (`GOOGLE_CLIENT_ID`) y el vencimiento. No hace falta clave secreta.
- La primera vez se pide el teléfono (WhatsApp) y aceptar el aviso de privacidad. Si el teléfono ya tiene cuenta, se pide entrar con la clave y vincular Google desde **Mi cuenta y privacidad** (así nadie se apodera de una cuenta ajena).
- Para activarlo: crear un ID de cliente OAuth "Aplicación web" en Google Cloud con el origen `https://<negocio>.appmini.app` y ponerlo en `GOOGLE_CLIENT_ID` de `wrangler.toml`. Vacío = no aparece el botón.

## Datos personales (LOPDP Ecuador)
- Aviso de privacidad en `public/privacidad.html` (**completar los campos resaltados** con los datos del proveedor).
- Consentimiento obligatorio al crear cuenta; se guarda versión y fecha. Las cuentas antiguas lo aceptan una vez al entrar.
- **Mi cuenta y privacidad**: cambiar clave, descargar mis datos (acceso y portabilidad) y eliminar mi cuenta (borra cuenta, ficha y contacto; los turnos y cobros quedan sin nombre ni teléfono).

## Respaldos
- Cloudflare guarda automáticamente 30 días de historial de la base (Durable Object SQLite, recuperación a un punto en el tiempo).
- Además, el administrador puede tocar **Administración → Descargar respaldo** (JSON sin claves). Guardarlo cada semana en un lugar privado.

## Pendiente (fase 2)
- Verificar el teléfono con un código por WhatsApp o SMS (Google verifica el correo, pero el teléfono sigue sin verificar).
- Restaurar desde el respaldo JSON con una herramienta del administrador.
- Separar cada negocio en su propio Durable Object si crece el número de barberías.
