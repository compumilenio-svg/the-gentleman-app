// Motor de agenda compartido por el servidor (Worker) y la app (se copia dentro de public/index.html al construir).
// Turnos de SLOT minutos dentro del horario semanal de cada dentista; un tratamiento largo ocupa turnos seguidos.
// Horas en la zona del consultorio (Ecuador, UTC-5, sin horario de verano).
export const ZONA_MIN = -300;
export const reloj = {
  ahora() { return new Date(Date.now() + ZONA_MIN * 60000); },
  hoy() { return reloj.ahora().toISOString().slice(0, 10); },
  ahoraMin() { const d = reloj.ahora(); return d.getUTCHours() * 60 + d.getUTCMinutes(); }
};
export function crearMotor(getDB, opts) {
  opts = opts || {};
  const SLOT = opts.slot || 30, T = opts.term || { profesional: 'Dentista', cliente: 'Paciente' };
  const pad = n => String(n).padStart(2, '0');
  const toMin = h => { const p = String(h).split(':'); return +p[0] * 60 + +p[1]; };
  const toH = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dow = s => new Date(s + 'T12:00:00Z').getUTCDay();
  const D = () => getDB();
  const getD = id => D().dentistas.find(d => d.id === id), getTr = id => D().tratamientos.find(t => t.id === id);
  const ausencia = (d, f) => (d.ausencias || []).find(a => a.fecha === f);
  const bloques = (d, f) => (!d || !d.activo || ausencia(d, f)) ? [] : (d.horario[String(dow(f))] || []);
  const turnosDe = (dId, f, excl) => D().turnos.filter(t => t.dentistaId === dId && t.fecha === f && t.estado !== 'cancelado' && t.id !== excl);
  const solapa = (a1, n1, a2, n2) => a1 < a2 + n2 * SLOT && a2 < a1 + n1 * SLOT;
  // Cupo de emergencia: si la regla está activa, el último turno de cada bloque no se ofrece a los pacientes para reservas normales.
  const finBloque = (b, rol, emerg) => toMin(b.fin) - (D().reglas.cupo_emergencia && rol === 'paciente' && !emerg ? SLOT : 0);
  const enHorario = (d, f, ini, n, rol, emerg) => { const fin = ini + n * SLOT; return bloques(d, f).some(b => ini >= toMin(b.inicio) && fin <= finBloque(b, rol, emerg)); };
  const esCupoEmergencia = (d, f, ini) => !!D().reglas.cupo_emergencia && bloques(d, f).some(b => ini === toMin(b.fin) - SLOT);
  const libre = (d, f, ini, n, excl, rol, emerg) => enHorario(d, f, ini, n, rol, emerg) && !turnosDe(d.id, f, excl).some(t => solapa(ini, n, toMin(t.hora), t.turnos));
  const pacienteOcupado = (pId, f, ini, n, excl) => D().turnos.some(t => t.pacienteId === pId && t.fecha === f && t.estado !== 'cancelado' && t.id !== excl && solapa(ini, n, toMin(t.hora), t.turnos));
  const minInicio = (f, rol) => { const h = reloj.hoy(); if (f < h) return Infinity; if (f > h) return 0; return reloj.ahoraMin() + (rol === 'paciente' ? (D().reglas.anticipacion_min_horas || 0) * 60 : 0); };
  function horasDentista(d, f, n, rol, excl, emerg) { const out = [], min = minInicio(f, emerg ? 'admin' : rol); for (const b of bloques(d, f)) for (let t = toMin(b.inicio); t + n * SLOT <= toMin(b.fin); t += SLOT) if (t >= min && libre(d, f, t, n, excl, rol, emerg)) out.push(t); return out; }
  const habilitados = tr => D().dentistas.filter(d => d.activo && d.categorias.indexOf(tr.categoria) >= 0);
  function horasCualquiera(tr, f, rol, excl, emerg) { const m = new Set(); for (const d of habilitados(tr)) for (const t of horasDentista(d, f, tr.turnos, rol, excl, emerg)) m.add(t); return [...m].sort((a, b) => a - b); }
  const carga = (dId, f, excl) => turnosDe(dId, f, excl).reduce((s, x) => s + x.turnos, 0);
  function asignar(tr, f, t, excl, rol, emerg) { const c = habilitados(tr).filter(d => libre(d, f, t, tr.turnos, excl, rol, emerg)); if (!c.length) return null; c.sort((a, b) => carga(a.id, f, excl) - carga(b.id, f, excl) || a.nombre.localeCompare(b.nombre)); return c[0]; }
  function validar(x, rol, excl, o) {
    o = o || {};
    const tr = getTr(x.tratamientoId), d = getD(x.dentistaId), ini = toMin(x.hora), R = D().reglas, em = !!o.emergencia;
    if (!tr || !tr.activo) return 'El tratamiento no está disponible.';
    if (!d || !d.activo) return 'El ' + T.profesional.toLowerCase() + ' no está disponible.';
    if (d.categorias.indexOf(tr.categoria) < 0) return d.alias + ' no realiza ' + tr.categoria.toLowerCase() + '.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.fecha) || !/^\d{2}:\d{2}$/.test(x.hora) || (ini - toMin('00:00')) % SLOT) return 'Fecha u hora no válida.';
    if (x.fecha < reloj.hoy()) return 'No se puede agendar en una fecha pasada.';
    if (x.fecha > addDays(reloj.hoy(), rol === 'paciente' ? R.anticipacion_max_dias : 120)) return 'Solo se puede reservar hasta ' + (rol === 'paciente' ? R.anticipacion_max_dias : 120) + ' días adelante.';
    if (ini < minInicio(x.fecha, em ? 'admin' : rol)) return rol === 'paciente' ? 'Reserva con al menos ' + R.anticipacion_min_horas + ' h de anticipación.' : 'Esa hora ya pasó.';
    if (ausencia(d, x.fecha)) return d.alias + ' está ausente ese día (' + ausencia(d, x.fecha).motivo + ').';
    if (o.sobreturno && rol === 'admin') { if (!bloques(d, x.fecha).some(b => ini >= toMin(b.inicio) && ini < toMin(b.fin))) return 'El sobreturno debe empezar dentro del horario de ' + d.alias + '.'; }
    else {
      if (!enHorario(d, x.fecha, ini, tr.turnos, rol, em)) return esCupoEmergencia(d, x.fecha, ini) && rol === 'paciente' ? 'Ese turno está reservado para emergencias.' : 'Fuera del horario semanal de ' + d.alias + '.';
      if (!libre(d, x.fecha, ini, tr.turnos, excl, rol, em)) return d.alias + ' ya tiene un turno en ese horario.';
    }
    if (pacienteOcupado(x.pacienteId, x.fecha, ini, tr.turnos, excl)) return 'El ' + T.cliente.toLowerCase() + ' ya tiene otro turno a esa hora.';
    return null;
  }
  // Primer turno libre para una emergencia (sin anticipación mínima y usando los cupos de emergencia).
  function primerEmergencia(tr, f) { let best = null; for (const d of habilitados(tr)) { const h = horasDentista(d, f, tr.turnos, 'paciente', null, true)[0]; if (h != null && (!best || h < best.t || (h === best.t && carga(d.id, f) < carga(best.d.id, f)))) best = { d, t: h }; } return best; }
  // Turnos que se ven afectados si se mete un sobreturno: los que se cruzan o empiezan en la hora siguiente.
  const afectados = (dId, f, ini, n, excl) => turnosDe(dId, f, excl).filter(t => t.estado === 'reservado' && toMin(t.hora) + t.turnos * SLOT > ini && toMin(t.hora) < ini + n * SLOT + 60).sort((a, b) => a.hora.localeCompare(b.hora));
  const fueraDeHorario = () => { const h = reloj.hoy(); return D().turnos.filter(t => t.estado === 'reservado' && !t.sobreturno && t.fecha >= h && t.dentistaId && getD(t.dentistaId) && !enHorario(getD(t.dentistaId), t.fecha, toMin(t.hora), t.turnos)); };
  const puedeCancelar = t => { const p = t.fecha.split('-').map(Number); const ms = Date.UTC(p[0], p[1] - 1, p[2]) + (toMin(t.hora) - ZONA_MIN) * 60000 - Date.now(); return ms >= (D().reglas.cancelacion_min_horas || 0) * 3600000; };
  return { SLOT, toMin, toH, addDays, dow, getD, getTr, ausencia, bloques, turnosDe, solapa, enHorario, libre, pacienteOcupado, minInicio, horasDentista, habilitados, horasCualquiera, carga, asignar, validar, fueraDeHorario, puedeCancelar, esCupoEmergencia, primerEmergencia, afectados };
}

