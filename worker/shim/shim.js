/* Puente: da a la app la misma interfaz que tenía dentro de Claude (claude.use('db'|'user'|'downloads')),
   pero con datos en Cloudflare y login propio por teléfono y clave. */
(function(){
'use strict';
const api=async(path,body)=>{
  const r=await fetch('/api'+path,body===undefined?{credentials:'same-origin'}:{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  let d={};try{d=await r.json()}catch(e){}
  if(!r.ok){const e=new Error(d.error||'No se pudo completar la acción');e.code=d.code||('http_'+r.status);if(r.status===401&&d.code==='auth')setTimeout(()=>location.reload(),1200);throw e}
  return d;
};
/* --- suscripciones por consulta periódica --- */
const subs=new Set();let timer=0;
async function runSub(s){try{const r=await s.load();const k=JSON.stringify(r.key);if(k!==s.last){s.last=k;s.fn(r.snap)}}catch(e){if(s.err)s.err(e)}}
function refreshAll(){subs.forEach(runSub)}
function kick(){clearTimeout(timer);timer=setTimeout(refreshAll,120)}
setInterval(()=>{if(document.visibilityState==='visible')refreshAll()},5000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refreshAll()});
const docSnap=(id,r)=>({id,exists:!!r.exists,data:()=>r.exists?JSON.parse(JSON.stringify(r.data)):undefined});
const qSnap=docs=>{const ds=docs.map(d=>({id:d.id,exists:true,data:()=>JSON.parse(JSON.stringify(d.data))}));return {docs:ds,empty:!ds.length,size:ds.length,forEach:f=>ds.forEach(f)}};
function subscribe(load,fn,err){const s={load,fn,err,last:null};subs.add(s);runSub(s);return ()=>subs.delete(s)}
function docRef(path){
  const id=path.split('/').pop();
  const load=async()=>{const r=await api('/doc?path='+encodeURIComponent(path));return {key:r,snap:docSnap(id,r)}};
  return {id,path,
    async get(){return (await load()).snap},
    async set(data){await api('/doc',{op:'set',path,data});kick()},
    async update(data){await api('/doc',{op:'update',path,data});kick()},
    async delete(){await api('/doc',{op:'delete',path});kick()},
    onSnapshot(fn,err){return subscribe(load,fn,err)},
    collection(c){return query(path+'/'+c,[])}};
}
function query(col,where){
  const load=async()=>{const r=await api('/query',{col,where});return {key:r.docs,snap:qSnap(r.docs)}};
  return {path:col,
    where(f,op,v){return query(col,where.concat([[f,op,v]]))},
    orderBy(){return this},limit(){return this},
    async get(){return (await load()).snap},
    onSnapshot(fn,err){return subscribe(load,fn,err)},
    doc(id){return docRef(col+'/'+id)}};
}
const db={doc:docRef,collection:c=>query(c,[])};
/* --- sesión --- */
let yo=null;
const ready=(async()=>{try{yo=await api('/auth/yo')}catch(e){yo={uid:null}}if(!yo.uid){await loginScreen();}return yo})();
const user={id:async()=>yo.uid,me:async()=>({name:yo.nombre}),canEdit:async()=>!!yo.admin,isOwner:async()=>!!yo.admin,can:async()=>true,
  profiles:async ids=>api('/nombres',{ids})};
const downloads={async save({filename,data}){const b=new Blob([data],{type:'text/csv;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=filename;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000)}};
window.claude={use:async n=>{await ready;return n==='db'?db:n==='user'?user:n==='downloads'?downloads:null}};
window.__app={
  unirme:codigo=>api('/unirme',{codigo}),
  salir:async()=>{try{await api('/auth/salir',{})}catch(e){}location.reload()},
  cambiarClave:(telefono,clave)=>api('/admin/clave',{telefono,clave}),
  enlace:location.origin
};
/* --- pantalla de ingreso --- */
function loginScreen(){
  return new Promise(()=>{
    const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    let modo='entrar';
    const paint=(msg)=>{
      const app=document.getElementById('app');
      const nombreApp=document.title||'The Gentleman';
      app.innerHTML=`<div class="pole"></div>
      <div class="hero"><h1>${esc(nombreApp)}</h1><p>Turnos, clientes y caja de tu barbería. Si eres cliente, reserva tu turno en segundos.</p></div>
      <div class="card stack" style="max-width:440px">
        <div class="tabs" role="tablist"><button class="tab${modo==='entrar'?' on':''}" data-m="entrar" type="button">Entrar</button><button class="tab${modo==='crear'?' on':''}" data-m="crear" type="button">Crear cuenta</button></div>
        <form id="lf" class="stack" autocomplete="on">
          ${modo==='crear'?`<div><label class="f" for="l_nombre">Nombre completo</label><input id="l_nombre" autocomplete="name" required></div>`:''}
          <div><label class="f" for="l_tel">Teléfono (WhatsApp)</label><input id="l_tel" type="tel" inputmode="tel" autocomplete="tel" placeholder="0991 234 567" required></div>
          <div><label class="f" for="l_clave">Clave</label><input id="l_clave" type="password" autocomplete="${modo==='crear'?'new-password':'current-password'}" minlength="4" required></div>
          ${msg?`<div class="banner bad">${esc(msg)}</div>`:''}
          <button class="btn primary block" type="submit" id="l_go">${modo==='crear'?'Crear mi cuenta':'Entrar'}</button>
          <p class="small faint">${modo==='crear'?'Tu teléfono es tu usuario. Usa una clave que recuerdes.':'¿Olvidaste tu clave? Pide al administrador que te asigne una nueva.'}</p>
        </form>
      </div>`;
      app.querySelectorAll('[data-m]').forEach(b=>b.onclick=()=>{modo=b.dataset.m;paint()});
      document.getElementById('lf').onsubmit=async e=>{
        e.preventDefault();const go=document.getElementById('l_go');go.disabled=true;
        const v=id=>(document.getElementById(id)||{}).value||'';
        try{await api(modo==='crear'?'/auth/registro':'/auth/entrar',{nombre:v('l_nombre'),telefono:v('l_tel'),clave:v('l_clave')});location.reload()}
        catch(err){paint(err.message)}
      };
    };
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>paint());else paint();
  });
}
})();
