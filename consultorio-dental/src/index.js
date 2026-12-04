// Consultorio Dental en Cloudflare Workers (plantilla APP mini "clínica").
// El Worker sirve la app (public/) y la API /api/*. Los datos viven en un Durable Object con SQLite.
// Las reglas de negocio (quién puede qué, validación de turnos, emergencias) están en logica.js y motor.js,
// que son los mismos archivos que usa la demo: lo que se prueba en la demo es lo que corre aquí.
// Seguridad: ver SEGURIDAD.md.
import { DurableObject } from 'cloudflare:workers';
import { crearMotor, generarDemo, reloj } from './motor.js';
import { ejecutar, vista, sembrar, ErrorApp } from './logica.js';
import SEMILLA from './semilla.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return env.STORE.get(env.STORE.idFromName('principal')).fetch(request);
    return env.ASSETS.fetch(request);
  }
};

const SEC = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY', 'strict-transport-security': 'max-age=31536000; includeSubDomains' };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...SEC, ...headers } });
const fail = (status, error) => json({ error }, status);
const COOKIE = 'cd_s', SESSION_DAYS = 120, MIN_CLAVE = 6, AVISO_VERSION = '2026-12';
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const sameStr = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
const claveTemporal = () => { const L = 'abcdefghjkmnpqrstuvwxyz23456789'; return [...crypto.getRandomValues(new Uint8Array(8))].map(b => L[b % L.length]).join(''); };
async function hashPass(pass, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256));
}
const COLS = ['tratamientos', 'dentistas', 'pacientes', 'turnos', 'emergencias'];
const META = ['demo', 'seq', 'negocio', 'reglas', 'horario', 'sintomas'];
const ROL = { dueno: 'admin', profesional: 'dentista', cliente: 'paciente' };

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql; this.env = env;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, usuario TEXT UNIQUE, nombre TEXT, hash TEXT, salt TEXT, rol TEXT, ref TEXT, demo INTEGER DEFAULT 0, clave_demo TEXT, created INTEGER, consent TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT, expires INTEGER)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(uid)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS items(col TEXT, id TEXT, data TEXT, PRIMARY KEY(col, id))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS limits(k TEXT PRIMARY KEY, n INTEGER, t INTEGER)`);
    this.snap = new Map();
    ctx.blockConcurrencyWhile(async () => { await this.cargar(); });
  }

  /* ---------- datos: en memoria + SQLite ---------- */
  async cargar() {
    const rows = this.sql.exec('SELECT col, id, data FROM items').toArray();
    if (!rows.length) return this.sembrar();
    const DB = { turnos: [], tratamientos: [], dentistas: [], pacientes: [], emergencias: [] };
    for (const r of rows) {
      this.snap.set(r.col + '\u0000' + r.id, r.data);
      if (r.col === 'meta') DB[r.id] = JSON.parse(r.data); else if (DB[r.col]) DB[r.col].push(JSON.parse(r.data));
    }
    this.DB = DB; this.M = crearMotor(() => this.DB, { slot: SEMILLA.slot, term: SEMILLA.term });
  }
  async sembrar() {
    this.DB = sembrar(SEMILLA.semilla);
    this.M = crearMotor(() => this.DB, { slot: SEMILLA.slot, term: SEMILLA.term });
    generarDemo(this.DB, this.M, { semillaAleatoria: SEMILLA.semillaAleatoria, notasClinicas: SEMILLA.notasClinicas, pesos: SEMILLA.pesos, pacienteDemo: (SEMILLA.semilla.usuarios_demo.find(u => u.rol === 'cliente') || {}).cliente_id }, p => this.nuevoId(p));
    for (const u of SEMILLA.semilla.usuarios_demo) {
      const salt = rand(16);
      const real = u.profesional_id && (SEMILLA.semilla.profesionales.find(p => p.id === u.profesional_id) || {}).real;
      this.sql.exec('INSERT OR IGNORE INTO users(id,usuario,nombre,hash,salt,rol,ref,demo,clave_demo,created) VALUES(?,?,?,?,?,?,?,?,?,?)',
        'u' + rand(8), u.usuario, u.nombre, await hashPass(u.clave, salt), salt, ROL[u.rol], u.profesional_id || u.cliente_id || null, 1, u.clave, Date.now());
      if (real) this.sql.exec('UPDATE users SET demo=2 WHERE usuario=?', u.usuario); // cuenta real con clave de demo
    }
    this.persistir();
  }
  nuevoId(p) { this.DB.seq = (this.DB.seq || 1) + 1; return p + this.DB.seq.toString(36) + rand(2); }
  // Guarda solo lo que cambió (compara con la última copia escrita).
  persistir() {
    const vivos = new Set();
    const put = (col, id, obj) => { const k = col + '\u0000' + id, s = JSON.stringify(obj); vivos.add(k); if (this.snap.get(k) !== s) { this.sql.exec('INSERT INTO items(col,id,data) VALUES(?,?,?) ON CONFLICT(col,id) DO UPDATE SET data=excluded.data', col, id, s); this.snap.set(k, s); } };
    for (const m of META) put('meta', m, this.DB[m] === undefined ? null : this.DB[m]);
    for (const c of COLS) for (const x of this.DB[c] || []) put(c, x.id, x);
    for (const k of [...this.snap.keys()]) if (!vivos.has(k)) { const [col, id] = k.split('\u0000'); this.sql.exec('DELETE FROM items WHERE col=? AND id=?', col, id); this.snap.delete(k); }
  }

  /* ---------- límites de intentos ---------- */
  rlCount(k, win) { const r = this.sql.exec('SELECT n, t FROM limits WHERE k=?', k).toArray()[0]; return r && Date.now() - r.t < win ? r.n : 0; }
  rlAdd(k, win) {
    const n = this.rlCount(k, win);
    if (n) this.sql.exec('UPDATE limits SET n=n+1 WHERE k=?', k);
    else this.sql.exec('INSERT INTO limits(k,n,t) VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=1, t=excluded.t', k, Date.now());
    if (Math.random() < 0.02) this.sql.exec('DELETE FROM limits WHERE t<?', Date.now() - 2 * 864e5);
    return n + 1;
  }
  rlClear(k) { this.sql.exec('DELETE FROM limits WHERE k=?', k); }

  /* ---------- sesión ---------- */
  tokenFrom(req) { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})')); return m ? m[1] : null; }
  async yo(req) {
    const raw = this.tokenFrom(req); if (!raw) return null;
    const s = this.sql.exec('SELECT uid, expires FROM sessions WHERE token=?', await sha256(raw)).toArray()[0];
    if (!s || s.expires < Date.now()) return null;
    return this.sql.exec('SELECT id, usuario, nombre, rol, ref, demo FROM users WHERE id=?', s.uid).toArray()[0] || null;
  }
  async sesion(uid, secure) {
    const token = rand(32);
    this.sql.exec('INSERT INTO sessions(token,uid,expires) VALUES(?,?,?)', await sha256(token), uid, Date.now() + SESSION_DAYS * 864e5);
    if (Math.random() < 0.05) this.sql.exec('DELETE FROM sessions WHERE expires<?', Date.now());
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
  }
  salirCookie(secure) { return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`; }
  async setClave(uid, clave) { const salt = rand(16); this.sql.exec('UPDATE users SET hash=?, salt=?, clave_demo=NULL, demo=0 WHERE id=?', await hashPass(clave, salt), salt, uid); }
  async checkPass(uid, clave) { const r = this.sql.exec('SELECT hash, salt FROM users WHERE id=?', uid).toArray()[0]; return !!r && sameStr(await hashPass(String(clave || '').slice(0, 200), r.salt), r.hash); }

  estado(u, extra) {
    const v = vista(this.DB, this.M, u, u && u.rol === 'admin' ? { usuarios: this.sql.exec('SELECT id, usuario, nombre, rol FROM users ORDER BY rol, nombre').toArray() } : null);
    v.demoCuentas = this.DB.demo ? this.sql.exec('SELECT usuario, clave_demo AS clave, nombre, rol FROM users WHERE clave_demo IS NOT NULL ORDER BY CASE rol WHEN \'admin\' THEN 0 WHEN \'dentista\' THEN 1 ELSE 2 END').toArray() : [];
    return Object.assign({ estado: v }, extra || {});
  }
  usuarioDentista(nombre) {
    const b = nombre.toLowerCase().replace(/^dra?\.\s*/, '').normalize('NFD').replace(/[̀-ͯ]/g, '').split(/\s+/);
    let base = (b[0][0] + (b[1] || b[0])).replace(/[^a-z]/g, '') || 'dentista', us = base, k = 1;
    while (this.sql.exec('SELECT 1 FROM users WHERE usuario=?', us).toArray().length) us = base + (++k);
    return us;
  }

  /* ---------- API ---------- */
  async fetch(request) {
    const url = new URL(request.url), path = url.pathname.replace(/^\/api/, ''), secure = url.protocol === 'https:';
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    let body = {};
    if (request.method !== 'GET') {
      // Solo peticiones de la propia app (protege contra otras páginas, incluidas otras apps de *.appmini.app).
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return fail(403, 'Origen no permitido');
      if (!(request.headers.get('content-type') || '').includes('application/json')) return fail(415, 'Formato no válido');
      try { body = await request.json(); } catch (e) { body = {}; }
      if (!body || typeof body !== 'object') body = {};
    }
    try {
      const WIN = 15 * 60e3;
      if (path === '/entrar' && request.method === 'POST') {
        const us = String(body.usuario || '').trim().toLowerCase().slice(0, 60);
        if (this.rlCount('lf:' + us, WIN) >= 5 || this.rlCount('li:' + ip, WIN) >= 30) return fail(429, 'Demasiados intentos. Espera 15 minutos.');
        const u = this.sql.exec('SELECT id, hash, salt FROM users WHERE lower(usuario)=?', us).toArray()[0];
        const h = await hashPass(String(body.clave || '').slice(0, 200), u ? u.salt : 'sin-cuenta');
        if (!u || !sameStr(h, u.hash)) { this.rlAdd('lf:' + us, WIN); this.rlAdd('li:' + ip, WIN); return fail(401, 'Usuario o clave incorrectos.'); }
        this.rlClear('lf:' + us);
        const cookie = await this.sesion(u.id, secure);
        return json(this.estado(this.sql.exec('SELECT id, usuario, nombre, rol, ref FROM users WHERE id=?', u.id).toArray()[0]), 200, { 'set-cookie': cookie });
      }
      if (path === '/registro' && request.method === 'POST') {
        if (this.rlAdd('reg:' + ip, 3600e3) > 10) return fail(429, 'Demasiadas cuentas creadas desde esta conexión. Intenta más tarde.');
        const nombre = String(body.nombre || '').trim().slice(0, 80), tel = String(body.telefono || '').trim(), clave = String(body.clave || '');
        if (nombre.length < 5) return fail(400, 'Escribe nombre y apellido.');
        if (!/^09\d{8}$/.test(tel)) return fail(400, 'Celular no válido (09XXXXXXXX).');
        if (clave.length < MIN_CLAVE || clave.length > 200) return fail(400, `La clave debe tener al menos ${MIN_CLAVE} caracteres.`);
        if (body.acepto !== true) return fail(400, 'Debes aceptar el aviso de privacidad.');
        if (this.sql.exec('SELECT 1 FROM users WHERE usuario=?', tel).toArray().length) return fail(409, 'Ya existe una cuenta con ese celular. Ingresa con tu clave.');
        let p = this.DB.pacientes.find(x => x.telefono === tel);
        if (!p) { p = { id: this.nuevoId('p'), nombre, telefono: tel, email: String(body.email || '').slice(0, 120), notas: '', creado: reloj.hoy(), origen: 'app' }; this.DB.pacientes.push(p); }
        else { p.demo = false; }
        const id = 'u' + rand(8), salt = rand(16);
        this.sql.exec('INSERT INTO users(id,usuario,nombre,hash,salt,rol,ref,created,consent) VALUES(?,?,?,?,?,?,?,?,?)', id, tel, nombre, await hashPass(clave, salt), salt, 'paciente', p.id, Date.now(), JSON.stringify({ version: AVISO_VERSION, fecha: new Date().toISOString() }));
        this.persistir();
        const cookie = await this.sesion(id, secure);
        return json(this.estado({ id, usuario: tel, nombre, rol: 'paciente', ref: p.id }), 200, { 'set-cookie': cookie });
      }
      if (path === '/salir' && request.method === 'POST') {
        const raw = this.tokenFrom(request); if (raw) this.sql.exec('DELETE FROM sessions WHERE token=?', await sha256(raw));
        return json(this.estado(null), 200, { 'set-cookie': this.salirCookie(secure) });
      }
      const u = await this.yo(request);
      if (path === '/estado') return json(this.estado(u));
      if (!u) return fail(401, 'Tu sesión terminó. Vuelve a ingresar.');

      if (path === '/accion' && request.method === 'POST') {
        if (this.rlAdd('w:' + u.id, 10 * 60e3) > 600) return fail(429, 'Demasiados cambios seguidos. Espera unos minutos.');
        const pendientes = [];
        const ctx = {
          nuevoId: p => this.nuevoId(p),
          crearCuentaDentista: (ref, nombre) => { const c = { usuario: this.usuarioDentista(nombre), clave: claveTemporal(), ref, nombre }; pendientes.push(c); return { usuario: c.usuario, clave: c.clave }; },
          cambiarUsuario: (uu, tel) => { if (this.sql.exec('SELECT 1 FROM users WHERE usuario=? AND id<>?', tel, uu.id).toArray().length) throw new ErrorApp('Ese celular ya tiene otra cuenta.'); this.sql.exec('UPDATE users SET usuario=? WHERE id=?', tel, uu.id); },
          cambiarNombre: (uu, n) => this.sql.exec('UPDATE users SET nombre=? WHERE id=?', n, uu.id)
        };
        const antes = JSON.stringify(this.DB);
        let r;
        try { r = ejecutar(this.DB, this.M, u, String(body.accion || ''), body.datos, ctx); }
        catch (e) { this.DB = JSON.parse(antes); throw e; } // si algo falla, no queda nada a medias
        for (const c of pendientes) { const salt = rand(16); this.sql.exec('INSERT INTO users(id,usuario,nombre,hash,salt,rol,ref,created) VALUES(?,?,?,?,?,?,?,?)', 'u' + rand(8), c.usuario, c.nombre, await hashPass(c.clave, salt), salt, 'dentista', c.ref, Date.now()); }
        this.persistir();
        return json(this.estado(this.sql.exec('SELECT id, usuario, nombre, rol, ref FROM users WHERE id=?', u.id).toArray()[0], r));
      }
      if (path === '/clave' && request.method === 'POST') {
        if (this.rlCount('lf:' + u.usuario, WIN) >= 5) return fail(429, 'Demasiados intentos. Espera 15 minutos.');
        const nueva = String(body.nueva || '');
        if (nueva.length < MIN_CLAVE || nueva.length > 200) return fail(400, `La clave nueva debe tener al menos ${MIN_CLAVE} caracteres.`);
        if (!(await this.checkPass(u.id, body.actual))) { this.rlAdd('lf:' + u.usuario, WIN); return fail(401, 'Tu clave actual no es correcta.'); }
        await this.setClave(u.id, nueva);
        this.sql.exec('DELETE FROM sessions WHERE uid=?', u.id);
        return json(this.estado(u), 200, { 'set-cookie': await this.sesion(u.id, secure) });
      }
      if (path === '/usuario-reset' && request.method === 'POST') {
        if (u.rol !== 'admin') return fail(403, 'Solo el administrador.');
        const t = this.sql.exec('SELECT id, nombre FROM users WHERE id=?', String(body.id || '')).toArray()[0];
        if (!t) return fail(404, 'No existe.');
        const clave = claveTemporal(); await this.setClave(t.id, clave);
        this.sql.exec('DELETE FROM sessions WHERE uid=?', t.id);
        return json(this.estado(u, { clave, nombre: t.nombre }));
      }
      if (path === '/limpiar' && request.method === 'POST') {
        if (u.rol !== 'admin') return fail(403, 'Solo el administrador.');
        const nuevoUs = String(body.usuario || '').trim().toLowerCase(), clave = String(body.clave || '');
        if (!/^[a-z0-9._-]{3,40}$/.test(nuevoUs)) return fail(400, 'El usuario debe tener de 3 a 40 letras o números, sin espacios.');
        if (clave.length < 8) return fail(400, 'La clave del administrador debe tener al menos 8 caracteres.');
        if (this.sql.exec('SELECT 1 FROM users WHERE usuario=? AND id<>?', nuevoUs, u.id).toArray().length && !this.sql.exec("SELECT 1 FROM users WHERE usuario=? AND demo=1", nuevoUs).toArray().length) return fail(409, 'Ese usuario ya existe.');
        const r = ejecutar(this.DB, this.M, u, 'demo.limpiar', {}, { nuevoId: p => this.nuevoId(p) });
        this.sql.exec('DELETE FROM sessions WHERE uid IN (SELECT id FROM users WHERE demo=1 AND id<>?)', u.id);
        this.sql.exec('DELETE FROM users WHERE demo=1 AND id<>?', u.id);
        for (const id of r.dentistasBorrados.concat(r.pacientesBorrados)) this.sql.exec('DELETE FROM users WHERE ref=? AND id<>?', id, u.id);
        this.sql.exec('UPDATE users SET usuario=?, demo=0 WHERE id=?', nuevoUs, u.id);
        await this.setClave(u.id, clave);
        const cuentas = [];
        for (const d of this.sql.exec("SELECT id, usuario, nombre FROM users WHERE demo=2").toArray()) { const c = claveTemporal(); await this.setClave(d.id, c); this.sql.exec('UPDATE users SET demo=0 WHERE id=?', d.id); this.sql.exec('DELETE FROM sessions WHERE uid=?', d.id); cuentas.push({ nombre: d.nombre, usuario: d.usuario, clave: c }); }
        this.persistir();
        return json(this.estado(this.sql.exec('SELECT id, usuario, nombre, rol, ref FROM users WHERE id=?', u.id).toArray()[0], { cuentas }));
      }
      if (path === '/respaldo' && request.method === 'POST') {
        if (u.rol !== 'admin') return fail(403, 'Solo el administrador.');
        return json({ app: 'consultorio-dental', fecha: new Date().toISOString(), usuarios: this.sql.exec('SELECT id, usuario, nombre, rol, ref, created, consent FROM users').toArray(), datos: this.DB });
      }
      if (path === '/cuenta/datos' && request.method === 'POST') {
        if (this.rlAdd('exp:' + u.id, 3600e3) > 10) return fail(429, 'Intenta más tarde.');
        const cuenta = this.sql.exec('SELECT usuario, nombre, rol, created, consent FROM users WHERE id=?', u.id).toArray()[0];
        const p = this.DB.pacientes.find(x => x.id === u.ref) || null;
        return json({ exportado: new Date().toISOString(), cuenta, ficha: p, turnos: p ? this.DB.turnos.filter(t => t.pacienteId === p.id) : [], emergencias: p ? (this.DB.emergencias || []).filter(e => e.pacienteId === p.id) : [] });
      }
      if (path === '/cuenta/eliminar' && request.method === 'POST') {
        if (u.rol !== 'paciente') return fail(409, 'Las cuentas del consultorio las da de baja el administrador.');
        if (this.rlCount('lf:' + u.usuario, WIN) >= 5) return fail(429, 'Demasiados intentos. Espera 15 minutos.');
        if (!(await this.checkPass(u.id, body.clave))) { this.rlAdd('lf:' + u.usuario, WIN); return fail(401, 'La clave no es correcta.'); }
        const p = this.DB.pacientes.find(x => x.id === u.ref);
        if (p) {
          Object.assign(p, { nombre: 'Paciente eliminado', telefono: '', email: '', notas: '', eliminado: reloj.hoy() });
          for (const t of this.DB.turnos) if (t.pacienteId === p.id) { t.notaPaciente = ''; if (t.estado === 'reservado') { t.estado = 'cancelado'; t.canceladoPor = 'cuenta eliminada'; } }
          this.DB.emergencias = (this.DB.emergencias || []).filter(e => e.pacienteId !== p.id);
        }
        this.sql.exec('DELETE FROM sessions WHERE uid=?', u.id); this.sql.exec('DELETE FROM users WHERE id=?', u.id);
        this.persistir();
        return json(this.estado(null), 200, { 'set-cookie': this.salirCookie(secure) });
      }
      return fail(404, 'No existe');
    } catch (e) {
      if (e instanceof ErrorApp) return fail(e.status, e.message);
      console.error('api', path, e && e.stack || e);
      return fail(500, 'Ocurrió un error en el servidor. Intenta de nuevo.');
    }
  }
}
