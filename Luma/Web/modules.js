'use strict';
// 外部 Rex 模块。原生包经 JSContext 沙箱执行，网页预览只能管理列表，不能联网执行。
const moduleErrors={source:'模块文件无法读取',metadata:'模块信息不完整',version:'模块需要更高的脚本引擎版本',entry:'找不到模块入口',argument:'请检查筛选条件和搜索词',execution:'模块运行失败',result:'模块返回的数据不完整',timeout:'模块运行超时',disabled:'模块已停用',storage:'模块无法保存',missing:'模块不存在',network:'模块网络请求失败'};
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
  <p><small>支持列表、详情、搜索、资源线路、外挂字幕与弹幕。字幕会在播放器右上角显示开关，弹幕按滚动/顶部/底部三种模式渲染。暂不支持 TMDB 代理、模块弹窗与网页回调。</small></p></div>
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
  const demo=`<div class="moduleDemo"><div class="fill"><strong>自检模块</strong><small>内置字幕与弹幕，用来验证显示效果</small></div>${act('moduleDemo','一键导入','btn gold')}</div>`;
  box.innerHTML=(list.length?list.map(moduleRow).join(''):`<div class="empty">${icon('library',35)}还没有导入模块</div>`)+demo;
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
function moduleDemo(){
 if(!native){toast('请在 iPhone 应用里导入模块');return}
 moduleBridge('moduleDemo').then(reply=>{
  if(!reply.ok){toast(moduleErrors[reply.error]||'导入失败');return}
  moduleCache=null;
  toast('已导入 '+((reply.meta&&reply.meta.title)||'自检模块'));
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
 return '';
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
 const target={kind:'externalDetail',moduleId:layer.moduleId,title:layer.title||'模块',
  hasResource:layer.hasResource,hasSubtitle:layer.hasSubtitle,hasDanmu:layer.hasDanmu,inspect:layer.inspect,
  local:layer.local,shared:layer.shared,original:item,item,selected:-1,error:'',loading:false,scroll:0};
 layer.scroll=popup.scrollTop;layers.push(target);showLayer();
 if(item.link&&layer.inspect?.hasDetail!==false)loadExternalDetail(target);
}
async function loadExternalDetail(layer){
 if(layer?.kind!=='externalDetail')return;
 layer.loading=true;layer.error='';renderExternalDetail(layer,layer.item);
 const reply=await runExternal(layer.moduleId,{op:'detail',page:1,link:layer.original.link});
 if(layers.at(-1)!==layer||reply.error==='cancelled')return;
 layer.loading=false;
 const row=reply.ok&&reply.items?.[0];
 if(row)layer.item={...layer.original,...row};
 else layer.error=moduleErrors[reply.error]||'没有读取到详情';
 renderExternalDetail(layer,layer.item);
}
function renderExternalDetail(layer,item){
 const episodes=Array.isArray(item.episodeItems)?item.episodeItems:[];
 const playable=!!(item.videoUrl||layer.hasResource||episodes.length);
 const selected=layer.selected>=0?episodes[layer.selected]:null;
 const playText=selected?'播放 '+(selected.title||selected.name||'所选剧集'):episodes.length?'播放首集':'播放';
 const status=layer.loading?'<p class="hint" role="status">正在读取详情…</p>':
  layer.error?`<div class="moduleError">${escapeText(layer.error)} ${act('extDetailRetry','重新读取','pill')}</div>`:'';
 const start=50*Math.min(Math.max(0,layer.group||0),Math.max(0,Math.ceil(episodes.length/50)-1));
 const groups=episodes.length<=50?'':`<div class="extRanges"><span>分集范围</span><select id="extRange" aria-label="选择分集范围">${Array.from({length:Math.ceil(episodes.length/50)},(_,g)=>`<option value="${g}"${start===g*50?' selected':''}>${g*50+1} – ${Math.min((g+1)*50,episodes.length)}</option>`).join('')}</select></div>`;
 const rows=episodes.slice(start,start+50).map((e,j)=>{const i=j+start;return act('extEp:'+i,escapeText(e.title||e.name||`第 ${e.episode??i+1} 集`),
  'extEpisode'+(layer.selected===i?' current':''),'',`aria-pressed="${layer.selected===i}"`)}).join('');
 // 模块能力角标：一眼看出这次播放有没有字幕与弹幕，避免装完才发现没有。
 const caps=[layer.hasSubtitle?'字幕':'',layer.hasDanmu?'弹幕':'',item.externalSubtitles?.length?'自带字幕':''].filter(Boolean);
 const capRow=caps.length?`<div class="extCaps">${caps.map(c=>`<span class="extCap">${c}</span>`).join('')}</div>`:'';
 popup.innerHTML=`<article class="page externalPage">${header(escapeText(layer.title||'模块'))}
  <div class="extSummary">${externalArt(item)}<div class="fill"><h1>${externalTitle(item)}</h1><div class="meta">${shMeta(item)}</div>${capRow}</div></div>
  ${status}<div class="actions">${!layer.loading&&playable?act('extPlay',icon('play',16)+`<span>${escapeText(playText)}</span>`,'btn gold'):''}${act('extBack','返回列表','btn')}</div>
  <div id="extProgress" role="status"></div>
  ${episodes.length?`<div class="section-title"><h2>选集</h2><small>共 ${episodes.length} 集</small></div>${groups}<div class="extEpisodes">${rows}</div>`:''}
  ${item.description?`<h2>简介</h2><p class="copy">${escapeText(item.description)}</p>`:''}</article>`;
 layer.episodes=episodes;
 const range=$('#extRange');
 if(groups&&range)range.onchange=()=>{
  const index=Number(range.value);
  if(!Number.isInteger(index)||index<0||index*50>=episodes.length)return;
  const y=popup.scrollTop;layer.group=index;
  renderExternalDetail(layer,item);popup.scrollTop=y;
 };
}
function shMeta(item){
 return [item.releaseDate?escapeText(String(item.releaseDate)):'',item.genreTitle?escapeText(item.genreTitle):'',
  item.durationText?escapeText(item.durationText):'',item.rating?('★ '+item.rating):''].filter(Boolean)
  .map((text,i)=>`<span>${text}</span>`).join('');
}
// 先展示全局项，即使片库请求失败也可以改设置。
async function inspectExternal(layer){
 popup.innerHTML=`<div class="page">${header(escapeText(layer.title))}<div id="extBody"><div class="empty">正在读取模块…</div></div></div>`;
 const reply=await runExternal(layer.moduleId,{op:'inspect'});
 if(layers.at(-1)!==layer||reply.error==='cancelled')return;
 if(!reply.ok||!reply.view){renderExternalError(layer,reply.error||'entry');return}
 layer.inspect=reply.view;
 layer.title=reply.meta?.title||layer.title;
 layer.searchable=!!reply.view.searchable;
 layer.entryId=layer.entryId||reply.view.entries[0]?.id;
 layer.hasResource=!!reply.view.hasResource;
 layer.hasSubtitle=!!reply.view.hasSubtitle;
 layer.hasDanmu=!!reply.view.hasDanmu;
 externalBrowse(layer);
}
function externalBrowse(layer){
 if(!layer.inspect){inspectExternal(layer);return}
 popup.innerHTML=`<div class="page extLibrary">${header(escapeText(layer.title||'模块'))}
  ${layer.searchable?`<form id="extForm" class="search-line"><label class="bar">${icon('search',18)}<input id="extInput" type="search" enterkeyhint="search" autocomplete="off" maxlength="80" placeholder="在模块中搜索" aria-label="搜索"></label><button class="btn" type="submit">搜索</button></form>`:''}
  <div id="extPrefs"></div><div id="extCaps"></div><div id="extControls"></div><div id="extBody"></div></div>`;
 const capBox=$('#extCaps');
 if(capBox){
  const caps=[layer.hasSubtitle?'支持字幕':'',layer.hasDanmu?'支持弹幕':''].filter(Boolean);
  capBox.innerHTML=caps.length?`<div class="extCaps">${caps.map(c=>`<span class="extCap">${c}</span>`).join('')}</div>`:'';
 }
 const input=$('#extInput');
 if(layer.searchable&&input){
  input.value=layer.keyword;
  $('#extForm').onsubmit=e=>{
   e.preventDefault();input.blur();
   layer.keyword=input.value.trim();layer.searchParams={};resetExternal(layer);
  };
 }
 externalSettings(layer,layer.inspect.filters||[]);
 externalControls(layer,layer.inspect);
 loadExternal(layer);
}
function externalSettings(layer,filters){
 const box=$('#extPrefs');
 const inputs=filters.filter(f=>f.type==='input'&&f.global);
 if(!box||!inputs.length)return;
 box.innerHTML=`<details class="extSettings"><summary>模块设置 <small>${inputs.some(f=>f.configured)?'已配置':'使用默认值'}</small></summary>
 <p class="hint">仅在此设备保存，内容会传给当前模块。只为信任的模块填写。</p>
 ${inputs.map((f,i)=>`<form data-pref="${i}"><label>${escapeText(f.title)}
 <input type="text" maxlength="1024" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="${f.configured?'已保存，输入新值可替换':'输入自定义值'}"></label>
 <div class="inline"><button type="submit" class="pill on">保存并刷新</button>${f.configured?'<button type="button" class="pill">恢复默认</button>':''}</div></form>`).join('')}</details>`;
 box.querySelectorAll('form').forEach((form,i)=>{
  const save=async value=>{
   if(layer.saving)return;
   layer.saving=true;
   const result=await moduleBridge('modulePreferences',{moduleId:layer.moduleId,changes:{[inputs[i].name]:value}});
   layer.saving=false;
   if(layers.at(-1)!==layer)return;
   if(!result.ok){toast(moduleErrors[result.error]||'保存失败');return}
   toast(value?'设置已保存':'已恢复默认值');
   layer.inspect=null;clearExternalPages(layer);inspectExternal(layer);
  };
  const field=form.querySelector('input');
  form.onsubmit=e=>{e.preventDefault();const value=field.value.trim();if(!value){toast('请先填写参数');return}field.blur();save(value)};
  const clear=form.querySelector('[type="button"]');
  if(clear)clear.onclick=()=>save('');
 });
}
function clearExternalPages(layer){
 layer.pages=new Map();layer.page=1;layer.offsets=[0,0];layer.reply=null;
 popup.scrollTop=layer.scroll=0;
}
function resetExternal(layer){clearExternalPages(layer);loadExternal(layer)}
function externalControls(layer,view){
 layer.view=view;
 const tabs=view.entries.map((entry,i)=>{
  const active=!layer.keyword&&entry.id===layer.entryId;
  return act('extEntry:'+i,escapeText(entry.title),active?'active':'');
 }).join('');
 const filters=(view.filters||[]).map((filter,i)=>{
  if(!Array.isArray(filter.options))return '';
  const options=filter.options.map((option,j)=>`<option value="${j}"${option.value===filter.value?' selected':''}>${escapeText(option.title)}</option>`).join('');
  const selected=filter.options.find(option=>option.value===filter.value);
  return `<label class="journeyFilter"><span>${escapeText(selected?.title||filter.title)}</span>${icon('down',14)}<select data-extfilter="${i}" aria-label="${escapeText(filter.title)}">${options}</select></label>`;
 }).join('');
 const box=$('#extControls');
 if(!box)return;
 box.innerHTML=`<div class="journeyTabs">${tabs}</div><div class="journeyFilters">${filters}</div>`;
 box.onchange=e=>{
  const filter=view.filters[Number(e.target.dataset.extfilter)];
  const choice=filter?.options?.[Number(e.target.value)];
  if(!choice)return;
  const target=filter.global?layer.shared:(layer.keyword?layer.searchParams:layer.local);
  target[filter.name]=choice.value;
  resetExternal(layer);
 };
}
async function loadExternal(layer){
 if(layers.at(-1)!==layer)return;
 cancelExternal();
 const body=$('#extBody'),{page,keyword,pages}=layer;
 if(!body)return;
 if(!keyword&&!layer.entryId){body.innerHTML='<div class="empty">输入关键词开始搜索</div>';return}
 const request={op:keyword?'search':'list',page,offset:layer.offsets[page]||0,view:1,
  params:{...layer.shared,...(keyword?layer.searchParams:layer.local)}};
 if(keyword)request.keyword=keyword;else request.entryId=layer.entryId;
 let reply=pages.get(page);
 if(!reply){
  layer.reply=null;
  body.innerHTML='<div class="empty" role="status">正在加载…</div>';
  reply=await runExternal(layer.moduleId,request);
  if(layers.at(-1)!==layer||layer.pages!==pages||layer.page!==page||reply.error==='cancelled')return;
  if(!reply.ok||!Array.isArray(reply.items)){renderExternalError(layer,reply.error);return}
  const count=reply.items.length;
  layer.offsets[page+1]=request.offset+count;
  // 当前页立即渲染，下一页只在用户翻页时请求。保留有限的返回缓存。
  reply.hasNext=!!(reply.view?.pageable&&count&&(!reply.view.pageSize||count>=reply.view.pageSize));
  pages.set(page,reply);
  if(pages.size>8)pages.delete(pages.keys().next().value);
  if(page>1&&!count&&pages.has(page-1))pages.get(page-1).hasNext=false;
 }
 if(reply.view)externalControls(layer,reply.view);
 renderExternal(layer,reply);
}
function renderExternalError(layer,code){
 const box=$('#extBody');
 if(!box)return;
 box.innerHTML=`<div class="empty">${icon('info',32)}${escapeText(moduleErrors[code]||'模块没有返回可用数据')}${act('extRetry','重试','btn')}${layer.page>1?act('extPrev','返回上一页','pill'):''}</div>`;
}
function renderExternal(layer,reply){
 layer.reply=reply;
 const rows=reply.items;
 const summary=layer.keyword?'搜索结果':escapeText(reply.view?.entries?.find(e=>e.id===layer.entryId)?.title||'片库');
 const cards=rows.map((item,i)=>act('extInfo:'+i,externalArt(item)+
  `<strong class="clip">${externalTitle(item)}</strong><small>${externalSub(item)}</small>`,'tile extItem')).join('');
 const body=$('#extBody');
 if(!body)return;
 body.innerHTML=`<div class="section-title"><h2>${summary}</h2><small>第 ${layer.page} 页 · ${rows.length} 条</small></div>`+
  (cards?`<div class="grid">${cards}</div>`:`<div class="empty">${layer.page>1?'已经浏览完全部结果':'没有找到内容'}</div>`)+
  `<div class="journeyPages">${layer.page>1?act('extPrev',icon('back',16)+'上一页','pill'):''}${reply.hasNext?act('extNext','下一页'+icon('next',16),'pill on'):''}</div>`+
  `<div class="foot">${escapeText(reply.meta?.title||layer.title||'')} · v${escapeText(reply.meta?.version||'')}</div>`;
}
function extEpisode(index){
 const layer=layers.at(-1),row=layer?.episodes?.[Number(index)];
 if(!row||layer.loading)return;
 layer.selected=Number(index);
 const y=popup.scrollTop;
 renderExternalDetail(layer,layer.item);popup.scrollTop=y;
 externalPlay(layer);
}
function externalContext(item,episode){
 const raw={id:episode?.id??item.id,type:['tv','movie'].includes(item.mediaType)?item.mediaType:'other',
  seriesName:item.title||item.name,episodeName:episode?.title||episode?.name,
  season:episode?.season??item.season,episode:episode?.episode??item.episode,
  link:episode?.link||item.link,airDate:episode?.releaseDate||item.releaseDate,
  runtime:episode?.duration??item.duration,tmdbId:item.type==='tmdb'?item.id:item.tmdbId,imdbId:item.imdbId};
 const context={};
 for(const [key,value] of Object.entries(raw))if(value!=null&&value!=='')context[key]=String(value);
 return context;
}
async function externalPlay(layer){
 if(layer?.kind!=='externalDetail'||layer.loading||layers.at(-1)!==layer)return;
 if(!native){toast('网页预览不能播放模块线路');return}
 const item=layer.item,episode=layer.episodes?.[Math.max(0,layer.selected)];
 const direct=episode||item;
 cancelExternal();
 if(direct.videoUrl){startExternalStream({url:direct.videoUrl,customHeaders:direct.customHeaders||item.customHeaders},layer,item,episode);return}
 if(!layer.hasResource){toast('这个模块没有资源入口');return}
 const box=$('#extProgress');if(box)box.textContent='正在获取播放线路…';
 const context=externalContext(item,episode);
 const reply=await runExternal(layer.moduleId,{op:'resource',page:1,context,params:{...layer.shared}});
 if(layers.at(-1)!==layer||reply.error==='cancelled')return;
 if(!reply.ok||!reply.items?.length){
  if(box)box.textContent=moduleErrors[reply.error]||'没有可用的播放线路';return;
 }
 if(box)box.textContent='';
 if(reply.items.length===1){startExternalStream(reply.items[0],layer,item,episode);return}
 layer.scroll=popup.scrollTop;
 layers.push({kind:'extStreams',item,episode,streams:reply.items,selected:-1,scroll:0,
  moduleId:layer.moduleId,hasSubtitle:layer.hasSubtitle,hasDanmu:layer.hasDanmu});showLayer();
}
let playSerial=0;
function startExternalStream(stream,layer,item,episode){
 const session='p'+(++playSerial);
 const direct=episode||item;
 // 条目自带的外挂字幕直接随起播消息发出，模块字幕入口的结果稍后补齐。
 const tracks=[], seen=new Set();
 // 选中剧集与父条目都可能带字幕，同一地址只保留第一次出现的。
 for(const track of [...(direct.externalSubtitles||[]),...(direct===item?[]:item.externalSubtitles||[])]){
  if(!track||(!track.url&&!track.content))continue;
  const key=track.url||('inline:'+track.title);
  if(seen.has(key))continue;
  seen.add(key);
  // 内联字幕直接带正文，不用再下载。
  if(track.content){tracks.push({content:track.content,title:track.title||'内嵌字幕',isDefault:!!track.isDefault});}
  else tracks.push({url:track.url,title:track.title||'外挂字幕',lang:track.language||track.lang,
   isDefault:!!track.isDefault,customHeaders:track.customHeaders||{}});
  if(tracks.length>=4)break;
 }
 openSource({kind:'stream',url:stream.url,headers:stream.customHeaders||{},start:0,session,
  subtitles:tracks.length?tracks.slice(0,4):undefined});
 // 播放不等待字幕与弹幕：起播后再按会话补齐，失败只是少一层内容。
 collectExtras(session,layer,item,episode).catch(()=>{});
}
// 弹幕先按片名找番剧，再按集数匹配分集。匹配不到就用第一条。
function pickAnime(rows,context){
 const names=[context.seriesName,context.title].filter(Boolean).map(t=>String(t).replace(/\s+/g,'').toLowerCase());
 return rows.find(row=>names.includes(String(row.animeTitle||'').replace(/\s+/g,'').toLowerCase()))||rows[0];
}
function pickEpisode(rows,episode,context){
 const wanted=Number(episode?.episode??context.episode);
 if(Number.isFinite(wanted)){
  const hit=rows.find(row=>Number(row.episodeNumber)===wanted);
  if(hit)return hit;
 }
 return rows[0];
}
async function loadDanmuChain(layer,item,episode,context){
 const base={title:context.title||context.seriesName,seriesName:context.seriesName,type:context.type,
  season:context.season,episode:context.episode,tmdbId:context.tmdbId,imdbId:context.imdbId};
 const search=await runExternal(layer.moduleId,{op:'danmuSearch',page:1,extra:base},20000);
 if(!search.ok||!Array.isArray(search.items)||!search.items.length)return null;
 const anime=pickAnime(search.items,context);
 const ids={animeId:anime.animeId,bangumiId:anime.bangumiId};
 const detail=await runExternal(layer.moduleId,{op:'danmuDetail',page:1,extra:{...base,...ids}},20000);
 if(!detail.ok||!Array.isArray(detail.items)||!detail.items.length)return null;
 const chosen=pickEpisode(detail.items,episode,context);
 const comments=await runExternal(layer.moduleId,{op:'danmuComments',page:1,
  extra:{...base,...ids,commentId:chosen.episodeId}},20000);
 return comments.ok&&Array.isArray(comments.items)&&comments.items.length?comments.items:null;
}
async function collectExtras(session,layer,item,episode){
 if(!native||!layer||!layer.moduleId)return;
 const context=externalContext(item,episode);
 // 弹幕入口按「片名」搜索，电影没有分集名时沿用剧名。
 if(!context.title)context.title=context.seriesName||context.episodeName||'';
 const subtitles=[];
 if(layer.hasSubtitle){
  const reply=await runExternal(layer.moduleId,{op:'subtitle',page:1,
   context:{...context,title:context.seriesName||context.title}},18000);
  if(reply.ok&&Array.isArray(reply.items))subtitles.push(...reply.items);
 }
 const danmu=layer.hasDanmu?await loadDanmuChain(layer,item,episode,context):null;
 if(!subtitles.length&&!danmu)return;
 const message={kind:'overlayExtras',session};
 if(subtitles.length)message.subtitles=subtitles.slice(0,4);
 if(danmu)message.danmu=danmu;
 try{native.postMessage(message)}catch(_){}
}
function renderStreams(layer){
 const rows=layer.streams.map((stream,i)=>act('extStream:'+i,
  `<span class="extStreamIcon">${icon('play',16)}</span><span class="fill"><strong>${escapeText(stream.name)}</strong><small>${escapeText(stream.description||'线路 '+(i+1))}</small></span>${icon('next',16)}`,
  'extStreamRow'+(layer.selected===i?' current':''))).join('');
 popup.innerHTML=`<div class="page extStreamsPage">${header('选择线路')}
  <h1>${externalTitle(layer.item)}</h1><p class="hint">${layer.episode?externalTitle(layer.episode)+' · ':''}${layer.streams.length} 条线路可选</p>
  <div class="extStreamList">${rows}</div>${act('extBack','返回详情','btn')}</div>`;
}
function chooseStream(layer,index){
 if(layer?.kind!=='extStreams'||!layer.streams[index])return;
 layer.selected=index;
 const top=popup.scrollTop;renderStreams(layer);popup.scrollTop=top;
 startExternalStream(layer.streams[index],layer,layer.item,layer.episode);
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
  pages:new Map(),page:1,offsets:[0,0],shared:{},local:{},keyword:'',entryId:null,hasResource:false,searchParams:{}};
 layers.push(layer);
 showLayer();
}
function extEntry(index){
 const layer=layers.at(-1);
 const entry=layer?.view?.entries?.[Number(index)];
 if(!entry)return;
 if(layer.entryId!==entry.id)layer.local={};
 layer.entryId=entry.id;layer.keyword='';
 const input=$('#extInput');if(input)input.value='';
 resetExternal(layer);
}
function extPage(delta){
 const layer=layers.at(-1);
 if(layer?.kind!=='external'||(delta>0&&!layer.reply))return;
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
 externalDetail(layer,item);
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
