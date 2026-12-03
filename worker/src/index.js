// The Gentleman en Cloudflare Workers.
// Un Worker sirve la app (carpeta public/) y la API /api/*.
// Todos los datos viven en un Durable Object con SQLite (no hay que crear base de datos a mano).
// Seguridad: ver SEGURIDAD.md (permisos por barbería, límites de intentos, sesiones, datos personales).
import { DurableObject } from 'cloudflare:workers';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const stub = env.STORE.get(env.STORE.idFromName('principal'));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

const SEC_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'strict-transport-security': 'max-age=31536000; includeSubDomains'
};
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...SEC_HEADERS, ...headers } });
const fail = (status, message, code) => json({ error: message, code: code || 'error' }, status);
const SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
const FIELD = /^[A-Za-z0-9_]{1,60}$/;
const CODE = /^[A-Z0-9]{4,16}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COOKIE = 'tg_s';
const SESSION_DAYS = 180;
const MIN_CLAVE = 6;
const AVISO_VERSION = '2026-12';
const SHOP_SUBS = ['services', 'staff', 'clients', 'bookings', 'sales', 'cashdays'];
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const phone = t => String(t || '').replace(/\D/g, '');
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
// Fecha de hoy en Ecuador (UTC-5, sin horario de verano).
const todayEC = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const sameStr = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };

async function hashPass(pass, salt) {
  // PBKDF2-SHA256. 100.000 iteraciones es el máximo que permite Cloudflare Workers.
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}
function splitPath(path) {
  const p = String(path || '').split('/');
  if (!p.length || p.length > 16 || !p.every(s => SEG.test(s) && s !== '.' && s !== '..')) return null;
  return p;
}
// Solo se aceptan las rutas que usa la app. Cualquier otra se rechaza.
function validDocPath(p) {
  if (!p) return false;
  const [c0] = p;
  if (c0 === 'config' || c0 === 'plans' || c0 === 'renewals') return p.length === 2;
  if (c0 === 'data') return p.length === 4 && p[1] === 'users';
  if (c0 === 'shops') return p.length === 2 || (p.length === 4 && SHOP_SUBS.includes(p[2]));
  return false;
}
function validColPath(p) {
  if (!p) return false;
  if (p.length === 1) return ['config', 'plans', 'renewals', 'shops'].includes(p[0]);
  if (p[0] === 'data') return p.length === 3 && p[1] === 'users';
  if (p[0] === 'shops') return p.length === 3 && SHOP_SUBS.includes(p[2]);
  return false;
}

/* ---------- Entrar con Google ----------
   Se usa solo para identificar a la persona (nombre y correo verificados por Google).
   La app recibe un "ID token" firmado por Google y lo verifica aquí con las llaves públicas de Google.
   No se pide acceso a Gmail, contactos ni nada más, y no hace falta clave secreta. */
