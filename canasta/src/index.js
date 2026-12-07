// Canasta Lista en Cloudflare Workers: lista de compras del hogar, facturas, precios, ofertas y reportes.
// Un Worker sirve la app (public/) y la API /api/*. Los datos viven en un Durable Object con SQLite.
// Seguridad (igual que The Gentleman): claves PBKDF2, sesiones cifradas, límites de intentos, CSRF,
// cada hogar solo ve sus datos, aviso de privacidad, exportar y eliminar cuenta.
import { DurableObject } from 'cloudflare:workers';
import { CATALOGO } from './catalogo.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return env.STORE.get(env.STORE.idFromName('principal')).fetch(request);
    return env.ASSETS.fetch(request);
  }
};

const SEC = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY', 'strict-transport-security': 'max-age=31536000; includeSubDomains' };
const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', ...SEC, ...h } });
const fail = (s, m) => json({ error: m }, s);
const COOKIE = 'cl_s', SESSION_DAYS = 180, MIN_CLAVE = 6, AVISO = '2026-12';
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const phone = t => String(t || '').replace(/\D/g, '');
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const todayEC = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SUPERS = CATALOGO.supermercados.map(s => s.id);
const str = (v, n = 120) => String(v ?? '').trim().slice(0, n);
const num = (v, min = 0, max = 1e6) => { const x = Number(v); return Number.isFinite(x) && x >= min && x <= max ? Math.round(x * 1000) / 1000 : null; };
const sameStr = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
const codigo = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return [...crypto.getRandomValues(new Uint8Array(6))].map(b => A[b % A.length]).join(''); };
async function hashPass(pass, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256));
}

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql; this.env = env;
    const q = s => this.sql.exec(s);
    q(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, telefono TEXT UNIQUE, nombre TEXT, hash TEXT, salt TEXT, admin INTEGER DEFAULT 0, hogar TEXT, rol TEXT, consent TEXT, created INTEGER)`);
    q(`CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT, expires INTEGER)`);
    q(`CREATE TABLE IF NOT EXISTS limits(k TEXT PRIMARY KEY, n INTEGER, t INTEGER)`);
    q(`CREATE TABLE IF NOT EXISTS hogares(id TEXT PRIMARY KEY, nombre TEXT, ciudad TEXT, presupuesto REAL, supers TEXT, codigo TEXT UNIQUE, owner TEXT, created INTEGER)`);
    q(`CREATE TABLE IF NOT EXISTS lista(id TEXT PRIMARY KEY, hogar TEXT, pid TEXT, txt TEXT, q REAL, ok INTEGER, por TEXT, ts INTEGER)`);
    q(`CREATE INDEX IF NOT EXISTS lista_h ON lista(hogar)`);
    q(`CREATE TABLE IF NOT EXISTS facturas(id TEXT PRIMARY KEY, hogar TEXT, clave TEXT, sid TEXT, local TEXT, fecha TEXT, descuento REAL, iva REAL, total REAL, origen TEXT, items TEXT, por TEXT, created INTEGER)`);
    q(`CREATE INDEX IF NOT EXISTS fact_h ON facturas(hogar, fecha)`);
    q(`CREATE TABLE IF NOT EXISTS productos(id TEXT PRIMARY KEY, hogar TEXT, data TEXT)`);
    q(`CREATE TABLE IF NOT EXISTS alias(hogar TEXT, texto TEXT, pid TEXT, PRIMARY KEY(hogar, texto))`);
    q(`CREATE TABLE IF NOT EXISTS pausas(hogar TEXT, pid TEXT, PRIMARY KEY(hogar, pid))`);
    q(`CREATE TABLE IF NOT EXISTS ofertas(id TEXT PRIMARY KEY, data TEXT, created INTEGER)`);
    q(`CREATE TABLE IF NOT EXISTS dias(id TEXT PRIMARY KEY, data TEXT)`);
    if (!this.sql.exec('SELECT COUNT(*) n FROM dias').toArray()[0].n) CATALOGO.dias_oferta.forEach((d, i) => this.sql.exec('INSERT INTO dias VALUES(?,?)', 'd' + i, JSON.stringify(d)));
    if (!this.sql.exec('SELECT COUNT(*) n FROM ofertas').toArray()[0].n) CATALOGO.ofertas.forEach((o, i) => this.sql.exec('INSERT INTO ofertas VALUES(?,?,?)', 'o' + i, JSON.stringify(o), Date.now()));
  }
  rlCount(k, w) { const r = this.sql.exec('SELECT n,t FROM limits WHERE k=?', k).toArray()[0]; return r && Date.now() - r.t < w ? r.n : 0; }
  rlAdd(k, w) { const n = this.rlCount(k, w); if (n) this.sql.exec('UPDATE limits SET n=n+1 WHERE k=?', k); else this.sql.exec('INSERT INTO limits VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=1,t=excluded.t', k, Date.now()); return n + 1; }
  async me(req) {
    const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})'));
    if (!m) return null;
    const s = this.sql.exec('SELECT uid, expires FROM sessions WHERE token=?', await sha256(m[1])).toArray()[0];
    if (!s || s.expires < Date.now()) return null;
    const u = this.sql.exec('SELECT id, telefono, nombre, admin, hogar, rol FROM users WHERE id=?', s.uid).toArray()[0];
    return u ? { ...u, admin: !!u.admin, raw: m[1] } : null;
  }
  async session(uid, secure) {
    const t = rand(32);
    this.sql.exec('INSERT INTO sessions VALUES(?,?,?)', await sha256(t), uid, Date.now() + SESSION_DAYS * 864e5);
    if (Math.random() < 0.05) this.sql.exec('DELETE FROM sessions WHERE expires<?', Date.now());
    return `${COOKIE}=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
  }
  isAdminPhone(tel) {
    const l = String(this.env.ADMIN_TELEFONOS || '').split(',').map(phone).filter(Boolean);
    return l.length ? l.includes(tel) : this.sql.exec('SELECT COUNT(*) n FROM users WHERE admin=1').toArray()[0].n === 0;
  }
  nuevoHogar(uid, nombre) {
    const id = 'h' + rand(8);
    let c; do c = codigo(); while (this.sql.exec('SELECT id FROM hogares WHERE codigo=?', c).toArray().length);
    this.sql.exec('INSERT INTO hogares VALUES(?,?,?,?,?,?,?,?)', id, str(nombre, 80) || 'Mi hogar', 'Quito', 400, JSON.stringify(['SMX', 'AKI', 'MIC', 'SMA', 'TIA']), c, uid, Date.now());
    return id;
  }
  hogar(id) { const h = this.sql.exec('SELECT * FROM hogares WHERE id=?', id).toArray()[0]; return h ? { ...h, supers: JSON.parse(h.supers || '[]') } : null; }
  productos(hid) {
    const propios = this.sql.exec('SELECT data FROM productos WHERE hogar=?', hid).toArray().map(r => JSON.parse(r.data));
    const al = this.sql.exec('SELECT texto, pid FROM alias WHERE hogar=?', hid).toArray();
    return { productos: CATALOGO.productos.concat(propios), alias: al };
  }
  validFactura(b, hid) {
    const sid = SUPERS.includes(b.sid) ? b.sid : null;
    if (!sid) return [null, 'Elige el supermercado'];
    if (!DATE.test(String(b.fecha)) || b.fecha > todayEC() || b.fecha < '2020-01-01') return [null, 'Fecha no válida'];
    const ids = new Set(this.productos(hid).productos.map(p => p.id));
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 300) return [null, 'La factura no tiene productos'];
    const items = [];
    for (const l of b.items) {
      const q = num(l.q, 0.001, 10000), pu = num(l.pu, 0, 100000), d = num(l.descuento || 0, 0, 100000), t = num(l.total, 0, 1e6), iva = num(l.iva || 0, 0, 30);
      if (q == null || pu == null || d == null || t == null || iva == null) return [null, 'Hay una línea con números no válidos'];
      items.push({ pid: ids.has(l.pid) ? l.pid : null, desc: str(l.desc, 120), q, pu, descuento: d, total: t, iva });
    }
    const total = num(b.total, 0, 1e7) ?? items.reduce((a, l) => a + l.total * (1 + l.iva / 100), 0);
    return [{ sid, fecha: b.fecha, local: str(b.local, 80), clave: /^\d{49}$/.test(String(b.clave || '')) ? String(b.clave) : null, descuento: num(b.descuento || 0, 0, 1e6) || items.reduce((a, l) => a + l.descuento, 0), iva: num(b.iva || 0, 0, 1e6) ?? 0, total, items, origen: ['xml_sri', 'manual'].includes(b.origen) ? b.origen : 'manual' }];
  }

  async fetch(request) {
    const url = new URL(request.url), path = url.pathname.replace(/^\/api/, ''), M = request.method;
    const secure = url.protocol === 'https:', ip = request.headers.get('cf-connecting-ip') || 'local';
    let b = {};
    if (M !== 'GET') {
      const o = request.headers.get('origin');
      if (o && o !== url.origin) return fail(403, 'Origen no permitido');
      if (!(request.headers.get('content-type') || '').includes('application/json')) return fail(415, 'Formato no válido');
      try { b = await request.json(); } catch (e) { b = {}; }
      if (!b || typeof b !== 'object') b = {};
    }
    try {
      /* ---------- cuenta ---------- */
      if (path === '/auth/registro' && M === 'POST') {
        if (this.rlAdd('reg:' + ip, 3600e3) > 10) return fail(429, 'Demasiadas cuentas creadas desde esta conexión. Intenta más tarde.');
        const tel = phone(b.telefono), nombre = str(b.nombre, 80), clave = String(b.clave || '');
        if (tel.length < 7 || tel.length > 15) return fail(400, 'Escribe un teléfono válido');
        if (!nombre) return fail(400, 'Escribe tu nombre');
        if (clave.length < MIN_CLAVE || clave.length > 200) return fail(400, `La clave debe tener al menos ${MIN_CLAVE} caracteres`);
        if (b.acepto !== true) return fail(400, 'Debes aceptar el aviso de privacidad');
        if (this.sql.exec('SELECT id FROM users WHERE telefono=?', tel).toArray().length) return fail(409, 'Ese teléfono ya tiene cuenta. Inicia sesión.');
        const id = 'u' + rand(8), salt = rand(16);
        let hogar, rol = 'titular';
        const cod = str(b.codigo, 12).toUpperCase();
        if (cod) {
          if (this.rlAdd('cod:' + ip, 3600e3) > 20) return fail(429, 'Demasiados códigos incorrectos. Intenta en una hora.');
          const h = this.sql.exec('SELECT id FROM hogares WHERE codigo=?', cod).toArray()[0];
          if (!h) return fail(404, 'No encontré un hogar con ese código');
          hogar = h.id; rol = 'miembro';
        } else hogar = this.nuevoHogar(id, 'Hogar de ' + nombre.split(' ')[0]);
        this.sql.exec('INSERT INTO users VALUES(?,?,?,?,?,?,?,?,?,?)', id, tel, nombre, await hashPass(clave, salt), salt, this.isAdminPhone(tel) ? 1 : 0, hogar, rol, JSON.stringify({ version: AVISO, fecha: new Date().toISOString() }), Date.now());
        return json({ ok: true }, 200, { 'set-cookie': await this.session(id, secure) });
      }
      if (path === '/auth/entrar' && M === 'POST') {
        const tel = phone(b.telefono), W = 15 * 60e3;
        if (this.rlCount('lf:' + tel, W) >= 5 || this.rlCount('li:' + ip, W) >= 30) return fail(429, 'Demasiados intentos. Espera 15 minutos.');
        const u = this.sql.exec('SELECT id, hash, salt FROM users WHERE telefono=?', tel).toArray()[0];
        const h = await hashPass(String(b.clave || '').slice(0, 200), u ? u.salt : 'sin-cuenta');
        if (!u || !sameStr(h, u.hash)) { this.rlAdd('lf:' + tel, W); this.rlAdd('li:' + ip, W); return fail(401, 'Teléfono o clave incorrectos'); }
        this.sql.exec('DELETE FROM limits WHERE k=?', 'lf:' + tel);
        return json({ ok: true }, 200, { 'set-cookie': await this.session(u.id, secure) });
      }
      if (path === '/auth/salir' && M === 'POST') {
        const u = await this.me(request); if (u) this.sql.exec('DELETE FROM sessions WHERE token=?', await sha256(u.raw));
        return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}` });
      }
      const u = await this.me(request);
      if (!u) return fail(401, 'Inicia sesión');
      const H = u.hogar, titular = u.rol === 'titular';

      if (path === '/yo' && M === 'GET') {
        const h = this.hogar(H);
        const miembros = this.sql.exec('SELECT id, nombre, rol FROM users WHERE hogar=? ORDER BY created', H).toArray();
        return json({ user: { id: u.id, nombre: u.nombre, telefono: u.telefono, rol: u.rol, admin: u.admin }, hogar: { ...h, codigo: titular ? h.codigo : undefined }, miembros });
      }
      if (path === '/datos' && M === 'GET') {
        const { productos, alias } = this.productos(H);
        const facturas = this.sql.exec('SELECT id, clave, sid, local, fecha, descuento, iva, total, origen, items, por FROM facturas WHERE hogar=? ORDER BY fecha', H).toArray().map(f => ({ ...f, items: JSON.parse(f.items) }));
        const hoy = todayEC();
        const ofertas = this.sql.exec('SELECT id, data FROM ofertas').toArray().map(r => ({ id: r.id, ...JSON.parse(r.data) })).filter(o => !o.hasta || o.hasta >= hoy);
        const dias = this.sql.exec('SELECT id, data FROM dias ORDER BY id').toArray().map(r => ({ id: r.id, ...JSON.parse(r.data) }));
        const pausas = this.sql.exec('SELECT pid FROM pausas WHERE hogar=?', H).toArray().map(r => r.pid);
        return json({ hoy, productos, alias, facturas, ofertas, dias, pausas, supermercados: CATALOGO.supermercados, lista: this.lista(H) });
      }
      if (path === '/lista' && M === 'GET') return json({ lista: this.lista(H) });
      if (path === '/lista' && M === 'POST') {
        const op = b.op;
        if (op === 'add') {
          if (this.sql.exec('SELECT COUNT(*) n FROM lista WHERE hogar=?', H).toArray()[0].n >= 400) return fail(400, 'La lista está muy larga');
          const items = Array.isArray(b.items) ? b.items.slice(0, 200) : [b];
          for (const it of items) {
            const pid = str(it.pid, 40) || null, txt = str(it.txt, 80), q = num(it.q ?? 1, 0, 1000) ?? 1;
            if (!pid && !txt) continue;
            const ex = pid && this.sql.exec('SELECT id, q FROM lista WHERE hogar=? AND pid=? AND ok=0', H, pid).toArray()[0];
            if (ex) this.sql.exec('UPDATE lista SET q=?, ts=? WHERE id=?', it.reemplazar ? q : ex.q + q, Date.now(), ex.id);
            else this.sql.exec('INSERT INTO lista VALUES(?,?,?,?,?,0,?,?)', 'l' + rand(6), H, pid, txt, q, u.nombre.split(' ')[0], Date.now());
          }
        } else if (op === 'upd') {
          const q = b.q == null ? null : num(b.q, 0, 1000);
          if (b.ok != null) this.sql.exec('UPDATE lista SET ok=?, ts=? WHERE id=? AND hogar=?', b.ok ? 1 : 0, Date.now(), str(b.id, 20), H);
          if (q != null) this.sql.exec('UPDATE lista SET q=?, ts=? WHERE id=? AND hogar=?', q, Date.now(), str(b.id, 20), H);
        } else if (op === 'del') this.sql.exec('DELETE FROM lista WHERE id=? AND hogar=?', str(b.id, 20), H);
        else if (op === 'limpiar') this.sql.exec('DELETE FROM lista WHERE hogar=? AND ok=1', H);
        else if (op === 'vaciar') this.sql.exec('DELETE FROM lista WHERE hogar=?', H);
        else return fail(400, 'Operación no válida');
        return json({ lista: this.lista(H) });
      }
      if (path === '/facturas' && M === 'POST') {
        if (this.rlAdd('fx:' + H, 3600e3) > 120) return fail(429, 'Demasiadas facturas en una hora');
        const [f, err] = this.validFactura(b, H);
        if (!f) return fail(400, err);
        if (f.clave && this.sql.exec('SELECT id FROM facturas WHERE hogar=? AND clave=?', H, f.clave).toArray().length) return fail(409, 'Esa factura ya está cargada');
        this.sql.exec('INSERT INTO facturas VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', 'f' + rand(8), H, f.clave, f.sid, f.local, f.fecha, f.descuento, f.iva, f.total, f.origen, JSON.stringify(f.items), u.nombre.split(' ')[0], Date.now());
        // Lo que el usuario emparejó se guarda como alias del hogar.
        for (const l of f.items) if (l.pid && l.desc) this.sql.exec('INSERT INTO alias VALUES(?,?,?) ON CONFLICT(hogar,texto) DO UPDATE SET pid=excluded.pid', H, l.desc.toUpperCase(), l.pid);
        return json({ ok: true });
      }
      const mf = path.match(/^\/facturas\/(f[a-f0-9]{16})$/);
      if (mf && M === 'DELETE') { this.sql.exec('DELETE FROM facturas WHERE id=? AND hogar=?', mf[1], H); return json({ ok: true }); }
      if (path === '/productos' && M === 'POST') {
        const nombre = str(b.nombre, 80); if (!nombre) return fail(400, 'Escribe el nombre');
        const p = { id: 'p' + rand(6), nombre, marca: str(b.marca, 40), categoria: str(b.categoria, 40) || 'Otros', presentacion: num(b.presentacion, 0, 1e4) || 1, unidad: ['kg', 'l', 'unidad'].includes(b.unidad) ? b.unidad : 'unidad', iva: num(b.iva || 0, 0, 30) || 0, alias_factura: [], propio: true };
        this.sql.exec('INSERT INTO productos VALUES(?,?,?)', p.id, H, JSON.stringify(p));
        return json({ producto: p });
      }
      if (path === '/pausa' && M === 'POST') {
        const pid = str(b.pid, 40);
        if (b.pausar) this.sql.exec('INSERT OR IGNORE INTO pausas VALUES(?,?)', H, pid); else this.sql.exec('DELETE FROM pausas WHERE hogar=? AND pid=?', H, pid);
        return json({ ok: true });
      }
      if (path === '/hogar' && M === 'POST') {
        if (!titular) return fail(403, 'Solo el titular del hogar');
        const sup = Array.isArray(b.supers) ? b.supers.filter(s => SUPERS.includes(s)) : null;
        this.sql.exec('UPDATE hogares SET nombre=COALESCE(?,nombre), ciudad=COALESCE(?,ciudad), presupuesto=COALESCE(?,presupuesto), supers=COALESCE(?,supers) WHERE id=?',
          str(b.nombre, 80) || null, str(b.ciudad, 60) || null, num(b.presupuesto, 0, 1e5), sup ? JSON.stringify(sup) : null, H);
        if (b.nuevoCodigo) { let c; do c = codigo(); while (this.sql.exec('SELECT id FROM hogares WHERE codigo=?', c).toArray().length); this.sql.exec('UPDATE hogares SET codigo=? WHERE id=?', c, H); }
        return json({ ok: true });
      }
      if (path === '/hogar/quitar' && M === 'POST') {
        if (!titular) return fail(403, 'Solo el titular del hogar');
        const m = this.sql.exec('SELECT id FROM users WHERE id=? AND hogar=? AND rol=?', str(b.id, 20), H, 'miembro').toArray()[0];
        if (!m) return fail(404, 'No existe');
        this.sql.exec('UPDATE users SET hogar=?, rol=? WHERE id=?', this.nuevoHogar(m.id, 'Mi hogar'), 'titular', m.id);
        return json({ ok: true });
      }
      if (path === '/hogar/unirme' && M === 'POST') {
        if (this.rlAdd('cod:' + u.id, 3600e3) > 10) return fail(429, 'Demasiados intentos. Intenta en una hora.');
        const h = this.sql.exec('SELECT id FROM hogares WHERE codigo=?', str(b.codigo, 12).toUpperCase()).toArray()[0];
        if (!h) return fail(404, 'No encontré un hogar con ese código');
        if (titular && this.sql.exec('SELECT COUNT(*) n FROM users WHERE hogar=?', H).toArray()[0].n > 1) return fail(400, 'Tu hogar tiene otros miembros. Quítalos antes de unirte a otro.');
        this.sql.exec('UPDATE users SET hogar=?, rol=? WHERE id=?', h.id, 'miembro', u.id);
        return json({ ok: true });
      }
      if (path === '/cuenta/exportar' && M === 'GET') {
        const facturas = titular ? this.sql.exec('SELECT * FROM facturas WHERE hogar=?', H).toArray() : this.sql.exec('SELECT * FROM facturas WHERE hogar=? AND por=?', H, u.nombre.split(' ')[0]).toArray();
        return json({ exportado: new Date().toISOString(), cuenta: { nombre: u.nombre, telefono: u.telefono, rol: u.rol }, hogar: this.hogar(H), lista: this.lista(H), facturas });
      }
      if (path === '/cuenta/eliminar' && M === 'POST') {
        const r = this.sql.exec('SELECT hash, salt FROM users WHERE id=?', u.id).toArray()[0];
        if (!r || !sameStr(await hashPass(String(b.clave || ''), r.salt), r.hash)) return fail(401, 'Clave incorrecta');
        const otros = this.sql.exec('SELECT id FROM users WHERE hogar=? AND id<>? ORDER BY created', H, u.id).toArray();
        if (titular && !otros.length) for (const t of ['lista', 'facturas', 'productos', 'alias', 'pausas']) this.sql.exec(`DELETE FROM ${t} WHERE hogar=?`, H), this.sql.exec('DELETE FROM hogares WHERE id=?', H);
        else if (titular) { this.sql.exec('UPDATE users SET rol=? WHERE id=?', 'titular', otros[0].id); this.sql.exec('UPDATE hogares SET owner=? WHERE id=?', otros[0].id, H); }
        this.sql.exec('DELETE FROM sessions WHERE uid=?', u.id); this.sql.exec('DELETE FROM users WHERE id=?', u.id);
        return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}` });
      }

      /* ---------- operador ---------- */
      if (path.startsWith('/op/')) {
        if (!u.admin) return fail(403, 'Solo el operador');
        if (path === '/op/resumen') {
          const n = s => this.sql.exec(s).toArray()[0].n;
          return json({ usuarios: n('SELECT COUNT(*) n FROM users'), hogares: n('SELECT COUNT(*) n FROM hogares'), facturas: n('SELECT COUNT(*) n FROM facturas'),
            ofertas: this.sql.exec('SELECT id, data FROM ofertas ORDER BY created DESC').toArray().map(r => ({ id: r.id, ...JSON.parse(r.data) })) });
        }
        if (path === '/op/oferta' && M === 'POST') {
          const o = { super: SUPERS.includes(b.super) ? b.super : null, texto: str(b.texto, 120), precio: num(b.precio, 0, 1e5), normal: num(b.normal, 0, 1e5), hasta: DATE.test(String(b.hasta)) ? b.hasta : null, producto: str(b.producto, 40) || null, fuente: 'manual', fuente_url: /^https:\/\//.test(String(b.fuente_url)) ? str(b.fuente_url, 300) : '', capturada: todayEC() };
          if (!o.super || !o.texto || o.precio == null) return fail(400, 'Completa supermercado, producto y precio');
          this.sql.exec('INSERT INTO ofertas VALUES(?,?,?)', 'o' + rand(6), JSON.stringify(o), Date.now());
          return json({ ok: true });
        }
        if (path === '/op/oferta/borrar' && M === 'POST') { this.sql.exec('DELETE FROM ofertas WHERE id=?', str(b.id, 20)); return json({ ok: true }); }
        if (path === '/op/dia' && M === 'POST') {
          const cur = this.sql.exec('SELECT data FROM dias WHERE id=?', str(b.id, 20)).toArray()[0];
          if (!cur) return fail(404, 'No existe');
          const d = JSON.parse(cur.data); d.pct = b.pct === '' || b.pct == null ? null : num(b.pct, 0, 90); if (b.texto) d.texto = str(b.texto, 120); d.verificado = todayEC();
          this.sql.exec('UPDATE dias SET data=? WHERE id=?', JSON.stringify(d), b.id);
          return json({ ok: true });
        }
        if (path === '/op/clave' && M === 'POST') {
          const tel = phone(b.telefono), clave = String(b.clave || '');
          if (clave.length < MIN_CLAVE) return fail(400, `La clave debe tener al menos ${MIN_CLAVE} caracteres`);
          const r = this.sql.exec('SELECT id FROM users WHERE telefono=?', tel).toArray()[0]; if (!r) return fail(404, 'No hay cuenta con ese teléfono');
          const salt = rand(16); this.sql.exec('UPDATE users SET hash=?, salt=? WHERE id=?', await hashPass(clave, salt), salt, r.id); this.sql.exec('DELETE FROM sessions WHERE uid=?', r.id);
          return json({ ok: true });
        }
      }
      return fail(404, 'No existe');
    } catch (e) {
      console.error('api', path, e && e.stack || e);
      return fail(500, 'Ocurrió un error en el servidor. Intenta de nuevo.');
    }
  }
  lista(H) { return this.sql.exec('SELECT id, pid, txt, q, ok, por, ts FROM lista WHERE hogar=? ORDER BY ts', H).toArray().map(r => ({ ...r, ok: !!r.ok })); }
}
