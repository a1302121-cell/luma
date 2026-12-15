'use strict';
// 外部 Rex 模块。原生包经 JSContext 沙箱执行，网页预览只能管理列表，不能联网执行。
const moduleErrors={source:'模块文件无法读取',metadata:'模块信息不完整',version:'模块需要更高的脚本引擎版本',entry:'找不到模块入口',argument:'请检查筛选条件和搜索词',execution:'模块运行失败',result:'模块返回的数据不完整',timeout:'模块运行超时',disabled:'模块已停用',storage:'模块无法保存',missing:'模块不存在',network:'模块网络请求失败'};
const moduleBusy=new Set();
let moduleSerial=0,moduleFlight=null,moduleCache=null;

function moduleBridge(kind,extra={}){
 const token=++moduleSerial;
 return new Promise(resolve=>{
  if(!native){resolve({ok:false,error:'native'});return}
  modulePending.set(token,resolve);
  try{native.postMessage(Object.assign({kind},extra,{token}))}
  catch(_){modulePending.delete(token);resolve({ok:false,error:'execution'})}
 });
}
const modulePending=new Map();
// 外部模块与内置片单使用不同的令牌通道，互不拦截。
window.lumaExternalReply=(token,reply)=>{
 const done=modulePending.get(token);
 if(!done)return;
 modulePending.delete(token);
 done(reply&&typeof reply==='object'?reply:{ok:false,error:'execution'});
};

function loadModules(force=false){
 if(!native)return Promise.resolve([]);
 if(moduleCache&&!force)return Promise.resolve(moduleCache);
 return moduleBridge('moduleList').then(reply=>{
  if(!reply.ok||!Array.isArray(reply.modules))throw new Error(reply.error||'source');
  moduleCache=reply.modules.filter(m=>m&&typeof m.id==='string');
  return moduleCache;
 });
}

// 每个外部请求只保留最新一次，回复按 token 过滤，避免旧请求覆盖新界面。
function runExternal(moduleId,request,timeout=12000){
 const token=++moduleSerial;
 return new Promise(resolve=>{
  if(!native){resolve({ok:false,error:'native'});return}
  // 取消上一个请求时先结算它的 Promise，否则调用方一直停在加载态。
  if(moduleFlight){
   const previous=moduleFlight;
   clearTimeout(previous.timer);
   modulePending.delete(previous.token);
   moduleFlight=null;
   previous.settle({ok:false,error:'cancelled'});
  }
  const job={token,timer:null,settle:resolve};
  moduleFlight=job;
  job.timer=setTimeout(()=>{
   if(moduleFlight===job)moduleFlight=null;
   modulePending.delete(token);
   resolve({ok:false,error:'timeout'});
  },timeout);
  modulePending.set(token,reply=>{
   if(moduleFlight!==job)return;
   clearTimeout(job.timer);moduleFlight=null;
   resolve(reply);
  });
  try{native.postMessage({kind:'module',scope:'external',moduleId,request,token})}
  catch(_){
   clearTimeout(job.timer);moduleFlight=null;modulePending.delete(token);
   resolve({ok:false,error:'execution'});
  }
 });
}
function cancelExternal(){
 if(!moduleFlight)return;
 const job=moduleFlight;
 clearTimeout(job.timer);modulePending.delete(job.token);moduleFlight=null;
 job.settle({ok:false,error:'cancelled'});
 if(native){try{native.postMessage({kind:'moduleCancel',scope:'external'})}catch(_){}}
}

