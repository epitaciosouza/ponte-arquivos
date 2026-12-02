import {apiOrigin} from './config.js';
let session=null, refreshing=null, config=null;
async function configuration(){
  if(!apiOrigin)throw Error('A conexão com o servidor de arquivos ainda precisa ser configurada.');
  if(!config){const r=await fetch(apiOrigin+'/config');if(!r.ok)throw Error('Configuração de acesso indisponível.');config=await r.json()}
  return config;
}
async function token(grant,body){
  const cfg=await configuration();
  const r=await fetch(cfg.url+'/auth/v1/token?grant_type='+grant,{method:'POST',headers:{'Content-Type':'application/json',apikey:cfg.key},body:JSON.stringify(body)});
  if(!r.ok)throw Error(grant==='password'?'Confira o e-mail e a senha.':'Sessão expirada. Entre novamente.');
  return r.json();
}
async function access(){
  if(!session)throw Error('Entre novamente.');
  if(Date.now()/1000>session.expires_at-60){
    const previous=session;
    refreshing??=token('refresh_token',{refresh_token:previous.refresh_token}).finally(()=>refreshing=null);
    const updated=await refreshing;
    if(session===previous)session=updated;
  }
  if(!session)throw Error('Entre novamente.');
  return session.access_token;
}
async function api(path,opts={}){
  const r=await fetch(apiOrigin+path,{...opts,headers:{...opts.headers,Authorization:'Bearer '+await access()}});
  if(!r.ok)throw Error(r.status===403?'Esta conta não tem acesso ao Ponte.':r.status===401?'Sessão expirada. Entre novamente.':'Falha na operação. Verifique a conexão e tente novamente.');
  return r.json();
}
async function download(path){
  try{
    const form=document.createElement('form');
    form.method='POST';form.action=apiOrigin+path.replace('/api/files/','/download/');
    const field=document.createElement('input');field.type='hidden';field.name='access_token';field.value=await access();
    form.append(field);document.body.append(form);form.submit();form.remove();
  }catch(e){el('state').textContent=e.message}
}

const el=id=>document.getElementById(id);
const size=n=>{const units=['B','KB','MB','GB','TB'];let i=0;while(n>=1024&&i<4){n/=1024;i++}return n.toLocaleString('pt-BR',{maximumFractionDigits:1})+' '+units[i]};
let version=0;
async function refresh(){const call=++version;try{let files=[],cursor;do{const r=await api('/api/files'+(cursor?'?cursor='+encodeURIComponent(cursor):''));files.push(...r.files);cursor=r.cursor}while(cursor);if(call!==version)return;const list=el('list');list.replaceChildren();if(!files.length){list.innerHTML='<div class="empty"><strong>Nenhum arquivo disponível</strong>Os arquivos enviados aparecerão aqui.</div>';return}for(const f of files.sort((a,b)=>b.date.localeCompare(a.date))){const row=document.createElement('div');row.className='row';const info=document.createElement('div'),title=document.createElement('strong'),meta=document.createElement('small');title.textContent=f.name;meta.textContent=size(f.size)+' · '+new Date(f.date).toLocaleString('pt-BR');info.append(title,meta);const path='/api/files/'+f.id;const link=document.createElement('button');link.textContent='Baixar';link.onclick=()=>download(path);const del=document.createElement('button');del.textContent='Excluir';del.onclick=async()=>{if(confirm('Excluir “'+f.name+'” dos dois computadores neste site?')){try{await api(path,{method:'DELETE'});await refresh()}catch(e){el('state').textContent=e.message}}};row.append(info,link,del);list.append(row)}}catch(e){if(call===version)el('list').textContent=e.message}}
let busy=false;
async function send(files){if(busy||!files.length)return;busy=true;el('pick').disabled=true;let count=0;try{for(const file of files){el('state').textContent='Enviando '+file.name+'…';const prog=el('prog');prog.hidden=false;prog.max=file.size||1;prog.value=0;const partSize=Math.max(8*1024**2,Math.ceil(file.size/10000));if(partSize>64*1024**2)throw Error("Este arquivo excede o limite de envio desta versão (625 GiB).");const started=await api('/api/files',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:file.name,size:file.size})});if(started.uploadId){const path='/api/files/'+started.id+'?upload='+encodeURIComponent(started.uploadId);try{const parts=[];for(let pos=0;pos<file.size;pos+=partSize){const end=Math.min(pos+partSize,file.size);parts.push(await api(path+'&part='+(parts.length+1),{method:'PUT',body:file.slice(pos,end)}));prog.value=end}await api(path,{method:'POST',body:JSON.stringify(parts)})}catch(e){await api(path,{method:'DELETE'}).catch(()=>{});throw e}}count++;await refresh()}el('state').textContent=count===1?'Arquivo disponível para baixar.':count+' arquivos disponíveis para baixar.'}catch(e){el('state').textContent=e.message}finally{busy=false;el('pick').disabled=false;el('prog').hidden=true;el('input').value=''}}
el('pick').onclick=()=>el('input').click();el('input').onchange=e=>send(Array.from(e.target.files));const drop=el('drop');drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};drop.ondragleave=()=>drop.classList.remove('over');drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');send(Array.from(e.dataTransfer.files))};el('refresh').onclick=refresh;setInterval(()=>{if(session&&!document.hidden)refresh()},15000);
el('credentials').onsubmit=async event=>{
  event.preventDefault();const button=event.target.querySelector('button');button.disabled=true;
  try{
    session=await token('password',{email:el('email').value.trim(),password:el('password').value});
    await api('/api/files');el('login').hidden=true;el('private').hidden=false;el('logout').hidden=false;
    el('password').value='';el('authStatus').textContent='';await refresh();
  }catch(e){session=null;el('authStatus').textContent=e.message}finally{button.disabled=false}
};
el('logout').onclick=async()=>{
  if(busy&&!confirm('Sair agora interrompe o envio. Continuar?'))return;
  const current=session;session=null;
  if(current && config)await fetch(config.url+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:config.key,Authorization:'Bearer '+current.access_token}}).catch(()=>{});
  location.reload();
};