// Datos de ejemplo: historial de 35 días y turnos de los próximos 12, coherentes con los horarios.
export function generarDemo(DB, M, cfg, nuevoId) {
  let a = cfg.semillaAleatoria || 1;
  const r = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const t0 = reloj.hoy(), now = reloj.ahoraMin(), SLOT = M.SLOT;
  const orto = DB.dentistas.find(d => d.demo && d.categorias.indexOf('Ortodoncia') >= 0);
  if (orto) { let f = M.addDays(t0, 1); while (M.dow(f) !== 6) f = M.addDays(f, 1); orto.ausencias.push({ fecha: f, motivo: 'Congreso de ortodoncia' }); }
  const notas = cfg.notasClinicas || {}, pesos = cfg.pesos || {};
  const demoPac = cfg.pacienteDemo;
  const pool = DB.pacientes.filter(p => p.id !== demoPac);
  const push = o => DB.turnos.push(Object.assign({ id: nuevoId('t'), demo: true }, o));
  for (let off = -35; off <= 12; off++) {
    const f = M.addDays(t0, off);
    for (const d of DB.dentistas) {
      const occ = off < 0 ? 0.6 : off === 0 ? 0.62 : Math.max(0.12, 0.52 - off * 0.035);
      const trs = DB.tratamientos.filter(x => x.activo && d.categorias.indexOf(x.categoria) >= 0);
      const peso = x => pesos[x.id] || (x.turnos === 1 ? 3 : 1);
      const tot = trs.reduce((s, x) => s + peso(x), 0);
      for (const b of M.bloques(d, f)) {
        let t = M.toMin(b.inicio); const end = M.toMin(b.fin);
        while (t + SLOT <= end) {
          if (r() < occ) {
            let k = r() * tot, tr = trs[0]; for (const x of trs) { k -= peso(x); if (k <= 0) { tr = x; break; } }
            const pac = pool[Math.floor(r() * pool.length)];
            if (t + tr.turnos * SLOT <= end && !M.pacienteOcupado(pac.id, f, t, tr.turnos)) {
              const fin = t + tr.turnos * SLOT, pasado = off < 0 || (off === 0 && fin <= now);
              let est = 'reservado';
              if (pasado) { const q = r(); est = q < .86 ? 'atendido' : q < .93 ? 'no_asistio' : 'cancelado'; } else if (r() < .04) est = 'cancelado';
              const app = r() < .58, ns = notas[tr.categoria] || [];
              push({ pacienteId: pac.id, dentistaId: d.id, tratamientoId: tr.id, fecha: f, hora: M.toH(t), turnos: tr.turnos, precio: tr.precio, estado: est,
                origen: app ? 'app' : 'administrador', asignacion: app && r() < .35 ? 'automatica' : 'elegido', nota: est === 'atendido' && ns.length ? ns[Math.floor(r() * ns.length)] : '', creado: M.addDays(f, -1 - Math.floor(r() * 6)) });
              t = fin; continue;
            }
          }
          t += SLOT;
        }
      }
    }
  }
  // Emergencias de ejemplo: una atendida hoy (sobreturno) y una solicitud pendiente.
  DB.emergencias = DB.emergencias || [];
  const urg = DB.tratamientos.find(x => x.categoria === 'Urgencias');
  if (urg && pool.length > 3) {
    DB.emergencias.push({ id: nuevoId('e'), pacienteId: pool[3].id, sintoma: 'Dolor intenso', detalle: 'Muela del lado izquierdo, no me dejó dormir.', creado: new Date(Date.now() - 18 * 60000).toISOString(), estado: 'pendiente', demo: true });
  }
  if (demoPac) {
    const plan = [[-30, 'limpieza', 'atendido', 'Profilaxis completa. Leve gingivitis en sector anterior inferior; se refuerza técnica de cepillado.'], [-16, 'resina_simple', 'atendido', 'Resina en pieza 26 cara oclusal. Sin sensibilidad posoperatoria.'], [3, 'consulta', 'reservado', '']];
    for (const [off, tid, est, nota] of plan) {
      const tr = M.getTr(tid) || DB.tratamientos[0];
      let hecho = false;
      for (let k = 0; k < 10 && !hecho; k++) {
        const f = M.addDays(t0, off + (off < 0 ? -k : k));
        for (const d of M.habilitados(tr)) {
          const hs = M.horasDentista(d, f, tr.turnos, 'admin'); const h = hs.find(x => x >= 600) ?? hs[0];
          if (h != null && (off < 0 || f > t0 || h > now + 120)) { push({ pacienteId: demoPac, dentistaId: d.id, tratamientoId: tr.id, fecha: f, hora: M.toH(h), turnos: tr.turnos, precio: tr.precio, estado: est, origen: 'app', asignacion: off > 0 ? 'automatica' : 'elegido', nota, creado: M.addDays(f, -3) }); hecho = true; break; }
        }
      }
    }
  }
}