/* ---------- 模块中心 ---------- */
function moduleRow(record){
 const on=record.enabled!==false;
 const detail=[record.version?'v'+escapeText(record.version):'',record.author?escapeText(record.author):'',record.entries?(record.entries+' 个入口'):'',record.searchable?'支持搜索':''].filter(Boolean).join(' · ');
 return `<div class="moduleRow">
  <button class="moduleOpen" data-act="moduleOpen:${escapeText(record.id)}">
   <strong>${escapeText(record.title)}</strong>
   <small>${detail||'没有可用入口'}</small>
  </button>
  <button class="pill ${on?'on':''}" data-act="moduleToggle:${escapeText(record.id)}">${on?'已启用':'已停用'}</button>
  <button class="moduleTrash" data-act="moduleLogs:${escapeText(record.id)}" aria-label="查看 ${escapeText(record.title)} 的日志">${icon('info',16)}</button>
  <button class="moduleTrash" data-act="moduleRemove:${escapeText(record.id)}" aria-label="删除 ${escapeText(record.title)}">${icon('x',16)}</button>
 </div>`;
}
function moduleCenter(layer){
 popup.innerHTML=`<div class="page">${header('模块中心')}
  <div class="about"><p>导入 Rex 单文件模块后，可在这里启用或删除。模块在独立沙箱中运行：只能访问 HTTPS 公网地址，不能读取本地文件。</p>
  <p><small>当前支持：列表、详情、搜索、资源线路、字幕轨道、模块存储。暂不支持 TMDB 代理、模块弹窗与网页回调。</small></p></div>
  <div class="inline">${native?act('moduleImport','导入模块文件','btn gold'):'<small class="hint">网页预览不能导入模块，请在 iPhone 应用中使用。</small>'}</div>
  <div id="moduleList"><div class="empty">正在读取模块…</div></div></div>`;
 refreshModuleCenter(layer);
}
function refreshModuleCenter(layer){
 const box=$('#moduleList');
 if(!box)return;
 if(!native){
  box.innerHTML=`<div class="empty">${icon('library',35)}网页预览不能运行外部模块<small>导入、启用与联网执行需要在 iPhone 应用中进行。</small></div>`;
  return;
 }
 loadModules(true).then(list=>{
  if(layers.at(-1)!==layer)return;
  box.innerHTML=list.length?list.map(moduleRow).join(''):`<div class="empty">${icon('library',35)}还没有导入模块</div>`;
  if(layer.error)box.insertAdjacentHTML('afterbegin',`<div class="moduleError">${escapeText(layer.error)}</div>`);
 }).catch(error=>{
  if(layers.at(-1)!==layer)return;
  box.innerHTML=`<div class="empty">${icon('info',30)}读取模块列表失败<small>${escapeText(moduleErrors[error.message]||error.message||'未知错误')}</small></div>`;
 });
}
function moduleImport(){
 if(!native){toast('请在 iPhone 应用里导入模块');return}
 moduleBridge('modulePick').then(reply=>{
  if(!reply.ok){if(reply.error!=='cancelled')toast(moduleErrors[reply.error]||'导入失败');return}
  moduleCache=null;
  toast('已导入 '+((reply.meta&&reply.meta.title)||'模块'));
  refreshModuleCenter(layers.at(-1));
 });
}
function moduleToggle(id){
 const list=moduleCache||[];
 const record=list.find(m=>m.id===id);
 if(!record)return;
 moduleBridge('moduleSet',{moduleId:id,enabled:!(record.enabled!==false)}).then(reply=>{
  if(!reply.ok){toast('操作失败');return}
  moduleCache=null;
  refreshModuleCenter(layers.at(-1));
  paint(true);
 });
}
function moduleRemove(id){
 const list=moduleCache||[];
 const record=list.find(m=>m.id===id);
 if(!record)return;
 moduleBridge('moduleSet',{moduleId:id,remove:true}).then(reply=>{
  if(!reply.ok){toast('删除失败');return}
  moduleCache=null;
  toast('已删除 '+record.title);
  refreshModuleCenter(layers.at(-1));
  paint(true);
 });
}

