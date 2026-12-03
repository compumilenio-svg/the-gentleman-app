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
const ready=(async()=>{try{yo=await api('/auth/yo')}catch(e){yo={uid:null}}if(!yo.uid){await loginScreen();}if(!yo.consent)await consentScreen();return yo})();
const user={id:async()=>yo.uid,me:async()=>({name:yo.nombre}),canEdit:async()=>!!yo.admin,isOwner:async()=>!!yo.admin,can:async()=>true,
  profiles:async ids=>api('/nombres',{ids})};
const downloads={async save({filename,data}){const b=new Blob([data],{type:'text/csv;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=filename;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000)}};
window.claude={use:async n=>{await ready;return n==='db'?db:n==='user'?user:n==='downloads'?downloads:null}};
window.__app={
  unirme:codigo=>api('/unirme',{codigo}),
  salir:async()=>{try{await api('/auth/salir',{})}catch(e){}location.reload()},
  cambiarClave:(telefono,clave)=>api('/admin/clave',{telefono,clave}),
  cuenta:()=>cuentaPanel(),
  respaldo:async()=>{const d=await api('/admin/respaldo',{});bajar('respaldo-'+new Date().toISOString().slice(0,10)+'.json',JSON.stringify(d,null,1))},
  enlace:location.origin
};
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const MIN_CLAVE=6;
/* --- Entrar con Google (solo nombre y correo; se pide el teléfono una vez) --- */
let gisP=null;
function loadGis(){if(!gisP)gisP=new Promise((ok,ko)=>{const s=document.createElement('script');s.src='https://accounts.google.com/gsi/client';s.async=true;s.onload=ok;s.onerror=()=>ko(new Error('No se pudo cargar Google'));document.head.appendChild(s)});return gisP}
async function googleButton(el,onCred){
  if(!yo||!yo.googleClientId||!el)return;
  try{await loadGis();
    google.accounts.id.initialize({client_id:yo.googleClientId,callback:r=>onCred(r.credential),ux_mode:'popup',use_fedcm_for_button:true,context:'signin'});
    google.accounts.id.renderButton(el,{theme:'outline',size:'large',text:'continue_with',shape:'pill',locale:'es',width:Math.min(360,el.clientWidth||320)});
  }catch(e){el.textContent=''}
}
function bajar(nombre,texto){const b=new Blob([texto],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=nombre;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000)}
/* --- aceptar aviso de privacidad (cuentas creadas antes del aviso) --- */
function consentScreen(){
  return new Promise(res=>{
    const paint=msg=>{
      const app=document.getElementById('app');
      app.innerHTML=`<div class="card stack" style="max-width:480px;margin:24px auto">
        <h2 style="margin:0">Aviso de privacidad</h2>
        <p>Para seguir usando la app necesitamos que leas y aceptes cómo cuidamos tus datos (nombre, teléfono y turnos), según la Ley Orgánica de Protección de Datos Personales del Ecuador.</p>
        <p><a href="/privacidad.html" target="_blank" rel="noopener">Leer el aviso de privacidad</a></p>
        <label class="row"><input type="checkbox" id="c_ok"> <span>Leí y acepto el aviso de privacidad</span></label>
        ${msg?`<div class="banner bad">${esc(msg)}</div>`:''}
        <button class="btn primary block" id="c_go" type="button">Continuar</button>
        <button class="btn ghost block" id="c_out" type="button">Cerrar sesión</button></div>`;
      document.getElementById('c_go').onclick=async()=>{if(!document.getElementById('c_ok').checked){paint('Marca la casilla para continuar.');return}
        try{await api('/cuenta/consentir',{acepto:true});yo.consent=true;res()}catch(e){paint(e.message)}};
      document.getElementById('c_out').onclick=()=>window.__app.salir();
    };
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>paint());else paint();
  });
}
/* --- mi cuenta: cambiar clave, descargar mis datos, eliminar cuenta --- */
function cuentaPanel(){
  let box=document.getElementById('cuenta-panel');if(box)box.remove();
  box=document.createElement('div');box.id='cuenta-panel';document.body.appendChild(box);
  const close=()=>box.remove();
  const paint=(msg,ok)=>{
    box.innerHTML=`<div class="sheet-bg" data-x="1"></div><div class="sheet" role="dialog" aria-label="Mi cuenta y privacidad">
      <header class="row between"><h3 style="margin:0">Mi cuenta y privacidad</h3><button type="button" class="x" data-x="1" aria-label="Cerrar">✕</button></header>
      ${msg?`<div class="banner ${ok?'ok':'bad'}" style="margin:10px 0">${esc(msg)}</div>`:''}
      <div class="stack" style="margin-top:10px">
        <div class="card stack"><b>${yo.clave?'Cambiar mi clave':'Crear una clave (opcional)'}</b>
          ${yo.clave?'<input id="k_act" type="password" autocomplete="current-password" placeholder="Clave actual">':'<p class="small">Entras con Google. Si quieres, crea una clave para entrar también con tu teléfono.</p>'}
          <input id="k_new" type="password" autocomplete="new-password" placeholder="Clave nueva (mínimo ${MIN_CLAVE})">
          <button class="btn primary" type="button" id="k_go">Cambiar clave</button>
          <p class="small faint">Al cambiarla se cierra tu sesión en los demás teléfonos.</p></div>
        ${yo.googleClientId?`<div class="card stack"><b>Cuenta de Google</b>${yo.google?'<p class="small">Tu cuenta está vinculada con Google. Puedes entrar con el botón de Google.</p>':'<p class="small">Vincula tu cuenta de Google para entrar sin escribir la clave.</p><div id="g_link"></div>'}</div>`:''}
        <div class="card stack"><b>Mis datos</b>
          <p class="small">Descarga una copia de los datos que la app guarda sobre ti.</p>
          <button class="btn" type="button" id="d_go">Descargar mis datos</button>
          <a class="small" href="/privacidad.html" target="_blank" rel="noopener">Ver aviso de privacidad</a></div>
        <div class="card stack"><b>Eliminar mi cuenta</b>
          <p class="small">Se borran tu cuenta, tu ficha y tus datos de contacto. Los turnos y cobros pasados quedan en la barbería sin tu nombre ni teléfono. No se puede deshacer.</p>
          ${yo.clave?'<input id="e_clave" type="password" autocomplete="current-password" placeholder="Escribe tu clave para confirmar">':'<input id="e_conf" placeholder="Escribe ELIMINAR para confirmar" autocapitalize="characters">'}
          <button class="btn" style="color:var(--bad)" type="button" id="e_go">Eliminar mi cuenta</button></div>
      </div></div>`;
    box.querySelectorAll('[data-x]').forEach(b=>b.onclick=close);
    const v=id=>(document.getElementById(id)||{}).value||'';
    document.getElementById('k_go').onclick=async()=>{try{await api('/auth/clave',{actual:v('k_act'),nueva:v('k_new')});yo.clave=true;paint('Clave guardada.',true)}catch(e){paint(e.message)}};
    document.getElementById('d_go').onclick=async()=>{try{const d=await api('/cuenta/datos',{});bajar('mis-datos.json',JSON.stringify(d,null,1))}catch(e){paint(e.message)}};
    document.getElementById('e_go').onclick=async()=>{if(!confirm('¿Seguro que quieres eliminar tu cuenta? No se puede deshacer.'))return;
      try{await api('/cuenta/eliminar',{clave:v('e_clave'),confirmar:v('e_conf').trim().toUpperCase()});location.reload()}catch(e){paint(e.message)}};
    googleButton(document.getElementById('g_link'),async cred=>{try{await api('/cuenta/google',{credential:cred});yo.google=true;paint('Cuenta de Google vinculada.',true)}catch(e){paint(e.message)}});
  };
  paint();
}
/* --- pantalla de ingreso --- */
function loginScreen(){
  return new Promise(()=>{
    let modo='entrar',gcred=null,gnombre='';
    const paintPhone=msg=>{
      const app=document.getElementById('app');
      app.innerHTML=`<div class="pole"></div><div class="card stack" style="max-width:440px;margin:24px auto">
        <h2 style="margin:0">Hola${gnombre?', '+esc(gnombre.split(' ')[0]):''}</h2>
        <p>Último paso: escribe tu WhatsApp para que la barbería pueda confirmarte los turnos.</p>
        <form id="gf" class="stack">
          ${gnombre?'':'<div><label class="f" for="g_nombre">Nombre completo</label><input id="g_nombre" autocomplete="name" required></div>'}
          <div><label class="f" for="g_tel">Teléfono (WhatsApp)</label><input id="g_tel" type="tel" inputmode="tel" autocomplete="tel" placeholder="0991 234 567" required></div>
          <label class="row small" style="align-items:flex-start;flex-wrap:nowrap"><input type="checkbox" id="g_acepto" required style="margin-top:3px"> <span>Acepto el <a href="/privacidad.html" target="_blank" rel="noopener">aviso de privacidad</a> y el tratamiento de mis datos para gestionar mis turnos.</span></label>
          ${msg?`<div class="banner bad">${esc(msg)}</div>`:''}
          <button class="btn primary block" type="submit" id="g_go">Crear mi cuenta</button>
          <button class="btn ghost block" type="button" id="g_back">Volver</button>
        </form></div>`;
      document.getElementById('g_back').onclick=()=>{gcred=null;paint()};
      document.getElementById('gf').onsubmit=async e=>{e.preventDefault();document.getElementById('g_go').disabled=true;
        const v=id=>(document.getElementById(id)||{}).value||'';
        try{await api('/auth/google',{credential:gcred,telefono:v('g_tel'),nombre:v('g_nombre'),acepto:!!document.getElementById('g_acepto').checked});location.reload()}
        catch(err){if(err.code==='google'){gcred=null;paint(err.message)}else paintPhone(err.message)}};
    };
    const onGoogle=async cred=>{
      try{const r=await api('/auth/google',{credential:cred});if(r.nuevo){gcred=cred;gnombre=r.nombre||'';paintPhone()}else location.reload()}
      catch(err){paint(err.message)}
    };
    const paint=(msg)=>{
      const app=document.getElementById('app');
      const nombreApp=document.title||'The Gentleman';
      app.innerHTML=`<div class="pole"></div>
      <div class="hero"><h1>${esc(nombreApp)}</h1><p>Turnos, clientes y caja de tu barbería. Si eres cliente, reserva tu turno en segundos.</p></div>
      <div class="card stack" style="max-width:440px">
        ${yo&&yo.googleClientId?`<div id="g_btn" style="display:flex;justify-content:center;min-height:44px"></div><p class="small faint" style="text-align:center;margin:0">o con tu teléfono y clave</p>`:''}
        <div class="tabs" role="tablist"><button class="tab${modo==='entrar'?' on':''}" data-m="entrar" type="button">Entrar</button><button class="tab${modo==='crear'?' on':''}" data-m="crear" type="button">Crear cuenta</button></div>
        <form id="lf" class="stack" autocomplete="on">
          ${modo==='crear'?`<div><label class="f" for="l_nombre">Nombre completo</label><input id="l_nombre" autocomplete="name" required></div>`:''}
          <div><label class="f" for="l_tel">Teléfono (WhatsApp)</label><input id="l_tel" type="tel" inputmode="tel" autocomplete="tel" placeholder="0991 234 567" required></div>
          <div><label class="f" for="l_clave">Clave</label><input id="l_clave" type="password" autocomplete="${modo==='crear'?'new-password':'current-password'}"${modo==='crear'?' minlength="'+MIN_CLAVE+'"':''} required></div>
          ${modo==='crear'?`<label class="row small" style="align-items:flex-start;flex-wrap:nowrap"><input type="checkbox" id="l_acepto" required style="margin-top:3px"> <span>Acepto el <a href="/privacidad.html" target="_blank" rel="noopener">aviso de privacidad</a> y el tratamiento de mis datos para gestionar mis turnos.</span></label>`:''}
          ${msg?`<div class="banner bad">${esc(msg)}</div>`:''}
          <button class="btn primary block" type="submit" id="l_go">${modo==='crear'?'Crear mi cuenta':'Entrar'}</button>
          <p class="small faint">${modo==='crear'?'Tu teléfono es tu usuario. Usa una clave de al menos '+MIN_CLAVE+' caracteres que no uses en otros sitios.':'¿Olvidaste tu clave? Pide al administrador que te asigne una nueva.'}</p>
        </form>
      </div>`;
      app.querySelectorAll('[data-m]').forEach(b=>b.onclick=()=>{modo=b.dataset.m;paint()});
      googleButton(document.getElementById('g_btn'),onGoogle);
      document.getElementById('lf').onsubmit=async e=>{
        e.preventDefault();const go=document.getElementById('l_go');go.disabled=true;
        const v=id=>(document.getElementById(id)||{}).value||'';
        try{await api(modo==='crear'?'/auth/registro':'/auth/entrar',{nombre:v('l_nombre'),telefono:v('l_tel'),clave:v('l_clave'),acepto:!!(document.getElementById('l_acepto')||{}).checked});location.reload()}
        catch(err){paint(err.message)}
      };
    };
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>paint());else paint();
  });
}
})();
