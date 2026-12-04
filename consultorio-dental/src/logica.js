// Reglas de negocio del consultorio, iguales en el servidor (Worker) y en la demo local.
// ejecutar() cambia los datos si el usuario tiene permiso; vista() decide qué ve cada rol.
import { reloj } from './motor.js';

export class ErrorApp extends Error { constructor(msg, status) { super(msg); this.status = status || 400; } }
const no = (m, s) => { throw new ErrorApp(m, s); };
const txt = (v, max) => String(v == null ? '' : v).trim().slice(0, max || 200);
const ESTADOS = ['reservado', 'atendido', 'no_asistio', 'cancelado'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const CEL = /^09\d{8}$/;

export function vista(DB, M, u, extra) {
  const base = { negocio: DB.negocio, reglas: DB.reglas, horario: DB.horario, demo: !!DB.demo, sintomas: DB.sintomas || [] };
  if (!u) return base;
  const anon = (t, i) => ({ id: 'o' + i, dentistaId: t.dentistaId, fecha: t.fecha, hora: t.hora, turnos: t.turnos, estado: t.estado, sobreturno: !!t.sobreturno, anon: true });
  const desde = M.addDays(reloj.hoy(), -150), hoy = reloj.hoy();
  const otrosFuturos = filtro => DB.turnos.filter(t => !filtro(t) && t.fecha >= hoy && t.estado !== 'cancelado').map(anon);
  const v = Object.assign({}, base, { yo: { id: u.id, nombre: u.nombre, usuario: u.usuario, rol: u.rol, ref: u.ref }, dentistas: DB.dentistas });
  if (u.rol === 'admin') {
    return Object.assign(v, { tratamientos: DB.tratamientos, pacientes: DB.pacientes, turnos: DB.turnos.filter(t => t.fecha >= desde), emergencias: DB.emergencias || [] }, extra || {});
  }
  v.tratamientos = DB.tratamientos.filter(t => t.activo);
  if (u.rol === 'dentista') {
    const mios = new Set(DB.turnos.filter(t => t.dentistaId === u.ref && t.estado !== 'cancelado').map(t => t.pacienteId));
    const propio = t => mios.has(t.pacienteId);
    v.pacientes = DB.pacientes.filter(p => mios.has(p.id));
    v.turnos = DB.turnos.filter(t => propio(t) && t.fecha >= desde).concat(otrosFuturos(propio));
    v.emergencias = [];
    return v;
  }
  const propio = t => t.pacienteId === u.ref;
  v.dentistas = DB.dentistas.filter(d => d.activo).map(d => ({ id: d.id, nombre: d.nombre, alias: d.alias, especialidad: d.especialidad, color: d.color, categorias: d.categorias, activo: d.activo, horario: d.horario, ausencias: (d.ausencias || []).filter(a => a.fecha >= hoy).map(a => ({ fecha: a.fecha, motivo: 'No atiende' })) }));
  v.pacientes = DB.pacientes.filter(p => p.id === u.ref);
  v.turnos = DB.turnos.filter(propio).map(t => Object.assign({}, t, { nota: '' })).concat(otrosFuturos(propio));
  v.emergencias = (DB.emergencias || []).filter(e => e.pacienteId === u.ref);
  return v;
}

function turnoDe(DB, id) { return DB.turnos.find(t => t.id === id) || no('Ese turno ya no existe.', 404); }

export function ejecutar(DB, M, u, accion, d, ctx) {
  d = d && typeof d === 'object' ? d : {};
  const admin = u.rol === 'admin', paciente = u.rol === 'paciente', dentista = u.rol === 'dentista';
  const soloAdmin = () => admin || no('Solo el administrador puede hacer esto.', 403);
  const id = ctx.nuevoId;
  switch (accion) {
    case 'turno.crear': {
      if (dentista) no('Los turnos los agenda el administrador o el paciente.', 403);
      const emerg = !!d.emergencia, sobre = admin && !!d.sobreturno;
      const pacienteId = paciente ? u.ref : txt(d.pacienteId, 40);
      if (!DB.pacientes.some(p => p.id === pacienteId)) no('Elige un paciente.');
      const tr = M.getTr(txt(d.tratamientoId, 40)) || no('Elige un tratamiento.');
      if (paciente && tr.categoria === 'Urgencias' && !emerg) no('Para una emergencia usa la opción Emergencia del menú.');
      const fecha = txt(d.fecha, 10), hora = txt(d.hora, 5);
      if (!HHMM.test(hora)) no('Hora no válida.');
      const editId = d.editId ? txt(d.editId, 40) : null;
      let prev = null;
      if (editId) {
        prev = turnoDe(DB, editId);
        if (prev.estado !== 'reservado') no('Solo se puede reprogramar un turno reservado.');
        if (paciente && (prev.pacienteId !== u.ref || !M.puedeCancelar(prev))) no('Ese turno ya no se puede cambiar desde la app. Llama al consultorio.', 403);
      } else if (paciente) {
        const futuros = DB.turnos.filter(t => t.pacienteId === u.ref && t.estado === 'reservado' && t.fecha >= reloj.hoy()).length;
        if (futuros >= 5) no('Ya tienes 5 turnos reservados. Cancela uno para reservar otro.');
      }
      const rol = paciente ? 'paciente' : 'admin';
      let den = d.dentistaId === 'any' ? M.asignar(tr, fecha, M.toMin(hora), editId, rol, emerg) : M.getD(txt(d.dentistaId, 40));
      if (!den) no('Ese horario ya no está disponible. Elige otro.', 409);
      const x = { pacienteId, dentistaId: den.id, tratamientoId: tr.id, fecha, hora };
      const err = M.validar(x, rol, editId, { emergencia: emerg, sobreturno: sobre });
      if (err) no(err, 409);
      const extra = { turnos: tr.turnos, asignacion: d.dentistaId === 'any' ? 'automatica' : 'elegido', notaPaciente: txt(d.nota, 300) };
      if (emerg) Object.assign(extra, { tipo: 'emergencia', sintoma: txt(d.sintoma, 60), sobreturno: sobre });
      let t;
      if (prev) { t = Object.assign(prev, x, extra); }
      else {
        const origen = paciente ? 'app' : (['presencial', 'administrador'].includes(d.origen) ? d.origen : 'administrador');
        t = Object.assign({ id: id('t'), precio: tr.precio, estado: 'reservado', origen, nota: '', creado: reloj.hoy() }, x, extra);
        DB.turnos.push(t);
      }
      if (d.emergenciaId) { const e = (DB.emergencias || []).find(e => e.id === d.emergenciaId); if (e && (admin || e.pacienteId === u.ref)) Object.assign(e, { estado: 'agendada', turnoId: t.id }); }
      return { id: t.id, dentista: den.nombre };
    }
    case 'turno.estado': {
      const t = turnoDe(DB, txt(d.id, 40)), e = d.estado;
      if (!ESTADOS.includes(e) || e === 'cancelado') no('Estado no válido.');
      if (!(admin || (dentista && t.dentistaId === u.ref))) no('Solo el dentista del turno o el administrador.', 403);
      if (e === 'reservado') {
        if (!admin) no('Solo el administrador puede reabrir un turno.', 403);
        if (t.fecha >= reloj.hoy() && !t.sobreturno) { const err = M.validar(t, 'admin', t.id); if (err) no(err, 409); }
      }
      if (d.nota != null) t.nota = txt(d.nota, 2000);
      t.estado = e;
      return {};
    }
    case 'turno.nota': {
      const t = turnoDe(DB, txt(d.id, 40));
      if (!(admin || (dentista && t.dentistaId === u.ref))) no('Solo el dentista del turno o el administrador.', 403);
      t.nota = txt(d.nota, 2000);
      return {};
    }
    case 'turno.cancelar': {
      const t = turnoDe(DB, txt(d.id, 40));
      if (t.estado !== 'reservado') no('Ese turno ya no está reservado.');
      if (paciente) { if (t.pacienteId !== u.ref) no('No es tu turno.', 403); if (!M.puedeCancelar(t)) no('Ya no se puede cancelar desde la app. Llama al consultorio.'); }
      else if (!admin) no('Solo el administrador o el paciente pueden cancelar.', 403);
      t.estado = 'cancelado'; t.canceladoPor = u.rol;
      return {};
    }
    case 'emergencia.solicitar': {
      if (!paciente) no('Solo para pacientes.', 403);
      DB.emergencias = DB.emergencias || [];
      if (DB.emergencias.some(e => e.pacienteId === u.ref && e.estado === 'pendiente')) no('Ya tienes una solicitud de emergencia pendiente. El consultorio te llamará.');
      const sintoma = txt(d.sintoma, 60); if (!sintoma) no('Elige qué te pasa.');
      DB.emergencias.push({ id: id('e'), pacienteId: u.ref, sintoma, detalle: txt(d.detalle, 400), creado: new Date().toISOString(), estado: 'pendiente' });
      return {};
    }
    case 'emergencia.nueva': {
      soloAdmin();
      const p = DB.pacientes.find(x => x.id === txt(d.pacienteId, 40)) || no('Elige un paciente.');
      DB.emergencias = DB.emergencias || [];
      const e = { id: id('e'), pacienteId: p.id, sintoma: txt(d.sintoma, 60) || 'Otro', detalle: txt(d.detalle, 400), creado: new Date().toISOString(), estado: 'pendiente', origen: 'administrador' };
      DB.emergencias.push(e);
      return { id: e.id };
    }
    case 'emergencia.cerrar': {
      soloAdmin();
      const e = (DB.emergencias || []).find(x => x.id === d.id) || no('No existe.', 404);
      e.estado = d.estado === 'resuelta' ? 'resuelta' : 'descartada'; e.cerrada = new Date().toISOString();
      return {};
    }
    case 'tratamiento.guardar': {
      soloAdmin();
      const nombre = txt(d.nombre, 80), categoria = txt(d.categoria, 40), precio = Math.round(Number(d.precio) * 100) / 100, turnos = Math.round(Number(d.turnos));
      if (!nombre || !categoria) no('Completa nombre y categoría.');
      if (!(precio >= 0 && precio <= 100000)) no('Precio no válido.');
      if (!(turnos >= 1 && turnos <= 8)) no('Duración no válida.');
      let t = d.id ? DB.tratamientos.find(x => x.id === d.id) : null;
      if (d.id && !t) no('No existe.', 404);
      if (!t) { t = { id: id('tr') }; DB.tratamientos.push(t); }
      Object.assign(t, { nombre, categoria, precio, turnos, descripcion: txt(d.descripcion, 200), activo: d.activo !== false });
      return { id: t.id };
    }
    case 'tratamiento.ajuste': {
      soloAdmin();
      const n = Number(d.pct); if (!(n > -90 && n < 500)) no('Porcentaje no válido.');
      DB.tratamientos.forEach(t => t.precio = Math.round(t.precio * (1 + n / 100) * 2) / 2);
      return {};
    }
    case 'dentista.guardar': {
      soloAdmin();
      const x = d.dentista || {};
      const nombre = txt(x.nombre, 80); if (nombre.length < 4) no('Escribe el nombre completo.');
      const horario = {};
      for (const k of ['0', '1', '2', '3', '4', '5', '6']) {
        const bl = Array.isArray(x.horario && x.horario[k]) ? x.horario[k].slice(0, 3) : [];
        for (const b of bl) if (!HHMM.test(b.inicio) || !HHMM.test(b.fin) || M.toMin(b.inicio) >= M.toMin(b.fin) || M.toMin(b.inicio) % M.SLOT || M.toMin(b.fin) % M.SLOT) no('Horario no válido.');
        for (let i = 1; i < bl.length; i++) if (M.toMin(bl[i].inicio) < M.toMin(bl[i - 1].fin)) no('Los bloques de un día no pueden cruzarse.');
        horario[k] = bl.map(b => ({ inicio: b.inicio, fin: b.fin }));
      }
      const cats = (Array.isArray(x.categorias) ? x.categorias : []).map(c => txt(c, 40)).filter(Boolean).slice(0, 30);
      if (!cats.length) no('Habilita al menos una categoría.');
      const aus = (Array.isArray(x.ausencias) ? x.ausencias : []).filter(a => /^\d{4}-\d{2}-\d{2}$/.test(a.fecha)).slice(0, 200).map(a => ({ fecha: a.fecha, motivo: txt(a.motivo, 80) || 'Ausencia' }));
      let den = x.id ? DB.dentistas.find(y => y.id === x.id) : null;
      if (x.id && !den) no('No existe.', 404);
      let cuenta = null;
      if (!den) { den = { id: id('d') }; DB.dentistas.push(den); cuenta = ctx.crearCuentaDentista ? ctx.crearCuentaDentista(den.id, nombre) : null; }
      Object.assign(den, { nombre, alias: txt(x.alias, 40) || nombre, especialidad: txt(x.especialidad, 80), registro: txt(x.registro, 40), color: /^#[0-9a-fA-F]{6}$/.test(x.color) ? x.color : '#0696B0', categorias: cats, activo: x.activo !== false, horario, ausencias: aus });
      return { id: den.id, cuenta, fuera: M.fueraDeHorario().filter(t => t.dentistaId === den.id).length };
    }
    case 'paciente.guardar': {
      soloAdmin();
      const nombre = txt(d.nombre, 80), tel = txt(d.telefono, 10);
      if (nombre.length < 5) no('Escribe nombre y apellido.');
      if (!CEL.test(tel)) no('Celular no válido (09XXXXXXXX).');
      let p = d.id ? DB.pacientes.find(x => x.id === d.id) : null;
      if (DB.pacientes.some(x => x.telefono === tel && x !== p)) no('Ya existe un paciente con ese celular.');
      if (!p) { p = { id: id('p'), creado: reloj.hoy() }; DB.pacientes.push(p); }
      Object.assign(p, { nombre, telefono: tel, email: txt(d.email, 120), notas: txt(d.notas, 300) });
      return { id: p.id };
    }
    case 'perfil.guardar': {
      if (!paciente) no('Solo para pacientes.', 403);
      const p = DB.pacientes.find(x => x.id === u.ref) || no('No existe.', 404);
      const tel = txt(d.telefono, 10); if (!CEL.test(tel)) no('Celular no válido (09XXXXXXXX).');
      if (DB.pacientes.some(x => x.telefono === tel && x !== p)) no('Ese celular ya está registrado.');
      if (tel !== p.telefono && ctx.cambiarUsuario) ctx.cambiarUsuario(u, tel);
      Object.assign(p, { nombre: txt(d.nombre, 80) || p.nombre, telefono: tel, email: txt(d.email, 120), notas: txt(d.notas, 300) });
      if (ctx.cambiarNombre) ctx.cambiarNombre(u, p.nombre);
      return {};
    }
    case 'config.guardar': {
      soloAdmin();
      const n = d.negocio || {}, r = d.reglas || {};
      Object.assign(DB.negocio, { nombre: txt(n.nombre, 80) || DB.negocio.nombre, telefono: txt(n.telefono, 20), direccion: txt(n.direccion, 200) });
      const num = (v, a, b, def) => { v = Math.round(Number(v)); return v >= a && v <= b ? v : def; };
      Object.assign(DB.reglas, { anticipacion_min_horas: num(r.anticipacion_min_horas, 0, 72, 2), anticipacion_max_dias: num(r.anticipacion_max_dias, 1, 120, 30), cancelacion_min_horas: num(r.cancelacion_min_horas, 0, 168, 12), cupo_emergencia: r.cupo_emergencia !== false });
      return {};
    }
    case 'demo.limpiar': {
      soloAdmin();
      const demoD = new Set(DB.dentistas.filter(x => x.demo).map(x => x.id)), demoP = new Set(DB.pacientes.filter(x => x.demo).map(x => x.id));
      DB.turnos = DB.turnos.filter(t => !t.demo && !demoD.has(t.dentistaId) && !demoP.has(t.pacienteId));
      DB.emergencias = (DB.emergencias || []).filter(e => !e.demo && !demoP.has(e.pacienteId));
      DB.dentistas = DB.dentistas.filter(x => !x.demo).map(x => Object.assign(x, { ausencias: [] }));
      DB.pacientes = DB.pacientes.filter(x => !x.demo);
      DB.demo = false;
      return { dentistasBorrados: [...demoD], pacientesBorrados: [...demoP] };
    }
  }
  no('Acción no válida.', 404);
}

// Datos iniciales a partir de la semilla del catálogo (sin cuentas: cada entorno crea las suyas).
export function sembrar(sem) {
  const slot = sem.reglas_reserva.duracion_turno_min || 30;
  return {
    demo: true, seq: 1,
    negocio: Object.assign({}, sem.negocio), reglas: Object.assign({ cupo_emergencia: true }, sem.reglas_reserva), horario: sem.horario, sintomas: sem.sintomas_emergencia || [],
    tratamientos: sem.servicios.map(s => ({ id: s.id, nombre: s.nombre, categoria: s.categoria, precio: s.precio, turnos: Math.max(1, Math.round(s.duracion_min / slot)), descripcion: s.descripcion || '', activo: s.activo !== false })),
    dentistas: sem.profesionales.map(p => ({ id: p.id, nombre: p.nombre, alias: p.alias || p.nombre, especialidad: p.especialidad, registro: p.registro || '', color: p.color || '#0696B0', categorias: p.categorias.slice(), activo: true, horario: JSON.parse(JSON.stringify(p.horario_semanal)), ausencias: [], demo: !p.real })),
    pacientes: sem.clientes.map(c => ({ id: c.id, nombre: c.nombre, telefono: c.telefono, email: c.email || '', notas: c.notas || '', creado: '2026-04-01', demo: true })),
    turnos: [], emergencias: []
  };
}
