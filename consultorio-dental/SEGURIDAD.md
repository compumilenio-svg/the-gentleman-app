# Seguridad y datos de salud · Consultorio Dental

Misma base que `worker/SEGURIDAD.md` (The Gentleman), adaptada a datos de salud.

## Lo que hace el servidor
- **Claves**: PBKDF2-SHA256 con sal por usuario (100.000 iteraciones). Mínimo 6 caracteres. Cambiar la clave cierra las demás sesiones.
- **Sesiones**: cookie `cd_s` `HttpOnly`, `Secure`, `SameSite=Lax`, 120 días. En la base se guarda el hash del token.
- **CSRF**: toda escritura exige `Origin` igual al de la app y `content-type: application/json` (todas las apps comparten `*.appmini.app`).
- **Fuerza bruta**: 5 claves erradas por usuario o 30 por IP cada 15 minutos; 10 cuentas nuevas por IP por hora; 600 cambios por usuario cada 10 minutos.
- **Permisos por rol** (`src/logica.js`, el mismo código que usa la demo):
  - Paciente: solo ve sus turnos; los turnos de otros llegan sin nombre ni nota (solo para mostrar horas ocupadas). No ve notas clínicas ni otros pacientes. Reserva solo para sí mismo, máximo 5 turnos futuros.
  - Dentista: ve sus turnos y los pacientes que atiende; marca estado y notas solo en sus turnos.
  - Administrador: todo.
- **Agenda**: cada turno se valida en el servidor (horario semanal, ausencias, choques del dentista y del paciente, anticipación mínima, cupo de emergencia). Todo cambio corre dentro del Durable Object, uno a la vez, y se deshace si falla.
- **Cabeceras**: `public/_headers` (CSP sin terceros, HSTS, X-Frame-Options, nosniff, Referrer-Policy).

## Modo demo
- Al publicarse trae datos de ejemplo y las credenciales demo se muestran en la pantalla de ingreso (admin/admin123, etc.).
- **Antes de usarla con pacientes reales**: el administrador entra y toca **Configuración → Empezar en limpio**. Eso borra los datos de ejemplo, pide un usuario y clave nuevos de administrador y da claves temporales a los dentistas reales (Dra. Ana Peralta, Dr. Esteban Vivas), que deben cambiarlas al entrar.

## Datos personales (LOPDP Ecuador, datos de salud = categoría especial)
- Aviso de privacidad en `public/privacidad.html` (**completar los campos resaltados**).
- Consentimiento expreso al crear cuenta; se guarda versión y fecha.
- **Mi perfil**: descargar mis datos y eliminar mi cuenta (los turnos quedan sin nombre ni teléfono).

## Respaldos
- Cloudflare guarda 30 días de historial del Durable Object SQLite.
- El administrador puede descargar un respaldo JSON (sin claves) desde Configuración.

## Pendiente (fase 2)
- Verificar el teléfono del paciente con código por WhatsApp o SMS.
- Historia clínica y odontograma con registro de quién consultó cada ficha.
