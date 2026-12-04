# Consultorio Dental · app instalable (Cloudflare Workers)

Segundo negocio de APP mini. Login propio por rol (Administrador, Dentista, Paciente), turnos de 30 min sobre el horario semanal de cada dentista, asignación automática con "Cualquiera disponible", tratamientos con precios editables y atención de emergencias.

## Estructura
- `src/motor.js`: motor de agenda (horarios, choques, asignación automática, emergencias). Copia canónica en `app-mini/demos/plantilla-clinica/motor.js`.
- `src/logica.js`: reglas de negocio y permisos por rol, compartidas con la demo.
- `src/index.js`: Worker + Durable Object `Store` (SQLite), sesiones, límites, LOPDP.
- `app/`: plantilla de la interfaz (`plantilla.html`, misma que `demos/plantilla-clinica/template.html`), configuración, semilla y logo.
- `build.py`: genera `public/index.html`, manifiesto, íconos y `src/semilla.js`. Ejecutar después de cambiar `app/` o la semilla.

## Desarrollo
```
python3 build.py
npm install
npx wrangler dev      # http://127.0.0.1:8787
```

## Despliegue
Worker `consultorio-dental` en Cloudflare (Workers Builds desde este repo, directorio raíz `/consultorio-dental`, comando `npx wrangler deploy`, vistas previas desactivadas). Dominio: `consultorio-dental.appmini.app`.

## Protocolo de emergencias
1. El último turno de cada bloque de horario queda reservado para emergencias (se puede apagar en Configuración).
2. El paciente toca **Emergencia** y elige el síntoma: recibe el primer turno libre de hoy (incluidos los reservados). Si no hay, queda una solicitud pendiente y se le ofrece el primero de mañana.
3. El administrador atiende las solicitudes en **Emergencias**: turno libre o sobreturno con el dentista que elija. Si es sobreturno, la app lista a los pacientes afectados con aviso de retraso por WhatsApp o reprogramación.
4. Casos graves (dificultad para respirar o tragar, trauma facial, fiebre alta) se derivan a hospital o al 911.

Ver `SEGURIDAD.md`.
