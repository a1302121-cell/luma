'use strict';
const escapeText=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
function showcaseCardLink(){
 return act('showcase',`<span class="showImages">${['sing','coffee','spring'].map(id=>`<img src="media/${id}-p.jpg" alt="">`).join('')}</span><span class="fill"><small>内置片单</small><strong>光影漫游</strong></span><span class="moreMix">8 部${icon('next',15)}</span>`,'showLink');
}
let serial=0,flight=null,typing;
const discoveryErrors={source:'片单文件未能打开',metadata:'片单信息不完整',entry:'找不到片单入口',argument:'请缩短关键词后再试',execution:'片单运行失败',result:'当前影片资料不完整',timeout:'读取片单超时'};
function stopDiscovery(){
 clearTimeout(typing);
 const job=flight;flight=null;
 if(!job)return;
 clearTimeout(job.timer);job.frame?.remove();
 if(native){try{native.postMessage({kind:'moduleCancel'})}catch(_){}}
}
function requestDiscovery(request,callback){
 stopDiscovery();
 const token=++serial;
 const job=flight={token,callback};
 const fail=error=>window.lumaModuleReply(token,{ok:false,error});
 job.timer=setTimeout(()=>fail('timeout'),6000);
 if(native){
  try{native.postMessage({kind:'module',token,request})}catch(_){fail('execution')}
  return;
 }
 const frame=job.frame=document.createElement('iframe');
 frame.hidden=true;frame.title='内置片单';frame.setAttribute('sandbox','allow-scripts');
 frame.onload=()=>{if(flight===job)frame.contentWindow.postMessage({kind:'showcase',request,token},'*')};
 frame.onerror=()=>fail('source');frame.src='modules/preview.html';document.body.appendChild(frame);
}
window.addEventListener('message',event=>{
 if(!flight?.frame || event.source!==flight.frame.contentWindow || event.data?.kind!=='showcase-result')return;
 const {token,value}=event.data;
 let reply;
 try{if(typeof value!=='string'||value.length>65536)throw Error();reply=JSON.parse(value)}catch(_){reply={ok:false,error:'result'}}
 window.lumaModuleReply(token,reply);
});
window.lumaModuleReply=(token,reply)=>{
 const job=flight;if(!job||job.token!==token)return;
 flight=null;clearTimeout(job.timer);job.frame?.remove();
 const valid=reply?.ok===true&&reply.meta?.id==='studio.luma.showcase'&&Array.isArray(reply.items)&&reply.items.length<=4&&reply.items.every(row=>
  typeof row?.id==='string'&&Object.hasOwn(byId,row.id)&&row.type==='url'&&row.link==='luma:clip:'+row.id&&
  typeof row.title==='string'&&typeof row.subtitle==='string');
 job.callback(valid?reply:{ok:false,error:reply?.error||'result'});
};
function showDiscovery(layer){
 layer.page=layer.page||1;layer.keyword=layer.keyword||'';
 popup.innerHTML=`<div class="page journey">${header('光影漫游')}
  <div class="journeyCover">${poster('cosmos',80)}<div><small>映屿精选 · 8 部短片</small><h1>从山谷到星海</h1></div></div>
  <form id="journeyForm"><label class="bar">${icon('search',18)}<input id="journeyInput" type="search" enterkeyhint="search" autocomplete="off" maxlength="80" placeholder="搜索片名、年份或类型" aria-label="搜索片单"><button id="journeyClear" type="button" aria-label="清空关键词">${icon('x',18)}</button></label></form>
  <div id="journeyResults" aria-live="polite"></div></div>`;
 const field=$('#journeyInput');field.value=layer.keyword;
 const search=()=>{layer.keyword=field.value.trim();layer.page=1;loadJourney(layer)};
 field.oninput=e=>{
  if(e.isComposing)return;
  stopDiscovery();typing=setTimeout(search,220);
 };
 field.oncompositionend=()=>{stopDiscovery();typing=setTimeout(search,220)};
 $('#journeyForm').onsubmit=e=>{e.preventDefault();field.blur();search()};
 $('#journeyClear').onclick=()=>{field.value='';search();field.focus()};
 if(layer.reply)renderJourney(layer,layer.reply);else loadJourney(layer);
}
function journeyError(layer,code,retry){
 if(layers.at(-1)!==layer)return;
 $('#journeyResults').innerHTML=`<div class="empty">${discoveryErrors[code]||'未能读取片单'}${act('retryJourney','重新加载','btn')}</div>`;
 $('[data-act="retryJourney"]').onclick=retry;
}
function loadJourney(layer){
 if(layers.at(-1)!==layer)return;
 layer.reply=null;
 $('#journeyResults').innerHTML='<div class="empty">正在读取片单…</div>';
 const {page,keyword}=layer;
 const request=keyword?{op:'search',keyword,page}:{op:'list',page};
 requestDiscovery(request,reply=>{
  if(layers.at(-1)!==layer)return;
  if(!reply.ok){journeyError(layer,reply.error,()=>loadJourney(layer));return}
  const deliver=()=>{layer.reply=reply;renderJourney(layer,reply)};
  if(keyword&&page===1&&reply.items.length===4){
   requestDiscovery({...request,page:2},next=>{
    if(layers.at(-1)!==layer)return;
    if(next.ok)reply.next=next;
    deliver();
   });
  }else deliver();
 });
}
function renderJourney(layer,reply){
 const rows=reply.items;
 const summary=layer.keyword?'搜索结果':'短片精选';
 const previous=layer.page>1, next=layer.page===1&&rows.length===4&&reply.next?.items.length!==0;
 const cards=rows.map((item,i)=>{
  const f=byId[item.id];
  const pic=`<div class="widepic">${poster(f.id,f.thumb)}</div>`;
  return act('journeyInfo:'+i,pic+`<span class="fill"><strong>${escapeText(item.title)}</strong><small>${escapeText(item.subtitle)}</small></span>`+icon('next',16),'journeyItem');
 }).join('');
 $('#journeyResults').innerHTML=`<div class="section-title"><h2>${summary}</h2><small>${rows.length?'第 '+layer.page+' 页':''}</small></div>`+
  (cards||`<div class="empty">${layer.page>1?'已经浏览完全部结果':'没有匹配的短片'}</div>`)+
  `<div class="journeyPages">${previous?act('journeyPrev',icon('back',16)+'上一页','pill'):''}${next?act('journeyNext','下一页'+icon('next',16),'pill on'):''}</div>`+
  `<div class="foot">${escapeText(reply.meta.title)} · v${escapeText(reply.meta.version)} · ${native?'内置模块':'网页预览'}</div>`;
}
function journeyDetail(layer,item){
 if(!item)return;
 layer.scroll=popup.scrollTop;
 requestDiscovery({op:'detail',page:1,link:item.link},reply=>{
  if(layers.at(-1)!==layer)return;
  const row=reply.items?.[0];
  if(!reply.ok||row?.id!==item.id||typeof row.description!=='string'){
   journeyError(layer,reply.error||'result',()=>journeyDetail(layer,item));return;
  }
  layers.push({kind:'info',id:item.id,moduleItem:row});showLayer();
 });
}
document.addEventListener('click',e=>{
 const layer=layers.at(-1);if(layer?.kind!=='showcase')return;
 const [action,x]=(e.target.closest('[data-act]')?.dataset.act||'').split(':');
 if(action==='journeyInfo')journeyDetail(layer,layer.reply?.items[+x]);
 if(action==='journeyPrev'||action==='journeyNext'){
  const cached=action==='journeyNext'&&layer.reply?.next;
  layer.page=action==='journeyPrev'?1:2;popup.scrollTop=0;
  if(cached){layer.reply=cached;renderJourney(layer,cached)}else loadJourney(layer);
 }
});
paint();