let googleKeys = { keys: [], until: 0 };
async function googleCerts(env) {
  if (googleKeys.until > Date.now()) return googleKeys.keys;
  const r = await fetch(env.GOOGLE_CERTS_URL || 'https://www.googleapis.com/oauth2/v3/certs');
  if (!r.ok) throw new Error('No se pudieron leer las llaves de Google');
  const m = /max-age=(\d+)/.exec(r.headers.get('cache-control') || '');
  googleKeys = { keys: (await r.json()).keys || [], until: Date.now() + Math.min(Number(m ? m[1] : 3600), 86400) * 1000 };
  return googleKeys.keys;
}
const b64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '=')), c => c.charCodeAt(0));
async function verifyGoogle(token, env) {
  const clientId = String(env.GOOGLE_CLIENT_ID || '').trim();
  if (!clientId) throw new Error('Entrar con Google no está activado');
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || token.length > 4096) return null;
  let head, pay;
  try { head = JSON.parse(new TextDecoder().decode(b64u(parts[0]))); pay = JSON.parse(new TextDecoder().decode(b64u(parts[1]))); } catch (e) { return null; }
  if (head.alg !== 'RS256') return null;
  const jwk = (await googleCerts(env)).find(k => k.kid === head.kid);
  if (!jwk) { googleKeys.until = 0; return null; }
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  const now = Date.now() / 1000;
  if (!ok || !['accounts.google.com', 'https://accounts.google.com'].includes(pay.iss) || pay.aud !== clientId || !(pay.exp > now) || (pay.iat && pay.iat > now + 300) || !pay.sub) return null;
  if (pay.email && pay.email_verified !== true && pay.email_verified !== 'true') return null;
  return { sub: String(pay.sub), email: String(pay.email || '').slice(0, 200), nombre: String(pay.name || pay.given_name || '').trim().slice(0, 80) };
}

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.env = env;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, telefono TEXT UNIQUE, nombre TEXT, hash TEXT, salt TEXT, admin INTEGER DEFAULT 0, created INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT, expires INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS docs(path TEXT PRIMARY KEY, col TEXT, id TEXT, data TEXT, v INTEGER)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS docs_col ON docs(col)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS limits(k TEXT PRIMARY KEY, n INTEGER, t INTEGER)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(uid)`);
    const cols = this.sql.exec(`PRAGMA table_info(users)`).toArray().map(r => r.name);
    if (!cols.includes('consent')) this.sql.exec(`ALTER TABLE users ADD COLUMN consent TEXT`);
    if (!cols.includes('google_sub')) this.sql.exec(`ALTER TABLE users ADD COLUMN google_sub TEXT`);
    if (!cols.includes('email')) this.sql.exec(`ALTER TABLE users ADD COLUMN email TEXT`);
    this.sql.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_sub)`);
  }

  /* ---------- límites de intentos (persisten aunque el servidor se reinicie) ---------- */
  rlCount(k, win) {
    const r = this.sql.exec('SELECT n, t FROM limits WHERE k=?', k).toArray()[0];
    return r && Date.now() - r.t < win ? r.n : 0;
  }
  rlAdd(k, win) {
    const n = this.rlCount(k, win);
    if (n) this.sql.exec('UPDATE limits SET n=n+1 WHERE k=?', k);
    else this.sql.exec('INSERT INTO limits(k,n,t) VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=1, t=excluded.t', k, Date.now());
    if (Math.random() < 0.02) this.sql.exec('DELETE FROM limits WHERE t<?', Date.now() - 2 * 864e5);
    return n + 1;
  }
  rlClear(k) { this.sql.exec('DELETE FROM limits WHERE k=?', k); }

  /* ---------- documentos ---------- */
  getDoc(path) {
    const r = this.sql.exec('SELECT data FROM docs WHERE path=?', path).toArray()[0];
    return r ? JSON.parse(r.data) : null;
  }
  putDoc(path, data) {
    const p = path.split('/');
    const id = p.pop();
    this.sql.exec('INSERT INTO docs(path,col,id,data,v) VALUES(?,?,?,?,1) ON CONFLICT(path) DO UPDATE SET data=excluded.data, v=v+1', path, p.join('/'), id, JSON.stringify(data));
  }
  delDoc(path) { this.sql.exec('DELETE FROM docs WHERE path=?', path); }
  queryCol(col, where) {
    let q = 'SELECT id, data FROM docs WHERE col=?';
    const args = [col];
    for (const w of where || []) {
      if (!Array.isArray(w)) throw new Error('filtro no válido');
      const [f, op, v] = w;
      if (!FIELD.test(f) || !['==', '>=', '<=', '>', '<', '!='].includes(op) || (v !== null && typeof v === 'object')) throw new Error('filtro no válido');
      q += ` AND json_extract(data, '$.${f}') ${op === '==' ? '=' : op} ?`;
      args.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
    }
    return this.sql.exec(q + ' ORDER BY id LIMIT 3000', ...args).toArray().map(r => ({ id: r.id, data: JSON.parse(r.data) }));
  }

  /* ---------- sesión ---------- */
  tokenFrom(request) {
    const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})'));
    return m ? m[1] : null;
  }
  async me(request) {
    const raw = this.tokenFrom(request);
    if (!raw) return null;
    const th = await sha256(raw);
    let s = this.sql.exec('SELECT uid, expires FROM sessions WHERE token=?', th).toArray()[0];
    if (!s) { // sesiones antiguas guardadas sin cifrar: se migran al primer uso
      s = this.sql.exec('SELECT uid, expires FROM sessions WHERE token=?', raw).toArray()[0];
      if (s) this.sql.exec('UPDATE sessions SET token=? WHERE token=?', th, raw);
    }
    if (!s || s.expires < Date.now()) return null;
    const u = this.sql.exec('SELECT id, telefono, nombre, admin, consent, google_sub, hash FROM users WHERE id=?', s.uid).toArray()[0];
    return u ? { uid: u.id, telefono: u.telefono, nombre: u.nombre, admin: !!u.admin, consent: !!u.consent, google: !!u.google_sub, clave: !!u.hash, th } : null;
  }
  async startSession(uid, secure) {
    const token = rand(32);
    this.sql.exec('INSERT INTO sessions(token,uid,expires) VALUES(?,?,?)', await sha256(token), uid, Date.now() + SESSION_DAYS * 864e5);
    if (Math.random() < 0.05) this.sql.exec('DELETE FROM sessions WHERE expires<?', Date.now());
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
  }
  isAdminPhone(tel) {
    const list = String(this.env.ADMIN_TELEFONOS || '').split(',').map(phone).filter(Boolean);
    if (list.length) return list.includes(tel);
    return this.sql.exec('SELECT COUNT(*) AS n FROM users WHERE admin=1').toArray()[0].n === 0; // el primero en registrarse administra
  }

  /* ---------- plan ---------- */
  // El plan se revisa en el servidor: si venció, la barbería queda en solo lectura.
  planActive(bid, shop) {
    if (!shop) return false;
    if (!shop.createdAt) { shop.createdAt = new Date().toISOString(); this.putDoc('shops/' + bid, shop); }
    const plan = this.getDoc('plans/' + bid);
    const cfg = this.getDoc('config/app') || {};
    const vence = plan && plan.venceEl ? String(plan.venceEl).slice(0, 10) : addDays(String(shop.createdAt).slice(0, 10), Number(cfg.diasPrueba) || 14);
    return todayEC() <= vence;
  }

  /* ---------- permisos ---------- */
  shopRole(bid, u) {
    const shop = this.getDoc('shops/' + bid);
    if (!shop) return { shop: null, role: null };
    if (shop.ownerId === u.uid) return { shop, role: 'dueno' };
    const st = this.getDoc(`shops/${bid}/staff/${u.uid}`);
    if (st && st.activo !== false) return { shop, role: 'barbero' };
    if (this.getDoc(`shops/${bid}/clients/${u.uid}`)) return { shop, role: 'cliente' };
    return { shop, role: u.admin ? 'admin' : null };
  }
  // Devuelve el documento como lo puede ver este usuario, o null si no puede verlo.
  view(p, data, u) {
    if (!data) return null;
    const [c0] = p;
    if (c0 === 'config') return data;
    if (c0 === 'plans') return data;
    if (c0 === 'renewals') return u.admin || (this.getDoc('shops/' + p[1]) || {}).ownerId === u.uid ? data : null;
    if (c0 === 'data') return p[1] === 'users' && p[2] === u.uid ? data : null;
    if (c0 === 'shops') {
      if (p.length === 2) {
        if (data.ownerId === u.uid || u.admin) return data;
        const { role } = this.shopRole(p[1], u);
        const pub = { ...data }; delete pub.codigoEquipo;
        if (!role) { return { nombre: data.nombre }; }
        return pub;
      }
      const { role } = this.shopRole(p[1], u);
      if (!role) return null;
      const sub = p[2];
      if (role === 'dueno' || role === 'admin' || role === 'barbero') return data;
      // cliente
      if (sub === 'services') return data;
      if (sub === 'staff') return { nombre: data.nombre, especialidad: data.especialidad, color: data.color, dias: data.dias, activo: data.activo };
      if (sub === 'clients') return p[3] === u.uid ? data : null;
      if (sub === 'bookings') return data.uid === u.uid ? data : { fecha: data.fecha, ini: data.ini, duracion: data.duracion, barberoId: data.barberoId, estado: data.estado };
      return null;
    }
    return null;
  }
  // Un cliente solo puede filtrar por campos que puede ver; así no puede "adivinar" datos de otros clientes.
  clientWhereOk(sub, where, u) {
    const allowed = { bookings: ['fecha', 'ini', 'duracion', 'barberoId', 'estado'], staff: ['nombre', 'especialidad', 'color', 'activo'], services: null, clients: null }[sub];
    if (allowed === undefined) return false;
    if (allowed === null) return true;
    return where.every(([f, op, v]) => allowed.includes(f) || (sub === 'bookings' && f === 'uid' && op === '==' && v === u.uid));
  }
  canWrite(p, op, data, u, ctx) {
    const [c0] = p;
    if (c0 === 'config' || c0 === 'plans') return u.admin;
    if (c0 === 'renewals') return u.admin || (this.getDoc('shops/' + p[1]) || {}).ownerId === u.uid;
    if (c0 === 'data') return p[1] === 'users' && p[2] === u.uid;
    if (c0 !== 'shops') return false;
    const cur = this.getDoc('shops/' + p[1]);
    if (p.length === 2) {
      if (op === 'delete') return u.admin;
      if (!cur) return op === 'set' && data && data.ownerId === u.uid;
      return (cur.ownerId === u.uid || u.admin) && (!data || !('ownerId' in data) || data.ownerId === cur.ownerId);
    }
    const { role } = this.shopRole(p[1], u);
    const sub = p[2];
    if (role === 'admin' || u.admin) return true;
    if (!role) return false;
    const prev = ctx.cur;
    const active = this.planActive(p[1], cur);
    const keys = Object.keys(data || {});
    // Con el plan vencido solo se permite cancelar turnos y que un barbero se retire.
    const cancelOnly = op === 'update' && sub === 'bookings' && keys.every(k => k === 'estado' || k === 'canceladoPor') && data.estado === 'cancelada';
    const leaveOnly = op === 'update' && sub === 'staff' && p[3] === u.uid && keys.length === 1 && data.activo === false;
    if (!active && !cancelOnly && !leaveOnly) { ctx.reason = 'plan'; return false; }
    if (role === 'dueno') return true;
    if (role === 'barbero') {
      if (sub === 'services' || sub === 'cashdays') return false;
      if (sub === 'staff') return p[3] === u.uid && op === 'update' && keys.every(k => ['activo', 'nombre', 'telefono'].includes(k));
      if (op === 'delete') return false;
      return ['clients', 'bookings', 'sales'].includes(sub);
    }
    if (role === 'cliente') {
      if (sub === 'clients') return p[3] === u.uid && op === 'update' && keys.every(k => ['nombre', 'telefono', 'nacimiento', 'uid'].includes(k)) && (!('uid' in data) || data.uid === u.uid);
      if (sub === 'bookings') {
        if (op === 'set' && !prev) return data && data.uid === u.uid && data.estado === 'reservada' && this.clientBookingOk(p, data, u, ctx);
        if (op === 'update' && prev && prev.uid === u.uid) return cancelOnly;
      }
      return false;
    }
    return false;
  }
  // Reglas para turnos que crea un cliente: fecha y hora con sentido, barbero real y sin acaparar la agenda.
  clientBookingOk(p, d, u, ctx) {
    const hoy = todayEC();
    const ini = Number(d.ini), dur = Number(d.duracion);
    if (!DATE.test(String(d.fecha)) || d.fecha < hoy || d.fecha > addDays(hoy, 120)) { ctx.reason = 'Fecha no válida'; return false; }
    if (!Number.isInteger(ini) || ini < 0 || ini > 1439 || !Number.isFinite(dur) || dur < 5 || dur > 480) { ctx.reason = 'Hora o duración no válida'; return false; }
    const st = this.getDoc(`shops/${p[1]}/staff/${d.barberoId}`);
    if (!st || st.activo === false) { ctx.reason = 'Ese barbero no está disponible'; return false; }
    const mine = this.queryCol(`shops/${p[1]}/bookings`, [['uid', '==', u.uid], ['estado', '==', 'reservada'], ['fecha', '>=', hoy]]);
    if (mine.length >= 5) { ctx.reason = 'Ya tienes 5 turnos reservados en esta barbería'; return false; }
    return true;
  }
  validBooking(p, data) {
    // evita dos turnos cruzados para el mismo barbero
    if (p[0] !== 'shops' || p[2] !== 'bookings' || !data || data.estado === 'cancelada' || !data.fecha || data.ini == null) return true;
    const others = this.queryCol(`shops/${p[1]}/bookings`, [['fecha', '==', data.fecha], ['barberoId', '==', data.barberoId]]);
    return !others.some(o => o.id !== p[3] && o.data.estado !== 'cancelada' && data.ini < o.data.ini + Number(o.data.duracion) && o.data.ini < data.ini + Number(data.duracion));
  }
  codeTaken(code, bid) {
    return ['codigo', 'codigoEquipo'].some(f => this.queryCol('shops', [[f, '==', code]]).some(r => r.id !== bid));
  }

  /* ---------- cuenta: exportar y eliminar (LOPDP) ---------- */
  myData(u) {
    const user = this.sql.exec('SELECT id, telefono, nombre, email, created, consent FROM users WHERE id=?', u.uid).toArray()[0];
    const propios = this.queryCol(`data/users/${u.uid}`, []);
    const mis = this.getDoc(`data/users/${u.uid}/mis`) || { barberias: {} };
    const barberias = {};
    for (const bid of Object.keys(mis.barberias || {})) {
      const b = `shops/${bid}`;
      barberias[bid] = {
        barberia: (this.getDoc(b) || {}).nombre || '',
        fichaCliente: this.getDoc(`${b}/clients/${u.uid}`),
        fichaBarbero: this.getDoc(`${b}/staff/${u.uid}`),
        turnos: this.queryCol(`${b}/bookings`, [['uid', '==', u.uid]]).map(r => r.data)
      };
    }
    return { exportado: new Date().toISOString(), cuenta: { ...user, created: user && new Date(user.created).toISOString() }, documentos: propios, barberias };
  }
  deleteAccount(u) {
    const mis = this.getDoc(`data/users/${u.uid}/mis`) || { barberias: {} };
    for (const bid of Object.keys(mis.barberias || {})) {
      const b = `shops/${bid}`;
      this.delDoc(`${b}/clients/${u.uid}`);
      for (const r of this.queryCol(`${b}/bookings`, [['uid', '==', u.uid]])) {
        const d = { ...r.data, uid: '', clienteNombre: 'Cliente eliminado', telefono: '', notas: '' };
        if (d.estado === 'reservada') d.estado = 'cancelada', d.canceladoPor = 'cuenta eliminada';
        this.putDoc(`${b}/bookings/${r.id}`, d);
      }
      for (const r of this.queryCol(`${b}/sales`, [['clienteId', '==', u.uid]])) this.putDoc(`${b}/sales/${r.id}`, { ...r.data, clienteId: '', clienteNombre: 'Cliente eliminado' });
      const st = this.getDoc(`${b}/staff/${u.uid}`);
      if (st) this.putDoc(`${b}/staff/${u.uid}`, { ...st, nombre: 'Ex barbero', telefono: '', activo: false, bajaPorDueno: true });
    }
    for (const r of this.queryCol(`data/users/${u.uid}`, [])) this.delDoc(`data/users/${u.uid}/${r.id}`);
    this.sql.exec('DELETE FROM sessions WHERE uid=?', u.uid);
    this.sql.exec('DELETE FROM users WHERE id=?', u.uid);
  }
  async checkPass(uid, clave) {
    const r = this.sql.exec('SELECT hash, salt FROM users WHERE id=?', uid).toArray()[0];
    return !!r && !!r.hash && sameStr(await hashPass(String(clave || ''), r.salt), r.hash);
  }

  /* ---------- API ---------- */
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, '');
    const secure = url.protocol === 'https:';
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    let body = {};
    if (request.method !== 'GET') {
      // Protección contra peticiones hechas desde otras páginas (CSRF), incluidas otras apps de *.appmini.app.
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return fail(403, 'Origen no permitido');
      if (!(request.headers.get('content-type') || '').includes('application/json')) return fail(415, 'Formato no válido');
      try { body = await request.json(); } catch (e) { body = {}; }
      if (!body || typeof body !== 'object') body = {};
    }
    try {
      if (path === '/auth/registro' && request.method === 'POST') {
        if (this.rlAdd('reg:' + ip, 3600e3) > 10) return fail(429, 'Demasiadas cuentas creadas desde esta conexión. Intenta más tarde.');
        const tel = phone(body.telefono), nombre = String(body.nombre || '').trim().slice(0, 80), clave = String(body.clave || '');
        if (tel.length < 7 || tel.length > 15) return fail(400, 'Escribe un teléfono válido');
        if (!nombre) return fail(400, 'Escribe tu nombre');
        if (clave.length < MIN_CLAVE || clave.length > 200) return fail(400, `La clave debe tener al menos ${MIN_CLAVE} caracteres`);
        if (body.acepto !== true) return fail(400, 'Debes aceptar el aviso de privacidad para crear tu cuenta');
        if (this.sql.exec('SELECT id FROM users WHERE telefono=?', tel).toArray().length) return fail(409, 'Ese teléfono ya tiene cuenta. Inicia sesión.');
        const id = 'u' + rand(8), salt = rand(16), admin = this.isAdminPhone(tel) ? 1 : 0;
        const consent = JSON.stringify({ version: AVISO_VERSION, fecha: new Date().toISOString() });
        this.sql.exec('INSERT INTO users(id,telefono,nombre,hash,salt,admin,created,consent) VALUES(?,?,?,?,?,?,?,?)', id, tel, nombre, await hashPass(clave, salt), salt, admin, Date.now(), consent);
        this.putDoc(`data/users/${id}/profile`, { nombre, telefono: String(body.telefono).trim().slice(0, 30), actualizado: new Date().toISOString() });
        return json({ ok: true }, 200, { 'set-cookie': await this.startSession(id, secure) });
      }
      if (path === '/auth/entrar' && request.method === 'POST') {
        const tel = phone(body.telefono);
        const WIN = 15 * 60e3;
        if (this.rlCount('lf:' + tel, WIN) >= 5 || this.rlCount('li:' + ip, WIN) >= 30) return fail(429, 'Demasiados intentos. Espera 15 minutos.');
        const u = this.sql.exec('SELECT id, hash, salt FROM users WHERE telefono=?', tel).toArray()[0];
        const h = await hashPass(String(body.clave || '').slice(0, 200), u ? u.salt : 'sin-cuenta'); // mismo tiempo exista o no la cuenta
        if (!u || !sameStr(h, u.hash)) {
          this.rlAdd('lf:' + tel, WIN); this.rlAdd('li:' + ip, WIN);
          return fail(401, 'Teléfono o clave incorrectos');
        }
        this.rlClear('lf:' + tel);
        return json({ ok: true }, 200, { 'set-cookie': await this.startSession(u.id, secure) });
      }
      if (path === '/auth/google' && request.method === 'POST') {
        if (this.rlAdd('gi:' + ip, 15 * 60e3) > 40) return fail(429, 'Demasiados intentos. Espera 15 minutos.');
        const g = await verifyGoogle(body.credential, this.env);
        if (!g) return fail(401, 'No se pudo confirmar tu cuenta de Google. Intenta de nuevo.', 'google');
        const found = this.sql.exec('SELECT id FROM users WHERE google_sub=?', g.sub).toArray()[0];
        if (found) {
          if (g.email) this.sql.exec('UPDATE users SET email=? WHERE id=?', g.email, found.id);
          return json({ ok: true }, 200, { 'set-cookie': await this.startSession(found.id, secure) });
        }
        // Primera vez: falta el teléfono (WhatsApp) y aceptar el aviso de privacidad.
        if (body.telefono === undefined) return json({ nuevo: true, nombre: g.nombre });
        if (this.rlAdd('reg:' + ip, 3600e3) > 10) return fail(429, 'Demasiadas cuentas creadas desde esta conexión. Intenta más tarde.');
        const tel = phone(body.telefono), nombre = g.nombre || String(body.nombre || '').trim().slice(0, 80);
        if (tel.length < 7 || tel.length > 15) return fail(400, 'Escribe un teléfono válido');
        if (!nombre) return fail(400, 'Escribe tu nombre');
        if (body.acepto !== true) return fail(400, 'Debes aceptar el aviso de privacidad para crear tu cuenta');
        if (this.sql.exec('SELECT id FROM users WHERE telefono=?', tel).toArray().length) return fail(409, 'Ese teléfono ya tiene cuenta. Entra con tu teléfono y clave, y luego toca "Vincular con Google" en Mi cuenta y privacidad.');
        const id = 'u' + rand(8), admin = this.isAdminPhone(tel) ? 1 : 0;
        const consent = JSON.stringify({ version: AVISO_VERSION, fecha: new Date().toISOString() });
        this.sql.exec('INSERT INTO users(id,telefono,nombre,hash,salt,admin,created,consent,google_sub,email) VALUES(?,?,?,NULL,NULL,?,?,?,?,?)', id, tel, nombre, admin, Date.now(), consent, g.sub, g.email);
        this.putDoc(`data/users/${id}/profile`, { nombre, telefono: String(body.telefono).trim().slice(0, 30), actualizado: new Date().toISOString() });
        return json({ ok: true }, 200, { 'set-cookie': await this.startSession(id, secure) });
      }
      if (path === '/auth/salir' && request.method === 'POST') {
        const raw = this.tokenFrom(request);
        if (raw) this.sql.exec('DELETE FROM sessions WHERE token=? OR token=?', await sha256(raw), raw);
        return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}` });
      }
      const u = await this.me(request);
      const gid = String(this.env.GOOGLE_CLIENT_ID || '').trim();
      if (path === '/auth/yo') return json(u ? { uid: u.uid, nombre: u.nombre, admin: u.admin, consent: u.consent, google: u.google, clave: u.clave, googleClientId: gid } : { uid: null, googleClientId: gid });
      if (!u) return fail(401, 'Inicia sesión', 'auth');

      if (path === '/auth/clave' && request.method === 'POST') {
        if (this.rlCount('lf:' + u.telefono, 15 * 60e3) >= 5) return fail(429, 'Demasiados intentos. Espera 15 minutos.');
        const nueva = String(body.nueva || '');
        if (nueva.length < MIN_CLAVE || nueva.length > 200) return fail(400, `La clave nueva debe tener al menos ${MIN_CLAVE} caracteres`);
        if (u.clave && !(await this.checkPass(u.uid, body.actual))) { this.rlAdd('lf:' + u.telefono, 15 * 60e3); return fail(401, 'Tu clave actual no es correcta'); }
        const salt = rand(16);
        this.sql.exec('UPDATE users SET hash=?, salt=? WHERE id=?', await hashPass(nueva, salt), salt, u.uid);
        this.sql.exec('DELETE FROM sessions WHERE uid=?', u.uid); // cierra la sesión en todos los demás equipos
        return json({ ok: true }, 200, { 'set-cookie': await this.startSession(u.uid, secure) });
      }
      if (path === '/cuenta/google' && request.method === 'POST') {
        const g = await verifyGoogle(body.credential, this.env);
        if (!g) return fail(401, 'No se pudo confirmar tu cuenta de Google.');
        const other = this.sql.exec('SELECT id FROM users WHERE google_sub=?', g.sub).toArray()[0];
        if (other && other.id !== u.uid) return fail(409, 'Esa cuenta de Google ya está vinculada a otro teléfono.');
        this.sql.exec('UPDATE users SET google_sub=?, email=? WHERE id=?', g.sub, g.email, u.uid);
        return json({ ok: true });
      }
      if (path === '/cuenta/consentir' && request.method === 'POST') {
        if (body.acepto !== true) return fail(400, 'Debes aceptar el aviso de privacidad');
        this.sql.exec('UPDATE users SET consent=? WHERE id=?', JSON.stringify({ version: AVISO_VERSION, fecha: new Date().toISOString() }), u.uid);
        return json({ ok: true });
      }
      if (path === '/cuenta/datos' && request.method === 'POST') {
        if (this.rlAdd('exp:' + u.uid, 3600e3) > 10) return fail(429, 'Intenta más tarde');
        return json(this.myData(u));
      }
      if (path === '/cuenta/eliminar' && request.method === 'POST') {
        if (this.rlCount('lf:' + u.telefono, 15 * 60e3) >= 5) return fail(429, 'Demasiados intentos. Espera 15 minutos.');
        if (u.clave ? !(await this.checkPass(u.uid, body.clave)) : body.confirmar !== 'ELIMINAR') { this.rlAdd('lf:' + u.telefono, 15 * 60e3); return fail(401, u.clave ? 'La clave no es correcta' : 'Escribe ELIMINAR para confirmar'); }
        if (this.queryCol('shops', [['ownerId', '==', u.uid]]).length) return fail(409, 'Eres dueño de una barbería. Escribe al administrador de la app para cerrarla antes de eliminar tu cuenta.');
        if (u.admin) return fail(409, 'La cuenta del administrador no se puede eliminar desde aquí.');
        this.deleteAccount(u);
        return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}` });
      }

      if (path === '/doc' && request.method === 'GET') {
        const p = splitPath(url.searchParams.get('path'));
        if (!validDocPath(p)) return fail(400, 'Ruta no válida');
        const d = this.view(p, this.getDoc(p.join('/')), u);
        return json({ exists: !!d, data: d || undefined });
      }
      if (path === '/doc' && request.method === 'POST') {
        const p = splitPath(body.path);
        const op = body.op;
        if (!validDocPath(p) || !['set', 'update', 'delete'].includes(op)) return fail(400, 'Ruta no válida');
        if (this.rlAdd('w:' + u.uid, 10 * 60e3) > 600) return fail(429, 'Demasiados cambios seguidos. Espera unos minutos.');
        const full = p.join('/');
        const cur = this.getDoc(full);
        if (op === 'update' && !cur) return fail(404, 'Ese registro ya no existe');
        if (op !== 'delete' && (typeof body.data !== 'object' || !body.data || Array.isArray(body.data) || JSON.stringify(body.data).length > 200000)) return fail(400, 'Datos no válidos');
        const ctx = { cur };
        if (!this.canWrite(p, op, body.data, u, ctx)) {
          if (ctx.reason === 'plan') return fail(403, 'El plan de esta barbería venció. El dueño debe renovarlo para seguir haciendo cambios.', 'plan');
          return fail(403, ctx.reason || 'No tienes permiso para este cambio', 'denied');
        }
        if (op === 'delete') { this.delDoc(full); return json({ ok: true }); }
        const next = op === 'update' ? { ...cur, ...body.data } : body.data;
        if (p[0] === 'shops' && p.length === 2) {
          // La fecha de creación (que define la prueba gratis) la pone el servidor y no se puede cambiar.
          next.createdAt = cur && cur.createdAt ? cur.createdAt : new Date().toISOString();
          for (const f of ['codigo', 'codigoEquipo']) {
            if (next[f] == null || (cur && cur[f] === next[f])) continue;
            next[f] = String(next[f]).trim().toUpperCase();
            if (!CODE.test(next[f])) return fail(400, 'Código no válido');
            if (this.codeTaken(next[f], p[1]) || (f === 'codigo' ? next.codigoEquipo : next.codigo) === next[f]) return fail(409, 'Ese código ya está en uso. Intenta otra vez.');
          }
        }
        if (p[0] === 'shops' && p[2] === 'staff') {
          // Si el dueño da de baja a un barbero, el código del equipo ya no le devuelve el acceso.
          if (next.activo === false && p[3] !== u.uid) next.bajaPorDueno = true;
          else if (next.activo !== false && p[3] !== u.uid) delete next.bajaPorDueno;
        }
        if (!this.validBooking(p, next)) return fail(409, 'Ese barbero ya tiene un turno que se cruza con esa hora');
        this.putDoc(full, next);
        return json({ ok: true });
      }
      if (path === '/query' && request.method === 'POST') {
        const p = splitPath(body.col);
        if (!validColPath(p)) return fail(400, 'Colección no válida');
        const where = Array.isArray(body.where) ? body.where.slice(0, 10) : [];
        if (!where.every(w => Array.isArray(w) && w.length === 3 && FIELD.test(String(w[0])))) return fail(400, 'Filtro no válido');
        if (p.length === 1) {
          if (['plans', 'renewals', 'config'].includes(p[0]) && !u.admin) return json({ docs: [] });
          if (p[0] === 'shops' && !u.admin) {
            const own = where.length === 1 && where[0][0] === 'ownerId' && where[0][1] === '==' && where[0][2] === u.uid;
            const byCode = where.length === 1 && (where[0][0] === 'codigo' || where[0][0] === 'codigoEquipo') && where[0][1] === '==';
            if (!own && !byCode) return json({ docs: [] });
            if (byCode) {
              if (this.rlAdd('q:' + u.uid, 3600e3) > 60) return fail(429, 'Demasiados intentos. Intenta más tarde.');
              return json({ docs: this.queryCol('shops', where).map(r => ({ id: r.id, data: {} })) });
            }
          }
        }
        if (p[0] === 'shops' && p.length === 3 && !u.admin) {
          const { role } = this.shopRole(p[1], u);
          if (!role) return json({ docs: [] });
          if (role === 'cliente' && !this.clientWhereOk(p[2], where, u)) return fail(403, 'Filtro no permitido', 'denied');
        }
        const col = p.join('/');
        const docs = this.queryCol(col, where).map(r => ({ id: r.id, data: this.view([...p, r.id], r.data, u) })).filter(r => r.data);
        return json({ docs });
      }
      if (path === '/unirme' && request.method === 'POST') {
        if (this.rlCount('uf:' + u.uid, 3600e3) >= 10 || this.rlCount('ufi:' + ip, 3600e3) >= 30) return fail(429, 'Demasiados códigos incorrectos. Intenta en una hora.');
        const code = String(body.codigo || '').trim().toUpperCase().slice(0, 20);
        let rol = 'cliente';
        let hit = CODE.test(code) && this.queryCol('shops', [['codigo', '==', code]])[0];
        if (!hit) { hit = CODE.test(code) && this.queryCol('shops', [['codigoEquipo', '==', code]])[0]; rol = 'barbero'; }
        if (!hit) { this.rlAdd('uf:' + u.uid, 3600e3); this.rlAdd('ufi:' + ip, 3600e3); return fail(404, 'No encontré una barbería con ese código'); }
        const bid = hit.id, b = 'shops/' + bid;
        const prof = this.getDoc(`data/users/${u.uid}/profile`) || {};
        const nombre = String(prof.nombre || u.nombre).slice(0, 80), telefono = String(prof.telefono || u.telefono).slice(0, 30);
        if (hit.data.ownerId === u.uid) rol = 'dueno';
        else if (rol === 'barbero') {
          const cur = this.getDoc(`${b}/staff/${u.uid}`);
          if (cur && cur.bajaPorDueno) return fail(403, 'El dueño te dio de baja de esta barbería. Pídele que te vuelva a activar.');
          const n = this.queryCol(`${b}/staff`, []).length;
          const COL = ['#B9822F', '#3E7D74', '#6C5FA8', '#B04A5A', '#2F6DB5', '#5E7D2F'];
          this.putDoc(`${b}/staff/${u.uid}`, cur ? { ...cur, activo: true } : { uid: u.uid, nombre, telefono, especialidad: '', comision: 40, color: COL[n % COL.length], dias: [1, 2, 3, 4, 5, 6], activo: true, createdAt: new Date().toISOString() });
        } else {
          const cur = this.getDoc(`${b}/clients/${u.uid}`);
          this.putDoc(`${b}/clients/${u.uid}`, cur ? { ...cur, nombre, telefono, uid: u.uid } : { uid: u.uid, nombre, telefono, nacimiento: prof.nacimiento || '', notas: '', visitas: 0, gasto: 0, origen: 'app', createdAt: new Date().toISOString() });
        }
        const mis = this.getDoc(`data/users/${u.uid}/mis`) || { barberias: {} };
        mis.barberias = { ...(mis.barberias || {}), [bid]: { rol, desde: todayEC() } };
        this.putDoc(`data/users/${u.uid}/mis`, mis);
        return json({ ok: true, bid, rol, nombre: hit.data.nombre });
      }
      if (path === '/nombres' && request.method === 'POST') {
        if (!u.admin) return json({});
        const out = {};
        for (const id of (Array.isArray(body.ids) ? body.ids : []).slice(0, 200)) { const r = this.sql.exec('SELECT nombre, telefono FROM users WHERE id=?', String(id)).toArray()[0]; if (r) out[id] = { name: r.nombre, telefono: r.telefono }; }
        return json(out);
      }
      if (path === '/admin/clave' && request.method === 'POST') {
        if (!u.admin) return fail(403, 'Solo el administrador');
        const tel = phone(body.telefono), clave = String(body.clave || '');
        if (clave.length < MIN_CLAVE || clave.length > 200) return fail(400, `La clave debe tener al menos ${MIN_CLAVE} caracteres`);
        const r = this.sql.exec('SELECT id FROM users WHERE telefono=?', tel).toArray()[0];
        if (!r) return fail(404, 'No hay cuenta con ese teléfono');
        const salt = rand(16);
        this.sql.exec('UPDATE users SET hash=?, salt=? WHERE id=?', await hashPass(clave, salt), salt, r.id);
        this.sql.exec('DELETE FROM sessions WHERE uid=?', r.id);
        this.rlClear('lf:' + tel);
        return json({ ok: true });
      }
      if (path === '/admin/respaldo' && request.method === 'POST') {
        // Copia de todos los datos (sin claves) para guardar fuera de Cloudflare.
        if (!u.admin) return fail(403, 'Solo el administrador');
        const users = this.sql.exec('SELECT id, telefono, nombre, email, admin, created, consent FROM users').toArray();
        const docs = this.sql.exec('SELECT path, data FROM docs ORDER BY path').toArray().map(r => ({ path: r.path, data: JSON.parse(r.data) }));
        return json({ app: 'the-gentleman', fecha: new Date().toISOString(), users, docs });
      }
      return fail(404, 'No existe');
    } catch (e) {
      console.error('api', path, e && e.stack || e);
      return fail(500, 'Ocurrió un error en el servidor. Intenta de nuevo.');
    }
  }
}
