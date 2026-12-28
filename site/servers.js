"use strict";
async function setupServers(){
 if(location.hostname!=='127.0.0.1'||+location.port<20000||+location.port>=47000)return '';
 const box=$('serversBox'),list=$('serverList'),editor=$('serverEditor'),input=$('serverName');
 const problem=msg=>{$('serverError').textContent=msg;$('serverError').hidden=!msg};
 async function call(payload){
  const r=await fetch('/pc/servers',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const data=await r.json();
  if(!r.ok)throw Error(data.error||'操作失败，请重新打开客户端。');
  return data
 }
 let data=await call({op:'list'}),selected=data.current,pending=null,busy=false;
 const title=()=>{
  const s=data.items.find(s=>s.id===selected);
  $('serverTitle').textContent=s?' · '+s.name+(s.host?(s.owner?' · 房主':' · 队友'):''):'';
  $('serverTitle').hidden=false;
 };
 function cancel(){
  pending=null;input.value='';editor.hidden=true;$('serverImport').hidden=false;problem(data.warning)
 }
 function edit(item,profile){
  cancel();editor.hidden=false;$('serverImport').hidden=true;
  pending=profile?{op:'add',profile}:{op:'rename',id:item.id};
  $('serverPreview').textContent=profile?profile.Host+' · '+(profile.Owner?'房主专用':'队友'):'重命名 · '+item.name;
  input.value=profile?profile.Host.split(':')[0]:item.name;
  $('serverSave').textContent=profile?'导入并切换':'保存名称';
  input.focus();input.select()
 }
 async function update(req){
  if(busy)return;
  if(room)return problem('请先离开小队再切换服务器。');
  busy=true;
  try{
   data=await call(req);
   if(req.op==='select'||req.op==='add'){
    stopTest();localStorage.nick=serial().name;
    location.reload();return
   }
   cancel();render();title()
  }catch(e){problem(e.message)}finally{busy=false}
 }
 function render(){
  list.replaceChildren();
  for(const item of data.items){
   const active=selected===item.id,row=el('div','serverRow'+(active?' selected':''));
   const text=el('div','serverInfo');
   text.append(el('strong','',item.name),el('small','',(item.host?item.host+' · '+(item.owner?'房主':'队友'):'本机转发')+(item.base?' · 随包':'')));
   row.append(text);
   if(active)row.append(el('span','serverTag','当前'));
   else{
    const use=el('button','serverSelect','切换');use.onclick=()=>update({op:'select',id:item.id});row.append(use)
   }
   const rename=button('edit','重命名',()=>edit(item));rename.className='plain';rename.setAttribute('aria-label','重命名 '+item.name);row.append(rename);
   if(item.host&&!active){
    const del=el('button','plain forget','移除');
    del.onclick=()=>{if(confirm('从本机移除「'+item.name+'」？原始配置文件不会被删除。'))update({op:'remove',id:item.id})};
    row.append(del)
   }
   list.append(row)
  }
 }
 $('serversOpen').hidden=false;
 $('serversOpen').onclick=async()=>{
  if(room)return toast('请先离开小队，再切换服务器。');
  retry=null;cancel();render();box.showModal();
  try{data=await call({op:'list'});render()}catch(e){problem(e.message)}
 };
 $('serversClose').onclick=()=>box.close();box.onclose=cancel;
 $('serverImport').onclick=()=>$('serverFile').click();
 $('serverFile').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';if(!file)return;
  try{
   if(!/\.team$/i.test(file.name)||file.size>16384)throw Error();
   const p=JSON.parse(await file.text());
   if(!p||typeof p.Owner!=='boolean'||typeof p.Access!=='string'||typeof p.Cert!=='string'||typeof p.Host!=='string'||!/^\d{1,3}(\.\d{1,3}){3}:17839$/.test(p.Host))throw Error();
   if(box.open)edit(null,{Host:p.Host,Cert:p.Cert,Access:p.Access,Owner:p.Owner})
  }catch{problem('请打开有效的 SoundIsle.team 配置文件，压缩包需先解压。')}
 };
 $('serverSave').onclick=()=>{if(pending)update({...pending,name:input.value.trim()})};
 input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('serverSave').click()};
 $('serverCancel').onclick=cancel;title();
 return '?server='+encodeURIComponent(selected)
}
