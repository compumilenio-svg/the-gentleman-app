// The Gentleman en Cloudflare Workers.
// Un Worker sirve la app (carpeta public/) y la API /api/*.
// Todos los datos viven en un Durable Object con SQLite (no hay que crear base de datos a mano).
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

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const fail = (status, message, code) => json({ error: message, code: code || 'error' }, status);
const SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
const FIELD = /^[A-Za-z0-9_]{1,60}$/;
const COOKIE = 'tg_s';
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const phone = t => String(t || '').replace(/\D/g, '');
const ALF = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from(crypto.getRandomValues(new Uint32Array(6)), x => ALF[x % ALF.length]).join('');
const today = () => new Date().toISOString().slice(0, 10);

async function hashPass(pass, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}
function splitPath(path) {
  const p = String(path || '').split('/');
  if (!p.length || p.length > 16 || !p.every(s => SEG.test(s) && s !== '.' && s !== '..')) return null;
  return p;
}

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.env = env;
    this.fails = new Map();
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, telefono TEXT UNIQUE, nombre TEXT, hash TEXT, salt TEXT, admin INTEGER DEFAULT 0, created INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT, expires INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS docs(path TEXT PRIMARY KEY, col TEXT, id TEXT, data TEXT, v INTEGER)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS docs_col ON docs(col)`);
  }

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
    for (const [f, op, v] of where || []) {
      if (!FIELD.test(f) || !['==', '>=', '<=', '>', '<', '!='].includes(op)) throw new Error('filtro no válido');
      q += ` AND json_extract(data, '$.${f}') ${op === '==' ? '=' : op} ?`;
      args.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
    }
    return this.sql.exec(q + ' ORDER BY id LIMIT 3000', ...args).toArray().map(r => ({ id: r.id, data: JSON.parse(r.data) }));
  }

  /* ---------- sesión ---------- */
  me(request) {
    const c = request.headers.get('cookie') || '';
    const m = c.match(new RegExp(COOKIE + '=([a-f0-9]{64})'));
    if (!m) return null;
    const s = this.sql.exec('SELECT uid, expires FROM sessions WHERE token=?', m[1]).toArray()[0];
    if (!s || s.expires < Date.now()) return null;
    const u = this.sql.exec('SELECT id, telefono, nombre, admin FROM users WHERE id=?', s.uid).toArray()[0];
    return u ? { uid: u.id, telefono: u.telefono, nombre: u.nombre, admin: !!u.admin } : null;
  }
  startSession(uid, secure) {
    const token = rand(32);
    const days = 180;
    this.sql.exec('INSERT INTO sessions(token,uid,expires) VALUES(?,?,?)', token, uid, Date.now() + days * 864e5);
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure ? '; Secure' : ''}`;
  }
  isAdminPhone(tel) {
    const list = String(this.env.ADMIN_TELEFONOS || '').split(',').map(phone).filter(Boolean);
    if (list.length) return list.includes(tel);
    return this.sql.exec('SELECT COUNT(*) AS n FROM users WHERE admin=1').toArray()[0].n === 0; // el primero en registrarse administra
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
      if (sub === 'services' || sub === 'staff') return sub === 'staff' ? { nombre: data.nombre, especialidad: data.especialidad, color: data.color, dias: data.dias, activo: data.activo } : data;
      if (sub === 'clients') return p[3] === u.uid ? data : null;
      if (sub === 'bookings') return data.uid === u.uid ? data : { fecha: data.fecha, ini: data.ini, duracion: data.duracion, barberoId: data.barberoId, estado: data.estado };
      return null;
    }
    return null;
  }
  canWrite(p, op, data, u) {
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
    if (role === 'dueno' || role === 'admin') return true;
    if (role === 'barbero') {
      if (sub === 'services' || sub === 'cashdays') return false;
      if (sub === 'staff') return p[3] === u.uid && op === 'update' && Object.keys(data || {}).every(k => ['activo', 'nombre', 'telefono'].includes(k));
      if (op === 'delete') return false;
      return ['clients', 'bookings', 'sales'].includes(sub);
    }
    if (role === 'cliente') {
      if (sub === 'clients') return p[3] === u.uid && op !== 'delete';
      if (sub === 'bookings') {
        const prev = this.getDoc(p.join('/'));
        if (op === 'set' && !prev) return data && data.uid === u.uid && data.estado === 'reservada';
        if (op === 'update' && prev && prev.uid === u.uid) return Object.keys(data).every(k => k === 'estado' || k === 'canceladoPor') && data.estado === 'cancelada';
      }
      return false;
    }
    return false;
  }
  validBooking(p, data) {
    // evita dos turnos cruzados para el mismo barbero
    if (p[0] !== 'shops' || p[2] !== 'bookings' || !data || data.estado === 'cancelada' || !data.fecha || data.ini == null) return true;
    const others = this.queryCol(`shops/${p[1]}/bookings`, [['fecha', '==', data.fecha], ['barberoId', '==', data.barberoId]]);
    return !others.some(o => o.id !== p[3] && o.data.estado !== 'cancelada' && data.ini < o.data.ini + Number(o.data.duracion) && o.data.ini < data.ini + Number(data.duracion));
  }

  /* ---------- API ---------- */
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, '');
    const secure = url.protocol === 'https:';
    let body = {};
    if (request.method !== 'GET') { try { body = await request.json(); } catch (e) { body = {}; } }
    try {
      if (path === '/auth/registro' && request.method === 'POST') {
        const tel = phone(body.telefono), nombre = String(body.nombre || '').trim().slice(0, 80), clave = String(body.clave || '');
        if (tel.length < 7) return fail(400, 'Escribe un teléfono válido');
        if (!nombre) return fail(400, 'Escribe tu nombre');
        if (clave.length < 4) return fail(400, 'La clave debe tener al menos 4 caracteres');
        if (this.sql.exec('SELECT id FROM users WHERE telefono=?', tel).toArray().length) return fail(409, 'Ese teléfono ya tiene cuenta. Inicia sesión.');
        const id = 'u' + rand(8), salt = rand(16), admin = this.isAdminPhone(tel) ? 1 : 0;
        this.sql.exec('INSERT INTO users(id,telefono,nombre,hash,salt,admin,created) VALUES(?,?,?,?,?,?,?)', id, tel, nombre, await hashPass(clave, salt), salt, admin, Date.now());
        this.putDoc(`data/users/${id}/profile`, { nombre, telefono: String(body.telefono).trim(), actualizado: new Date().toISOString() });
        return json({ ok: true }, 200, { 'set-cookie': this.startSession(id, secure) });
      }
      if (path === '/auth/entrar' && request.method === 'POST') {
        const tel = phone(body.telefono);
        const f = this.fails.get(tel);
        if (f && f.n >= 5 && Date.now() - f.t < 10 * 60e3) return fail(429, 'Demasiados intentos. Espera 10 minutos.');
        const u = this.sql.exec('SELECT id, hash, salt FROM users WHERE telefono=?', tel).toArray()[0];
        if (!u || (await hashPass(String(body.clave || ''), u.salt)) !== u.hash) {
          this.fails.set(tel, { n: (f && Date.now() - f.t < 10 * 60e3 ? f.n : 0) + 1, t: Date.now() });
          return fail(401, 'Teléfono o clave incorrectos');
        }
        this.fails.delete(tel);
        return json({ ok: true }, 200, { 'set-cookie': this.startSession(u.id, secure) });
      }
      if (path === '/auth/salir' && request.method === 'POST') {
        const m = (request.headers.get('cookie') || '').match(new RegExp(COOKIE + '=([a-f0-9]{64})'));
        if (m) this.sql.exec('DELETE FROM sessions WHERE token=?', m[1]);
        return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0` });
      }
      const u = this.me(request);
      if (path === '/auth/yo') return json(u ? { uid: u.uid, nombre: u.nombre, admin: u.admin } : { uid: null });
      if (!u) return fail(401, 'Inicia sesión', 'auth');

      if (path === '/doc' && request.method === 'GET') {
        const p = splitPath(url.searchParams.get('path'));
        if (!p || p.length % 2) return fail(400, 'Ruta no válida');
        const d = this.view(p, this.getDoc(p.join('/')), u);
        return json({ exists: !!d, data: d || undefined });
      }
      if (path === '/doc' && request.method === 'POST') {
        const p = splitPath(body.path);
        const op = body.op;
        if (!p || p.length % 2 || !['set', 'update', 'delete'].includes(op)) return fail(400, 'Ruta no válida');
        const full = p.join('/');
        const cur = this.getDoc(full);
        if (op === 'update' && !cur) return fail(404, 'Ese registro ya no existe');
        if (op !== 'delete' && (typeof body.data !== 'object' || !body.data || JSON.stringify(body.data).length > 200000)) return fail(400, 'Datos no válidos');
        if (!this.canWrite(p, op, body.data, u)) return fail(403, 'No tienes permiso para este cambio', 'denied');
        if (op === 'delete') { this.delDoc(full); return json({ ok: true }); }
        const next = op === 'update' ? { ...cur, ...body.data } : body.data;
        if (!this.validBooking(p, next)) return fail(409, 'Ese barbero ya tiene un turno que se cruza con esa hora');
        this.putDoc(full, next);
        return json({ ok: true });
      }
      if (path === '/query' && request.method === 'POST') {
        const p = splitPath(body.col);
        if (!p || p.length % 2 === 0) return fail(400, 'Colección no válida');
        const where = Array.isArray(body.where) ? body.where.slice(0, 10) : [];
        if (p.length === 1) {
          if (['plans', 'renewals', 'config'].includes(p[0]) && !u.admin) return json({ docs: [] });
          if (p[0] === 'shops' && !u.admin) {
            const own = where.length === 1 && where[0][0] === 'ownerId' && where[0][2] === u.uid;
            const byCode = where.length === 1 && (where[0][0] === 'codigo' || where[0][0] === 'codigoEquipo') && where[0][1] === '==';
            if (!own && !byCode) return json({ docs: [] });
            if (byCode) return json({ docs: this.queryCol('shops', where).map(r => ({ id: r.id, data: {} })) });
          }
        }
        const col = p.join('/');
        const docs = this.queryCol(col, where).map(r => ({ id: r.id, data: this.view([...p, r.id], r.data, u) })).filter(r => r.data);
        return json({ docs });
      }
      if (path === '/unirme' && request.method === 'POST') {
        const code = String(body.codigo || '').trim().toUpperCase();
        let rol = 'cliente';
        let hit = this.queryCol('shops', [['codigo', '==', code]])[0];
        if (!hit) { hit = this.queryCol('shops', [['codigoEquipo', '==', code]])[0]; rol = 'barbero'; }
        if (!hit) return fail(404, 'No encontré una barbería con ese código');
        const bid = hit.id, b = 'shops/' + bid;
        const prof = this.getDoc(`data/users/${u.uid}/profile`) || {};
        const nombre = prof.nombre || u.nombre, telefono = prof.telefono || u.telefono;
        if (hit.data.ownerId === u.uid) rol = 'dueno';
        else if (rol === 'barbero') {
          const cur = this.getDoc(`${b}/staff/${u.uid}`);
          const n = this.queryCol(`${b}/staff`, []).length;
          const COL = ['#B9822F', '#3E7D74', '#6C5FA8', '#B04A5A', '#2F6DB5', '#5E7D2F'];
          this.putDoc(`${b}/staff/${u.uid}`, cur ? { ...cur, activo: true } : { uid: u.uid, nombre, telefono, especialidad: '', comision: 40, color: COL[n % COL.length], dias: [1, 2, 3, 4, 5, 6], activo: true, createdAt: new Date().toISOString() });
        } else {
          const cur = this.getDoc(`${b}/clients/${u.uid}`);
          this.putDoc(`${b}/clients/${u.uid}`, cur ? { ...cur, nombre, telefono, uid: u.uid } : { uid: u.uid, nombre, telefono, nacimiento: prof.nacimiento || '', notas: '', visitas: 0, gasto: 0, origen: 'app', createdAt: new Date().toISOString() });
        }
        const mis = this.getDoc(`data/users/${u.uid}/mis`) || { barberias: {} };
        mis.barberias = { ...(mis.barberias || {}), [bid]: { rol, desde: today() } };
        this.putDoc(`data/users/${u.uid}/mis`, mis);
        return json({ ok: true, bid, rol, nombre: hit.data.nombre });
      }
      if (path === '/nombres' && request.method === 'POST') {
        if (!u.admin) return json({});
        const out = {};
        for (const id of (body.ids || []).slice(0, 200)) { const r = this.sql.exec('SELECT nombre, telefono FROM users WHERE id=?', String(id)).toArray()[0]; if (r) out[id] = { name: r.nombre, telefono: r.telefono }; }
        return json(out);
      }
      if (path === '/admin/clave' && request.method === 'POST') {
        if (!u.admin) return fail(403, 'Solo el administrador');
        const tel = phone(body.telefono), clave = String(body.clave || '');
        if (clave.length < 4) return fail(400, 'La clave debe tener al menos 4 caracteres');
        const r = this.sql.exec('SELECT id FROM users WHERE telefono=?', tel).toArray()[0];
        if (!r) return fail(404, 'No hay cuenta con ese teléfono');
        const salt = rand(16);
        this.sql.exec('UPDATE users SET hash=?, salt=? WHERE id=?', await hashPass(clave, salt), salt, r.id);
        this.sql.exec('DELETE FROM sessions WHERE uid=?', r.id);
        return json({ ok: true });
      }
      return fail(404, 'No existe');
    } catch (e) {
      return fail(500, 'Error del servidor: ' + (e && e.message ? e.message : 'desconocido'));
    }
  }
}