/* ---------- 外部模块浏览 ---------- */
const externalBase=path=>{
 if(typeof path!=='string'||!path)return '';
 if(/^https?:\/\//i.test(path))return path;
 if(path.startsWith('/'))return 'https://image.tmdb.org/t/p/w342'+path;
 return path;
};
function externalArt(item,wide=false){
 const src=externalBase(wide?(item.backdropPath||item.coverUrl||item.posterPath):(item.posterPath||item.coverUrl||item.detailPoster));
 if(!src)return `<div class="${wide?'widepic':'poster'} noArt">${icon('player',22)}</div>`;
 return `<div class="${wide?'widepic':'poster'}"><img src="${escapeText(src)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>`;
}
function externalTitle(item){return escapeText(item.title||item.name||'未命名')}
function externalSub(item){
 const bits=[];
 if(item.subtitle)bits.push(item.subtitle);
 if(item.releaseDate)bits.push(String(item.releaseDate).slice(0,4));
 if(item.rating)bits.push('★ '+item.rating);
 if(item.durationText)bits.push(item.durationText);
 if(item.mediaType)bits.push(item.mediaType==='tv'?'剧集':item.mediaType==='movie'?'电影':'');
 return escapeText(bits.filter(Boolean).join(' · '));
}
function externalDetail(layer,item){
 const detailLayer={kind:'externalDetail',moduleId:layer.moduleId,title:layer.title||'模块',
  listLayer:layer,item,scroll:0,pages:layer.pages,shared:layer.shared};
 if(layers.length)layers.at(-1).scroll=popup.scrollTop;
 layers.push(detailLayer);showLayer();
 runExternal(layer.moduleId,{op:'detail',page:1,link:item.link||''}).then(reply=>{
  if(layers.at(-1)!==detailLayer)return;
  const row=reply.ok?reply.items?.[0]:null;
  if(row)detailLayer.item=Object.assign({},item,row);
  renderExternalDetail(detailLayer,detailLayer.item);
 });
}
function externalLoading(layer,text){
 const box=$('#externalBody');
 if(box&&layers.at(-1)===layer)box.innerHTML=`<div class="empty">${escapeText(text)}</div>`;
}
function renderExternalDetail(layer,item){
 const playable=!!(item.videoUrl||layer.hasResource||item.link);
 const episodes=Array.isArray(item.episodeItems)?item.episodeItems:[];
 popup.innerHTML=`<article class="page externalPage">${header(escapeText(layer.title||'模块'))}
  <div class="extHero">${externalArt(item,true)}</div>
  <h1>${externalTitle(item)}</h1><div class="meta">${shMeta(item)}</div>
  <div class="actions">${playable?act('extPlay','播放','btn gold'):''}${act('extBack','返回列表','btn')}</div>
  ${item.description?`<p class="copy">${escapeText(item.description)}</p>`:''}
  ${episodes.length?`<h2>选集</h2><div class="list">${episodes.map((e,i)=>act('extEp:'+i,externalArt(e)+`<span class="fill"><strong>${externalTitle(e)}</strong><small>${externalSub(e)}</small></span>`+icon('play',16))).join('')}</div>`:''}
  <div class="foot">${escapeText(item.link||'')}</div></article>`;
 layer.item=item;
 layer.episodes=episodes;
}
function shMeta(item){
 return [item.releaseDate?escapeText(String(item.releaseDate)):'',item.genreTitle?escapeText(item.genreTitle):'',
  item.durationText?escapeText(item.durationText):'',item.rating?('★ '+item.rating):''].filter(Boolean)
  .map((text,i)=>`<span>${text}</span>`).join('');
}
function externalBrowse(layer){
 const entry=layer.entry||{};
 popup.innerHTML=`<div class="page">${header(escapeText(layer.title||'模块'))}
  <form id="extForm" class="search-line"><label class="bar">${icon('search',18)}<input id="extInput" type="search" enterkeyhint="search" autocomplete="off" maxlength="80" placeholder="在模块中搜索" aria-label="搜索"></label><button class="btn" type="submit">搜索</button></form>
  <div id="extControls"></div><div id="extBody"><div class="empty">正在读取…</div></div></div>`;
 if(!layer.searchable)$('#extForm').remove();
 const input=$('#extInput');
 if(input){
  input.value=layer.keyword||'';
  $('#extForm').onsubmit=e=>{
   e.preventDefault();input.blur();
   layer.keyword=input.value.trim();layer.pages=new Map();layer.page=1;layer.offsets=[0,0];
   loadExternal(layer);
  };
 }
 loadExternal(layer);
}
function externalControls(layer,view){
 layer.view=view;
 const tabs=view.entries.map((entry,i)=>{
  const active=!layer.keyword&&entry.id===layer.entryId;
  return act('extEntry:'+i,escapeText(entry.title),active?'active':'');
 }).join('');
 const filters=(view.filters||[]).map((filter,i)=>{
  const options=filter.options.map((option,j)=>`<option value="${j}"${option.value===filter.value?' selected':''}>${escapeText(option.title)}</option>`).join('');
  const selected=filter.options.find(option=>option.value===filter.value);
  return `<label class="journeyFilter"><span>${escapeText(selected?.title||filter.title)}</span>${icon('down',14)}<select data-extfilter="${i}" aria-label="${escapeText(filter.title)}">${options}</select></label>`;
 }).join('');
 const box=$('#extControls');
 if(!box)return;
 box.innerHTML=`<div class="journeyTabs">${tabs}</div><div class="journeyFilters">${filters}</div>`;
 box.onchange=e=>{
  const filter=view.filters[Number(e.target.dataset.extfilter)];
  const choice=filter?.options[Number(e.target.value)];
  if(!choice)return;
  const target=filter.global?layer.shared:layer.local;
  target[filter.name]=choice.value;
  layer.pages=new Map();layer.page=1;layer.offsets=[0,0];
  loadExternal(layer);
 };
}
function loadExternal(layer){
 if(layers.at(-1)!==layer)return;
 cancelExternal();
 layer.pages=layer.pages||new Map();layer.offsets=layer.offsets||[0,0];
 layer.shared=layer.shared||{};layer.local=layer.local||{};
 const {page,keyword}=layer;
 const request=keyword?{op:'search',keyword,page,params:{...layer.shared}}:
  {op:'list',page,params:{...layer.shared,...layer.local},view:1};
 if(!keyword&&layer.entryId)request.entryId=layer.entryId;
 if(layer.pages.has(page)){
  const cached=layer.pages.get(page);
  if(cached.view&&!keyword)applyExternalView(layer,cached.view);
  renderExternal(layer,cached);return;
 }
 const read=n=>layer.pages.has(n)?Promise.resolve(layer.pages.get(n)):
  runExternal(layer.moduleId,{...request,page:n}).then(reply=>{if(reply.ok)layer.pages.set(n,reply);return reply});
 externalLoading(layer,'正在读取模块…');
 read(page).then(reply=>{
  if(layers.at(-1)!==layer)return;
  if(!reply.ok){renderExternalError(layer,reply.error);return}
  if(reply.view&&!keyword){applyExternalView(layer,reply.view);if(!layer.entryId)layer.entryId=reply.view.entryId}
  const end=(layer.offsets[page+1]=(layer.offsets[page]||0)+reply.items.length);
  if(!reply.view?.pageable||!reply.items.length||(reply.view.pageSize&&reply.items.length<reply.view.pageSize)){
   reply.hasNext=false;renderExternal(layer,reply);return;
  }
  read(page+1).then(next=>{
   if(layers.at(-1)!==layer)return;
   reply.hasNext=!!(next.ok&&next.items.length>0);
   renderExternal(layer,reply);
  });
 });
}
function applyExternalView(layer,view){
 externalControls(layer,view);
}
function renderExternalError(layer,code){
 const box=$('#extBody');
 if(!box)return;
 box.innerHTML=`<div class="empty">${icon('info',32)}${escapeText(moduleErrors[code]||'模块没有返回可用数据')}${act('extRetry','重试','btn')}</div>`;
}
function renderExternal(layer,reply){
 layer.reply=reply;
 const rows=reply.items;
 const summary=layer.keyword?'搜索结果':escapeText(reply.view?.entries?.find(e=>e.id===layer.entryId)?.title||'');
 const cards=rows.map((item,i)=>{
  const wide=!!(item.backdropPath||item.subtitle||item.description);
  const index=layer.rowIndex=layer.rowIndex||new Map();
  index.set(i,item);
  return act('extInfo:'+i,wide?
   `<div class="widepic">${externalArt(item,true)}</div><span class="fill"><strong>${externalTitle(item)}</strong><small>${externalSub(item)}</small></span>`+icon('next',16):
   `<div class="posterWrap">${externalArt(item)}</div><strong>${externalTitle(item)}</strong><small>${externalSub(item)}</small>`,'extItem'+(wide?' extWide':''));
 }).join('');
 const body=$('#extBody');
 if(!body)return;
 body.innerHTML=`<div class="section-title"><h2>${summary}</h2><small>${rows.length?'第 '+layer.page+' 页':''}</small></div>`+
  (cards||`<div class="empty">${layer.page>1?'已经浏览完全部结果':'没有找到内容'}</div>`)+
  `<div class="journeyPages">${layer.page>1?act('extPrev',icon('back',16)+'上一页','pill'):''}${reply.hasNext?act('extNext','下一页'+icon('next',16),'pill on'):''}</div>`+
  `<div class="foot">${escapeText(reply.meta?.title||layer.title||'')} · v${escapeText(reply.meta?.version||'')}</div>`;
}
function externalPlay(layer,item){
 item=item||layer.item;
 if(!item){toast('没有可播放的内容');return}
 const headers=item.customHeaders||{};
 const direct=item.videoUrl;
 if(direct){
  if(native)native.postMessage({kind:'stream',url:direct,headers,start:0});
  else toast('网页预览不能播放模块线路');
  return;
 }
 if(!layer.hasResource){
  if(native&&item.link)externalTryResource(layer,item);
  else toast('这个模块没有资源入口');
  return;
 }
 externalTryResource(layer,item);
}
function externalTryResource(layer,item){
 toast('正在获取播放线路…');
 const context={};
 const links={id:String(item.id??''),type:item.mediaType==='tv'?'tv':'movie',
  seriesName:item.title||item.name||'',link:item.link||''};
 for(const key in links)if(links[key])context[key]=links[key];
 runExternal(layer.moduleId,{op:'resource',page:1,context}).then(reply=>{
  if(!reply.ok||!reply.items?.length){toast(moduleErrors[reply.error]||'没有可用的播放线路');return}
  const stream=reply.items[0];
  if(native)native.postMessage({kind:'stream',url:stream.url,headers:stream.customHeaders||{},start:0});
  else toast('网页预览不能播放模块线路');
 });
}

/* ---------- 外部模块图层动作 ---------- */
function openExternalModule(id){
 const modules=moduleCache||[];
 const record=modules.find(m=>m.id===id);
 if(!record)return;
 if(!native){toast('网页预览不能运行外部模块');return}
 if(record.enabled===false){toast('模块已停用');return}
 if(record.entries===0&&!record.searchable){toast('模块没有可用入口');return}
 if(layers.length)layers.at(-1).scroll=popup.scrollTop;
 const layer={kind:'external',moduleId:id,title:record.title,searchable:record.searchable,
  pages:new Map(),page:1,offsets:[0,0],shared:{},local:{},keyword:'',entryId:null,hasResource:record.hasResource!==false};
 layers.push(layer);
 popup.hidden=false;lock();
 // 先取入口清单，再按入口加载列表。
 runExternal(id,{op:'inspect'}).then(reply=>{
  if(layers.at(-1)!==layer)return;
  if(!reply.ok||!reply.view){renderExternalError(layer,reply.error||'entry');return}
  layer.view=reply.view;
  layer.title=reply.meta?.title||layer.title;
  layer.hasResource=reply.view.hasResource!==false;
  layer.hasSubtitle=!!reply.view.hasSubtitle;
  externalBrowse(layer);
 });
}
function extEntry(index){
 const layer=layers.at(-1);
 const entry=layer?.view?.entries?.[Number(index)];
 if(!entry)return;
 if(layer.entryId!==entry.id)layer.local={};
 layer.entryId=entry.id;layer.keyword='';layer.pages=new Map();layer.offsets=[0,0];layer.page=1;
 popup.scrollTop=layer.scroll=0;
 loadExternal(layer);
}
function extPage(delta){
 const layer=layers.at(-1);
 if(layer?.kind!=='external'||!layer.reply)return;
 if(delta<0&&layer.page<=1)return;
 if(delta>0&&!layer.reply.hasNext)return;
 layer.page+=delta;layer.reply=null;
 popup.scrollTop=layer.scroll=0;
 $('#extBody').innerHTML='<div class="empty">正在读取…</div>';
 loadExternal(layer);
}
function extInfo(index){
 const layer=layers.at(-1);
 const item=layer?.reply?.items?.[Number(index)];
 if(!item)return;
 if(!item.link){externalDetail(layer,item);return}
 externalDetail(layer,item);
}
function extEpisode(index){
 const layer=layers.at(-1);
 const row=layer?.episodes?.[Number(index)];
 if(!row)return;
 const merged=Object.assign({},layer.item,row,{episodeItems:undefined});
 layer.item=merged;
 externalPlay(layer,merged);
}

/* ---------- 模块调试日志 ---------- */
function moduleLogs(id){
 const list=moduleCache||[];
 const record=list.find(m=>m.id===id);
 if(!record)return;
 if(layers.length)layers.at(-1).scroll=popup.scrollTop;
 const layer={kind:'moduleLogs',moduleId:id,title:record.title,lines:null};
 layers.push(layer);showLayer();
 moduleBridge('moduleLogs',{moduleId:id}).then(reply=>{
  if(layers.at(-1)!==layer)return;
  layer.lines=reply.ok&&Array.isArray(reply.logs)?reply.logs:[];
  renderModuleLogs(layer);
 }).catch(()=>{
  if(layers.at(-1)!==layer)return;
  layer.lines=[];renderModuleLogs(layer);
 });
}
function renderModuleLogs(layer){
 popup.innerHTML=`<div class="page">${header(escapeText(layer.title||'模块'))}
  <div class="about"><p>最近 120 条 console 输出。模块没有记录时会显示为空。</p></div>
  <div class="logList">${layer.lines?.length?layer.lines.map(line=>`<code>${escapeText(line)}</code>`).join(''):'<div class="empty">还没有调试日志</div>'}</div></div>`;
}
