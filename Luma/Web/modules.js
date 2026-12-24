'use strict';
// 外部 Rex 模块。原生包经 JSContext 沙箱执行，网页预览只能管理列表，不能联网执行。
const moduleErrors={source:'模块文件无法读取',metadata:'模块信息不完整',version:'模块需要更高的脚本引擎版本',entry:'找不到模块入口',argument:'请检查筛选条件和搜索词',execution:'模块运行失败',result:'模块返回的数据不完整',timeout:'模块运行超时',disabled:'模块已停用',storage:'模块无法保存',missing:'模块不存在',network:'模块网络请求失败'};
let moduleSerial=0,moduleFlight=null,moduleCache=null;

function moduleBridge(kind,extra={},timeout=0){
 const token=++moduleSerial;
 return new Promise(resolve=>{
  if(!native){resolve({ok:false,error:'native'});return}
  let timer=0;
  const done=reply=>{if(timer)clearTimeout(timer);resolve(reply&&typeof reply==='object'?reply:{ok:false,error:'execution'})};
  modulePending.set(token,done);
  if(Number.isFinite(timeout)&&timeout>0)timer=setTimeout(()=>{
   if(modulePending.get(token)!==done)return;
   modulePending.delete(token);timer=0;resolve({ok:false,error:'timeout'});
  },timeout);
  try{native.postMessage(Object.assign({kind},extra,{token}))}
  catch(_){modulePending.delete(token);if(timer)clearTimeout(timer);resolve({ok:false,error:'execution'})}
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
 popup.innerHTML=`<div class="page td modulePage"><header class="page-top"><div class="kicker">Modules</div><h1>模块中心</h1><p>导入、启用与连接服务</p></header>
  <div class="about"><p>导入单文件模块后，可在这里启用或删除。模块在独立沙箱中运行：只能访问 HTTPS 公网地址，不能读取本地文件。</p>
  <p><small>支持列表、详情、搜索、资源线路、外挂字幕、弹幕与 TMDB 代理。字幕会在播放器右上角显示开关，弹幕按滚动/顶部/底部三种模式渲染。暂不支持模块弹窗与网页回调。</small></p></div>
  <div class="inline">${native?act('moduleImport','导入模块文件','btn gold'):'<small class="hint">网页预览不能导入模块，请在 iPhone 应用中使用。</small>'}</div>
  <div class="sec-line"><span>已安装模块</span></div>
  <div id="moduleList"><div class="empty">正在读取模块…</div></div>
  <div class="sec-line"><span>服务与账号</span></div>
  <div id="tmdbBox"></div>
  <div id="embyBox"></div>
  <div id="jellyfinBox"></div></div>`;
 if(native)tmdbRefreshStatus(layer);
 else{
  const box=$('#tmdbBox');
  if(box)box.innerHTML=`<div class="about"><p>TMDB 密钥保存在 iPhone 本机，网页预览不能保存。预览里的「TMDB 发现」使用内置示例数据。</p></div>`;
 }
 // Emby 登录状态与 TMDB 一样放在模块中心，避免首页多一个入口占位。
 if(typeof embyStatus==='function'){
  embyStatus(true).then(()=>{
   if(layers.at(-1)!==layer)return;
   const box=$('#embyBox');
   if(!box)return;
   box.innerHTML=embyLoginForm();
   embyBindSettings(box,layer);
  }).catch(()=>{});
 }
 if(typeof jellyfinStatus==='function'){
  jellyfinStatus(true).then(()=>{
   if(layers.at(-1)!==layer)return;
   const box=$('#jellyfinBox');
   if(box){box.innerHTML=jellyfinLoginForm();jellyfinBindSettings(box,layer)}
  }).catch(()=>{});
 }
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

/* ---------- TMDB 密钥与代理 ---------- */
let tmdbConfigured=null;
function tmdbRefreshStatus(layer){
 moduleBridge('tmdbStatus').then(reply=>{
  if(!reply?.ok)return;
  tmdbConfigured=!!reply.configured;
  const box=$('#tmdbBox');
  if(!box||layers.at(-1)!==layer)return;
  renderTmdbSettings(box,layer);
 }).catch(()=>{});
}
function renderTmdbSettings(box,layer){
 const ready=tmdbConfigured===true;
 box.innerHTML=`<details class="extSettings tmdbSettings"${ready?'':' open'}><summary>TMDB 元数据 <small>${ready?'已配置':'未配置'}</small></summary>
  <p class="hint">模块与内置 TMDB 详情页通过映屿代请求 TMDB，密钥只保存在本机，不会交给模块。可在 themoviedb.org 的账户设置里获取 API Key（v3）或 Read Access Token（v4）。</p>
  <form id="tmdbForm"><label>API 密钥
   <input id="tmdbKey" type="text" maxlength="512" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="${ready?'已保存，输入新值可替换':'粘贴 v3 API Key 或 v4 Token'}"></label>
   <div class="inline"><button type="submit" class="pill on">保存</button>${ready?'<button type="button" class="pill" id="tmdbClear">清除</button>':''}</div>
  </form></details>`;
 const form=$('#tmdbForm');
 if(form)form.onsubmit=e=>{
  e.preventDefault();
  const field=$('#tmdbKey'),key=field?field.value.trim():'';
  if(!key){toast('请先填写密钥');return}
  field.blur();
  toast('正在验证密钥…');
  moduleBridge('tmdbSetKey',{key}).then(reply=>{
   if(layers.at(-1)!==layer)return;
   if(!reply.ok){
    tmdbConfigured=!!reply.configured;
    toast(reply.error==='key'?'TMDB 拒绝了这把密钥':reply.error==='argument'?'密钥格式不正确':'保存失败');
    const host=$('#tmdbBox');
    if(host)renderTmdbSettings(host,layer);
    return;
   }
   tmdbConfigured=!!reply.configured;
   toast(reply.verified===false?'已保存，但这次没能联网校验':'TMDB 密钥已保存');
   const host=$('#tmdbBox');
   if(host)renderTmdbSettings(host,layer);
  });
 };
 const clear=$('#tmdbClear');
 if(clear)clear.onclick=()=>{
  moduleBridge('tmdbSetKey',{key:''}).then(reply=>{
   if(layers.at(-1)!==layer)return;
   if(!reply.ok){toast('清除失败');return}
   tmdbConfigured=false;
   toast('已清除 TMDB 密钥');
   const host=$('#tmdbBox');
   if(host)renderTmdbSettings(host,layer);
  });
 };
}
// TMDB 请求同样走带 token 的回复通道，密钥从不下发到网页。
// 网页预览没有原生代理，用内置示例数据把页面跑起来，方便检查排版。
const TMDB_EPISODE_PAGE=60;   // 分集一页的格数
const TMDB_SEASON_PAGE=16;    // 分季一页的格数
const tmdbDemo={
 'movie/popular':{results:[
  {id:603,title:'黑客帝国',poster_path:'media/spring-p.jpg',backdrop_path:'media/spring.jpg',release_date:'1999-03-30',vote_average:8.2},
  {id:27205,title:'盗梦空间',poster_path:'media/sing-p.jpg',backdrop_path:'media/sing.jpg',release_date:'2010-07-15',vote_average:8.4},
  {id:155,title:'蝙蝠侠：黑暗骑士',poster_path:'media/wing-p.jpg',backdrop_path:'media/wing.jpg',release_date:'2008-07-16',vote_average:8.5},
  {id:680,title:'低俗小说',poster_path:'media/charge-p.jpg',backdrop_path:'media/charge.jpg',release_date:'1994-09-10',vote_average:8.5},
  {id:13,title:'阿甘正传',poster_path:'media/sprite-p.jpg',backdrop_path:'media/sprite.jpg',release_date:'1994-06-23',vote_average:8.5},
  {id:122,title:'指环王3：王者无敌',poster_path:'media/coffee-p.jpg',backdrop_path:'media/coffee.jpg',release_date:'2003-12-01',vote_average:8.4}
 ]},
 'tv/popular':{results:[
  {id:1399,name:'权力的游戏',poster_path:'media/hero-p.jpg',backdrop_path:'media/hero.jpg',first_air_date:'2011-04-17',vote_average:8.4},
  {id:1396,name:'绝命毒师',poster_path:'media/cosmos-p.jpg',backdrop_path:'media/cosmos.jpg',first_air_date:'2008-01-20',vote_average:8.9}
 ]},
 'movie/603':{id:603,title:'黑客帝国',release_date:'1999-03-30',runtime:136,vote_average:8.2,
  poster_path:'media/spring-p.jpg',backdrop_path:'media/spring.jpg',
  overview:'一名程序员发现现实世界只是机器制造的虚拟幻境，并加入反抗军对抗系统。这是网页预览用的示例数据，真机上会显示 TMDB 的真实条目。',
  genres:[{id:28,name:'动作'},{id:878,name:'科幻'}],
  credits:{cast:[{id:1,name:'演员甲',character:'Neo'},{id:2,name:'演员乙',character:'Morpheus'},{id:3,name:'演员丙',character:'Trinity'}]}},
 'tv/1399':{id:1399,name:'权力的游戏',first_air_date:'2011-04-17',vote_average:8.4,
  poster_path:'media/hero-p.jpg',backdrop_path:'media/hero.jpg',
  overview:'七个王国争夺铁王座，而真正的威胁来自长城之外。这是网页预览用的示例数据。',
  genres:[{id:18,name:'剧情'},{id:10765,name:'科幻奇幻'}],
  credits:{cast:[{id:1,name:'演员甲',character:'Daenerys Targaryen'},{id:2,name:'演员乙',character:'Tyrion Lannister'}]},
  seasons:[{season_number:1,name:'第 1 季',episode_count:10},{season_number:2,name:'第 2 季',episode_count:10}]},
 'tv/1399/season/1':{episodes:[
  {episode_number:1,name:'凛冬将至',air_date:'2011-04-17'},
  {episode_number:2,name:'国王大道',air_date:'2011-04-24'},
  {episode_number:3,name:'雪诺大人',air_date:'2011-05-01'}
 ]}
};
function tmdbDemoReply(path){
 if(tmdbDemo[path])return {ok:true,body:tmdbDemo[path],demo:true};
 return {ok:false,error:'网页预览只有示例数据',demo:true};
}
// 预览里可以用真实抓取的响应（real/tmdb.json）检查排版，不联网、不带密钥。
let tmdbReal=null,tmdbRealFlight=null;
function tmdbRealLoad(){
 if(tmdbReal)return Promise.resolve(tmdbReal);
 if(tmdbRealFlight)return tmdbRealFlight;
 if(typeof fetch!=='function')return Promise.resolve({});
 tmdbRealFlight=fetch('real/tmdb.json').then(r=>r.ok?r.json():{}).then(data=>{
  tmdbReal=data||{};
  return tmdbReal;
 }).catch(()=>({})).finally(()=>{tmdbRealFlight=null});
 return tmdbRealFlight;
}
function tmdbGet(path,params){
 const token=++moduleSerial;
 return new Promise(resolve=>{
  if(!native){
   // 预览优先用真实抓取的响应，没有就退回内置示例。
   tmdbRealLoad().then(real=>{
    const key=String(path||'');
    if(real&&real[key]){resolve({ok:true,body:real[key],demo:false,real:true});return}
    resolve(tmdbDemoReply(key));
   });
   return;
  }
  modulePending.set(token,resolve);
  try{native.postMessage({kind:'tmdbGet',path:String(path||''),params:params||{},token})}
  catch(_){modulePending.delete(token);resolve({ok:false,error:'execution'})}
 });
}
function tmdbText(code){
 const map={argument:'TMDB 路径无效',execution:'TMDB 请求失败',native:'网页预览不能读取 TMDB',
  timeout:'TMDB 请求超时'};
 if(!code)return 'TMDB 请求失败';
 // 原生已经给了中文说明（如密钥无效、条目不存在）时原样显示。
 if(/[^\x00-\x7f]/.test(code))return code;
 return map[code]||'TMDB 请求失败';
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
// TMDB 图片路径补全。模块给的相对路径一律按 TMDB 处理，绝对地址原样保留。
function tmdbImage(path,size='w342'){
 if(typeof path!=='string'||!path)return '';
 if(/^https?:\/\//i.test(path))return path;
 if(path.startsWith('//'))return 'https:'+path;
 // 预览示例数据用包内海报，正式数据只会是 TMDB 的相对路径。
 if(path.startsWith('media/'))return path;
 if(path.startsWith('/'))return `https://image.tmdb.org/t/p/${size}${path}`;
 return '';
}
const externalBase=path=>{
 if(typeof path!=='string'||!path)return '';
 if(/^https?:\/\//i.test(path))return path;
 if(path.startsWith('/'))return tmdbImage(path,'w342');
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
 // TMDB 条目走内置详情页：海报、简介、演职员、分季分集，再按模块聚合线路。
 if(item.type==='tmdb'&&Number.isSafeInteger(Number(item.id))&&Number(item.id)>0&&
  (item.mediaType==='movie'||item.mediaType==='tv')){
  openTmdb(layer,item);return;
 }
 const target={kind:'externalDetail',moduleId:layer.moduleId,title:layer.title||'模块',
  hasResource:layer.hasResource,hasSubtitle:layer.hasSubtitle,hasDanmu:layer.hasDanmu,inspect:layer.inspect,
  local:layer.local,shared:layer.shared,original:item,item,selected:-1,error:'',loading:false,scroll:0};
 layer.scroll=popup.scrollTop;layers.push(target);showLayer();
 if(item.link&&layer.inspect?.hasDetail!==false)loadExternalDetail(target);
}

/* ---------- TMDB 内置浏览与详情 ---------- */
// 模块能力只探测一次：inspect 会执行模块顶层代码，频繁调用没有意义。
const moduleCaps=new Map();
async function ensureModuleCaps(moduleId){
 if(moduleCaps.has(moduleId))return moduleCaps.get(moduleId);
 const reply=await runExternal(moduleId,{op:'inspect'},20000);
 if(!reply.ok||!reply.view){moduleCaps.set(moduleId,{});return {}}
 const caps={hasResource:!!reply.view.hasResource,hasSubtitle:!!reply.view.hasSubtitle,
  hasDanmu:!!reply.view.hasDanmu,entries:reply.view.entries||[]};
 moduleCaps.set(moduleId,caps);
 return caps;
}
function tmdbYear(item){return String(item.release_date||item.first_air_date||'').slice(0,4)}
function tmdbTitleOf(item){return item.title||item.name||'未命名'}
function tmdbSubOf(item){
 const bits=[tmdbYear(item),item.vote_average?('★ '+Number(item.vote_average).toFixed(1)):'',
  item.media_type==='tv'||item.first_air_date?'剧集':''].filter(Boolean);
 return escapeText(bits.join(' · '));
}
function tmdbCard(item,index){
 const poster=tmdbImage(item.poster_path,'w342');
 return act('tmdbItem:'+index,
  (poster?`<div class="poster"><img src="${escapeText(poster)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>`:
   `<div class="poster noArt">${icon('player',22)}</div>`)+
  `<strong class="clip">${escapeText(tmdbTitleOf(item))}</strong><small>${tmdbSubOf(item)}</small>`,'tile extItem');
}
function tmdbHomeLayer(layer){
 const list=layer.items||[];
 const cards=list.map(tmdbCard).join('');
 popup.innerHTML=`<div class="page extLibrary">${header('TMDB 发现')}
  <div class="journeyTabs tmdbTabs">${[['movie','电影'],['tv','剧集']].map(([k,t])=>
   act('tmdbType:'+k,t,layer.type===k?'active':'')).join('')}</div>
  <form id="tmdbSearch" class="search-line"><label class="bar">${icon('search',18)}
   <input id="tmdbInput" type="search" enterkeyhint="search" autocomplete="off" maxlength="80"
    placeholder="搜索 TMDB 电影或剧集" aria-label="搜索 TMDB"></label><button class="btn" type="submit">搜索</button></form>
  <div id="tmdbBody">${layer.loading?'<div class="empty" role="status">正在读取 TMDB…</div>':
   layer.error?`<div class="empty">${icon('info',30)}${escapeText(layer.error)}${act('tmdbRetry','重试','pill')}</div>`:
   (cards?`<div class="grid">${cards}</div>`:'<div class="empty">没有找到内容</div>')}</div>
  <div class="journeyPages">${!layer.keyword&&layer.page>1?act('tmdbPrev',icon('back',16)+'上一页','pill'):''}
   ${!layer.keyword&&list.length&&!layer.error&&!layer.demo&&!layer.real?act('tmdbNext','下一页'+icon('next',16),'pill on'):''}</div>
  <div class="foot">${layer.demo?'网页预览示例数据 · ':layer.real?'网页预览 · 真实 TMDB 响应快照 · ':''}海报与简介由 TMDB 提供，密钥仅保存在本机。</div></div>`;
 const input=$('#tmdbInput');
 if(input){
  input.value=layer.keyword||'';
  $('#tmdbSearch').onsubmit=e=>{
   e.preventDefault();input.blur();
   const keyword=input.value.trim();
   layer.keyword=keyword;layer.page=1;layer.items=[];loadTmdbHome(layer);
  };
 }
}
function openTmdbHome(){
 if(layers.length)layers.at(-1).scroll=popup.scrollTop;
 const layer={kind:'tmdbHome',type:'movie',page:1,keyword:'',items:[],loading:false,error:'',scroll:0};
 layers.push(layer);showLayer();loadTmdbHome(layer);
}
async function loadTmdbHome(layer){
 if(layer?.kind!=='tmdbHome')return;
 layer.loading=true;layer.error='';
 tmdbHomeLayer(layer);
 const params={page:String(layer.page),language:'zh-CN'};
 let path;
 if(layer.keyword){path=`search/${layer.type}`;params.query=layer.keyword;params.include_adult='false'}
 else path=`${layer.type}/popular`;
 const reply=await tmdbGet(path,params);
 if(layers.at(-1)!==layer)return;
 layer.loading=false;
 if(!reply.ok||!reply.body){layer.error=tmdbText(reply.error);layer.items=[];tmdbHomeLayer(layer);return}
 const rows=Array.isArray(reply.body.results)?reply.body.results:[];
 layer.items=rows.filter(row=>row&&Number.isSafeInteger(row.id)).map(row=>({...row,media_type:layer.type}));
 layer.hasNext=rows.length>=20;
 // 网页预览只有一页数据，明确标出来，避免误以为 TMDB 只有这几条。
 layer.demo=!!reply.demo;layer.real=!!reply.real;
 tmdbHomeLayer(layer);
 popup.scrollTop=layer.scroll||0;
}
function tmdbHomeItem(index){
 const layer=layers.at(-1);
 const item=layer?.items?.[Number(index)];
 if(!item)return;
 openTmdb(layer,{...item,type:'tmdb',mediaType:item.media_type||layer.type,title:tmdbTitleOf(item)});
}
function openTmdb(fromLayer,item){
 const mediaType=item.mediaType==='tv'?'tv':'movie';
 const id=Number(item.id);
 if(!Number.isSafeInteger(id)||id<=0){toast('TMDB 条目无效');return}
 if(layers.length&&layers.at(-1)===fromLayer)fromLayer.scroll=popup.scrollTop;
 const layer={kind:'tmdbDetail',moduleId:fromLayer?.moduleId||null,mediaType,id,
  title:item.title||item.name||'TMDB',base:item,data:null,error:'',loading:false,
  seasons:null,season:null,episodes:null,seasonError:'',seasonLoading:false,
  sources:null,scroll:0,streams:null,streamError:'',streamsLoading:false,streamSeq:0,
  pendingEpisode:null,epGroup:0,hasSubtitle:false,hasDanmu:false};
 layers.push(layer);showLayer();
 loadTmdb(layer);
}
async function loadTmdb(layer){
 if(layer?.kind!=='tmdbDetail')return;
 layer.loading=true;layer.error='';renderTmdb(layer);
 const reply=await tmdbGet(`${layer.mediaType}/${layer.id}`,
  {append_to_response:'credits,images',language:'zh-CN'});
 if(layers.at(-1)!==layer)return;
 layer.loading=false;
 if(!reply.ok||!reply.body){layer.error=tmdbText(reply.error);renderTmdb(layer);return}
 layer.data=reply.body;
 layer.demo=!!reply.demo;
 layer.real=!!reply.real;
 if(layer.mediaType==='tv'&&Array.isArray(reply.body.seasons)){
  // TMDB 会把「特别篇」放在第 0 季，排在最后更符合阅读顺序。
  layer.seasons=reply.body.seasons.filter(s=>s&&Number.isSafeInteger(s.season_number))
   .sort((a,b)=>(a.season_number===0?1:0)-(b.season_number===0?1:0)||a.season_number-b.season_number);
  // 默认选中第一个正片季并直接拉分集，省掉一次多余点击。
  if(layer.season==null&&layer.seasons.length){
   const first=layer.seasons.find(s=>s.season_number>0)||layer.seasons[0];
   if(first){renderTmdb(layer);tmdbSeason(first.season_number);return}
  }
 }
 renderTmdb(layer);
}
function renderTmdb(layer){
 const data=layer.data||{};
 const title=data.title||data.name||layer.title;
 const year=tmdbYear(data)||tmdbYear(layer.base||{});
 const genres=(data.genres||[]).map(g=>g.name).filter(Boolean).join(' · ');
 const runtime=data.runtime||(Array.isArray(data.episode_run_time)?data.episode_run_time[0]:0)||
  layer.pendingEpisode?.runtime||data.last_episode_to_air?.runtime||0;
 const rating=data.vote_average?Number(data.vote_average).toFixed(1):'';
 const backdrop=tmdbImage((data.backdrop_path)||layer.base?.backdropPath,'w780');
 const poster=tmdbImage(data.poster_path||layer.base?.posterPath,'w342');
 const seasons=layer.seasons||[];
 const season=layer.season;
 const seasonInfo=season!=null?seasons.find(s=>s.season_number===season):null;
 const episodes=layer.episodes||[];
 const pending=layer.pendingEpisode;
 // 分集超过 60 集就分页，避免一长条难以定位。
 const TMDB_PER_PAGE=60;
 const total=episodes.length;
 const pageCount=Math.max(1,Math.ceil(total/TMDB_PER_PAGE));
 const page=Math.min(Math.max(0,Math.floor(layer.epGroup||0)),pageCount-1);
 const start=page*TMDB_PER_PAGE;
 const shown=episodes.slice(start,start+TMDB_PER_PAGE);
 const pager=total>TMDB_PER_PAGE?`<div class="extRanges"><span>分集范围</span>
   <select id="tmdbRange" aria-label="选择分集范围">${Array.from({length:pageCount},(_,g)=>
    `<option value="${g}"${page===g?' selected':''}>${g*TMDB_PER_PAGE+1} – ${Math.min((g+1)*TMDB_PER_PAGE,total)}</option>`).join('')}</select></div>`:'';
 const status=layer.loading?'<p class="hint" role="status">正在读取 TMDB…</p>':
  layer.error?`<div class="moduleError">${escapeText(layer.error)} ${act('tmdbRetry','重新读取','pill')}</div>`:'';
 // 季数太多（如 39 季）时同样分页，避免一大片方格。
 const SEASON_PER_PAGE=TMDB_SEASON_PAGE;
 const seasonPages=Math.max(1,Math.ceil(seasons.length/SEASON_PER_PAGE));
 const seasonPage=Math.min(Math.max(0,Math.floor(layer.seasonGroup||0)),seasonPages-1);
 const shownSeasons=seasons.slice(seasonPage*SEASON_PER_PAGE,(seasonPage+1)*SEASON_PER_PAGE);
 const seasonPager=seasons.length>SEASON_PER_PAGE?`<div class="extRanges"><span>季范围</span>
   <select id="tmdbSeasonRange" aria-label="选择季范围">${Array.from({length:seasonPages},(_,g)=>
    `<option value="${g}"${seasonPage===g?' selected':''}>第 ${g*SEASON_PER_PAGE+1} – ${Math.min((g+1)*SEASON_PER_PAGE,seasons.length)} 项</option>`).join('')}</select></div>`:'';
 const seasonRows=seasons.length?`<div class="section-title"><h2>季</h2><small>共 ${seasons.length} 季</small></div>
  ${seasonPager}
  <div class="extEpisodes tmdbSeasons">${shownSeasons.map(s=>act('tmdbSeason:'+s.season_number,
   `<span>${escapeText(s.name||('第 '+s.season_number+' 季'))}</span>`+(s.episode_count?`<small>${s.episode_count} 集</small>`:''),
   'extEpisode'+(season===s.season_number?' current':''),'',`aria-pressed="${season===s.season_number}"`)).join('')}</div>`:'';
 const selectedIndex=pending?episodes.findIndex(e=>e.episode_number===pending.episode_number):-1;
 const picked=pending?`<div class="tmdbPicked"><span class="epTag">已选</span>
   <strong>第 ${escapeText(String(pending.episode_number??''))} 集</strong>
   <span class="fill clip">${escapeText(pending.name||'')}</span>
   ${pending.runtime?`<small>${pending.runtime} 分钟</small>`:''}
   ${pending.air_date?`<small>${escapeText(String(pending.air_date))}</small>`:''}</div>`:'';
 const episodeRows=season!=null?`<div class="section-title"><h2>${escapeText(seasonInfo?.name||('第 '+season+' 季'))}</h2>
   ${!layer.seasonLoading&&!layer.seasonError?`<small>${total} 集</small>`:''}</div>
  ${layer.seasonLoading?'<p class="hint" role="status">正在读取分集…</p>':''}
  ${layer.seasonError?`<div class="moduleError">${escapeText(layer.seasonError)} ${act('tmdbSeason:'+season,'重试','pill')}</div>`:''}
  ${!layer.seasonLoading&&!layer.seasonError&&!total?'<p class="detailEmpty">暂无可显示的单集</p>':''}${picked}${pager}
  <div class="tmdbEpGrid">${shown.map((e,j)=>{
   const i=j+start;
   const number=e.episode_number??(i+1);
   const on=selectedIndex===i;
   const title=e.name||('第 '+number+' 集');
   const runtime=e.runtime?` · ${e.runtime} 分钟`:'';
   return act('tmdbEp:'+i,escapeText(String(number)),
    'tmdbEp'+(on?' current':''),`第 ${number} 集 ${title}${runtime}`,`aria-pressed="${on}" title="${escapeText(title)}"`);
  }).join('')}</div>`:'';
 const cast=Array.isArray(data.credits?.cast)?data.credits.cast.slice(0,12):[];
 const castRows=cast.length?`<div class="section-title"><h2>演职员</h2><small>主要演员</small></div>
  <div class="tmdbCast">${cast.map(person=>`<div class="tmdbPerson">
   ${person.profile_path?`<img src="${escapeText(tmdbImage(person.profile_path,'w185'))}" alt="" loading="lazy" referrerpolicy="no-referrer">`:'<span class="tmdbFace"></span>'}
   <strong>${escapeText(person.name||'')}</strong><small>${escapeText(person.character||'')}</small></div>`).join('')}</div>`:'';
 const playable=!layer.loading&&!layer.error&&(layer.mediaType==='movie'||episodes.length);
 const groups=layer.groups||[];
 const totalLines=groups.reduce((n,g)=>n+(g.streams?.length||0),0);
 // 选中集数后会自动匹配线路，按钮文案反映当前状态，而不是让用户自己再点一次。
 const playText=layer.mediaType==='movie'?(totalLines?'播放':(layer.streamsLoading?'正在匹配线路…':'按 TMDB 匹配线路')):
  pending?(totalLines?'播放 '+(pending.name||('第 '+(pending.episode_number??'')+' 集')):
   (layer.streamsLoading?'正在匹配线路…':'重新匹配线路')):'请先选择一集';
 const playHtml=playable?act('tmdbPlay',icon('play',16)+`<span>${escapeText(playText)}</span>`,(layer.streamsLoading?'btn gold busy':'btn gold'),'播放'):'';
 // 线路按模块分组列出（与 Rex 一致）：点任意一条就起播。
 // 线路先按清晰度归栏（1080P / 720P / 其它），栏内再按模块分组：
 // 一栏下面列出这个清晰度的所有播放源，和 Rex 的线路选择一致。
 const QUALITY_RANK={'4K':0,'2K':1,'1080P':2,'720P':3,'480P':4,'360P':5};
 const qualityOf=stream=>{
  const text=`${stream.name||''} ${stream.description||''}`;
  const hit=/(2160p|4k|uhd|1440p|2k|1080p|720p|576p|480p|360p)/i.exec(text);
  if(hit){
   const q=hit[1].toUpperCase();
   if(q==='4K'||q==='UHD'||q==='2160P')return '4K';
   if(q==='2K'||q==='1440P')return '2K';
   return q;
  }
  if(/蓝光|超清|高清/.test(text))return '1080P';
  return '其他';
 };
 // 把「模块 → 线路」拍平成「清晰度 → 模块 → 线路」，同时保留原始索引用于起播。
 const buckets=new Map();
 groups.forEach((group,gi)=>{
  (group.streams||[]).forEach((stream,li)=>{
   const q=qualityOf(stream);
   if(!buckets.has(q))buckets.set(q,[]);
   let entry=buckets.get(q).find(row=>row.id===group.id);
   if(!entry){entry={id:group.id,title:group.title,caps:group.caps,lines:[]};buckets.get(q).push(entry)}
   entry.lines.push({stream,gi,li});
  });
 });
 const qualityOrder=[...buckets.keys()].sort((a,b)=>
  (QUALITY_RANK[a]??9)-(QUALITY_RANK[b]??9)||a.localeCompare(b));
 const groupBlock=qualityOrder.map(quality=>{
  const modules=buckets.get(quality);
  const count=modules.reduce((n,m)=>n+m.lines.length,0);
  const moduleBlocks=modules.map(entry=>{
   const rows=entry.lines.map(({stream,gi,li})=>act(`tmdbLine:${gi}:${li}`,
    `<span class="extStreamIcon">${icon('play',15)}</span><span class="fill"><strong>${escapeText(stream.name||('线路 '+(li+1)))}</strong>`+
    `${stream.description?`<small>${escapeText(stream.description)}</small>`:''}</span>${icon('next',15)}`,'extStreamRow')).join('');
   const caps=[entry.caps?.hasSubtitle?'字幕':'',entry.caps?.hasDanmu?'弹幕':''].filter(Boolean).join(' · ');
   return `<div class="tmdbModule"><div class="tmdbModuleHead"><strong>${escapeText(entry.title)}</strong>
     <small>${entry.lines.length} 条${caps?' · '+caps:''}</small></div>
    <div class="extStreamList tmdbLines">${rows}</div></div>`;
  }).join('');
  return `<section class="tmdbQuality"><div class="tmdbQualityHead">
    <span class="qTag">${escapeText(quality)}</span><small>${count} 个播放源</small></div>
   ${moduleBlocks}</section>`;
 }).join('');
 const lineBlock=!layer.loading&&!layer.error&&(layer.mediaType==='movie'||pending)?`<div class="section-title"><h2>播放线路</h2>
   <small>${layer.streamsLoading?'匹配中':totalLines?totalLines+' 条 · '+groups.length+' 个模块':'暂无'}</small></div>
  ${groupBlock}
  ${layer.streamsLoading?`<div class="tmdbLines loading" role="status"><span class="spinner"></span>正在向 ${(layer.noResource||[]).length+groups.length+1} 个模块匹配线路…</div>`:''}
  ${!layer.streamsLoading&&!totalLines?`<div class="tmdbLines empty">${escapeText(layer.streamError||'还没有匹配到线路')}
     ${act('tmdbRetry','重新匹配','pill')}</div>`:''}
  ${!layer.streamsLoading&&totalLines&&layer.noResource?.length?`<p class="hint">${escapeText(layer.noResource.join('、'))} 没有匹配到线路</p>`:''}
  ${totalLines?`<div class="tmdbLines foot-actions">${act('tmdbRetry','重新匹配','pill')}</div>`:''}`:'';
 const backdropHtml=backdrop?`<div class="tmdbBackdrop"><img src="${escapeText(backdrop)}" alt="" referrerpolicy="no-referrer"></div>`:'';
 popup.innerHTML=`<article class="page externalPage tmdbPage">${header('TMDB')}
  ${backdropHtml}
  <div class="extSummary">${poster?`<div class="poster"><img src="${escapeText(poster)}" alt="" referrerpolicy="no-referrer"></div>`:`<div class="poster noArt">${icon('player',22)}</div>`}
   <div class="fill"><h1>${escapeText(title)}</h1>
   <div class="meta">${[year,rating?'★ '+rating:'',runtime?runtime+' 分钟':'',layer.mediaType==='tv'?'剧集':'电影']
    .filter(Boolean).map(v=>`<span>${escapeText(v)}</span>`).join('')}</div>
   ${genres?`<div class="extCaps"><span class="extCap">${escapeText(genres)}</span></div>`:''}</div></div>
  ${status}
  ${playHtml?`<div class="actions">${playHtml}</div>`:''}
  ${data.tagline?`<p class="hint">${escapeText(data.tagline)}</p>`:''}
  ${data.overview?`<h2>简介</h2><p class="copy">${escapeText(data.overview)}</p>`:''}
  <div id="tmdbProgress" role="status"></div>
  ${seasonRows}${episodeRows}
  ${layer.mediaType==='tv'&&layer.data&&!layer.loading&&!layer.error&&!seasons.length&&season==null?'<p class="detailEmpty">暂无分季信息</p>':''}
  ${lineBlock}
  ${castRows}
  <div class="foot">${layer.demo?'网页预览示例数据 · ':layer.real?'网页预览 · 真实 TMDB 响应快照 · ':''}TMDB 数据由本机代请求 · 条目 ${layer.id}</div></article>`;
 layer.episodeData=episodes;
 const range=$('#tmdbRange');
 if(pager&&range)range.onchange=()=>{
  const index=Number(range.value);
  if(!Number.isSafeInteger(index)||index<0||index>=pageCount)return;
  // 只切换分组，保留已选中的集，不重新请求数据。
  const y=popup.scrollTop;
  layer.epGroup=index;
  renderTmdb(layer);
  popup.scrollTop=y;
 };
 const seasonRange=$('#tmdbSeasonRange');
 if(seasonRange)seasonRange.onchange=()=>{
  const index=Number(seasonRange.value);
  if(!Number.isSafeInteger(index)||index<0||index>=seasonPages)return;
  const y=popup.scrollTop;
  layer.seasonGroup=index;
  renderTmdb(layer);
  popup.scrollTop=y;
 };
}
// 片源模块候选：当前模块优先，其次上次用过的，其余按列表顺序。
// 片源模块候选：上次用过的排最前，其余按模块列表顺序。
async function tmdbPool(){
 const list=await loadModules(true).catch(()=>[]);
 const enabled=(list||[]).filter(m=>m&&m.enabled!==false);
 const remembered=localStorage.getItem('luma.tmdb.source');
 return enabled.slice().sort((a,b)=>(b.id===remembered?1:0)-(a.id===remembered?1:0));
}
function tmdbModuleTitle(id){
 const list=moduleCache||[];
 const row=list.find(m=>m&&m.id===id);
 return (row&&row.title)||id;
}
// 选中集数后自动匹配线路：像 Rex 一样把所有已启用模块都问一遍，
// 按模块分组列在剧集下方，点任意一条就起播。
// 原生沙箱同一时刻只跑一个模块（新请求会取消旧的），所以这里是顺序执行，
// 每拿到一个模块的结果就刷新一次，线路会陆续出现。
async function tmdbResolve(layer){
 if(layer?.kind!=='tmdbDetail')return;
 if(layer.mediaType==='tv'&&(layer.season==null||!layer.pendingEpisode))return;
 const seq=(layer.streamSeq||0)+1;
 layer.streamSeq=seq;
 layer.groups=[];layer.streamError='';layer.streamsLoading=true;
 layer.noResource=[];
 renderTmdb(layer);
 const pending=layer.pendingEpisode;
 const pool=await tmdbPool();
 if(layer.streamSeq!==seq||layers.at(-1)!==layer)return;
 if(!pool.length){
  layer.streamsLoading=false;
  layer.streamError='还没有可用的片源模块，先去模块中心导入并启用';
  renderTmdb(layer);return;
 }
 const title=layer.data?.title||layer.data?.name||layer.title;
 const episodeNumber=pending?.episode_number;
 // 与 Rex 一致：TMDB 条目的 id 就是 TMDB 编号，season/episode 单独传。
 const context={id:String(layer.id),type:layer.mediaType,tmdbId:String(layer.id),seriesName:title};
 if(layer.mediaType==='tv'){
  context.season=String(layer.season??1);
  if(episodeNumber!=null)context.episode=String(episodeNumber);
 }
 if(pending?.name)context.episodeName=String(pending.name).slice(0,1024);
 if(pending?.air_date)context.airDate=String(pending.air_date);
 const errors=[];
 for(const module of pool){
  if(layer.streamSeq!==seq||layers.at(-1)!==layer)return;
  const caps=await ensureModuleCaps(module.id);
  if(layer.streamSeq!==seq||layers.at(-1)!==layer)return;
  if(!caps.hasResource){layer.noResource.push(module.title||module.id);continue}
  const reply=await runExternal(module.id,{op:'resource',page:1,context,params:{}},60000);
  if(layer.streamSeq!==seq||layers.at(-1)!==layer||reply.error==='cancelled')return;
  if(reply.ok&&reply.items?.length){
   layer.groups.push({id:module.id,title:module.title||module.id,caps,
    streams:reply.items,at:layer.groups.length});
   const y=popup.scrollTop;
   renderTmdb(layer);
   // 保持阅读位置：线路是从上往下追加的，别让页面乱跳。
   popup.scrollTop=Math.max(0,y);
  }else if(reply.ok){
   layer.noResource.push(module.title||module.id);
  }else{
   errors.push(`${module.title||module.id}：${moduleErrors[reply.error]||'匹配失败'}`);
  }
 }
 if(layer.streamSeq!==seq||layers.at(-1)!==layer)return;
 layer.streamsLoading=false;
 // 记住最后一个给出线路的模块，下次优先问它。
 const first=layer.groups[0];
 if(first){try{localStorage.setItem('luma.tmdb.source',first.id)}catch(_){}}
 if(!layer.groups.length){
  layer.streamError=errors.length?errors.join('；'):'所有模块都没有匹配到线路';
 }
 const y=popup.scrollTop;
 renderTmdb(layer);
 popup.scrollTop=Math.max(0,y);
}
// 顶部按钮：线路已列出就直接播第一条，否则先匹配再播。
async function playTmdb(layer){
 if(layer?.kind!=='tmdbDetail')return;
 if(layer.mediaType==='tv'&&!layer.pendingEpisode){toast('请先选择一集');return}
 if(layer.groups?.length&&layer.groups[0].streams.length){tmdbPlayLine(0,0);return}
 await tmdbResolve(layer);
 if(layer.groups?.length&&layers.at(-1)===layer)tmdbPlayLine(0,0);
}
// 线路按「分组索引:线路索引」定位，便于多模块分组展示。
function tmdbPlayLine(groupIndex,lineIndex){
 const layer=layers.at(-1);
 if(layer?.kind!=='tmdbDetail')return;
 const group=layer.groups?.[Number(groupIndex)];
 const stream=group?.streams?.[Number(lineIndex)];
 if(!stream)return;
 const title=layer.data?.title||layer.data?.name||layer.title;
 const pending=layer.mediaType==='tv'?layer.pendingEpisode:null;
 const episodeNumber=pending?.episode_number;
 const item={id:layer.id,type:'tmdb',mediaType:layer.mediaType,title,tmdbId:String(layer.id),
  season:layer.mediaType==='tv'?String(layer.season??1):undefined,
  episode:episodeNumber!=null?String(episodeNumber):undefined};
 const episode=pending?{id:String(episodeNumber),title:pending.name,episode:episodeNumber,
  season:layer.season??1,externalSubtitles:[]}:null;
 const fake={moduleId:group.id,hasSubtitle:!!group.caps?.hasSubtitle,hasDanmu:!!group.caps?.hasDanmu};
 startExternalStream(stream,fake,item,episode);
}
async function tmdbSeason(index){
 const layer=layers.at(-1);
 if(layer?.kind!=='tmdbDetail')return;
 const number=Number(index);
 if(!Number.isSafeInteger(number)||number<0)return;
 layer.season=number;layer.episodes=[];layer.pendingEpisode=null;layer.seasonError='';layer.epGroup=0;
 // 选中季若不在当前页，自动翻到它所在的页，避免看不到高亮。
 const idx=(layer.seasons||[]).findIndex(s=>s.season_number===number);
 if(idx>=0)layer.seasonGroup=Math.floor(idx/TMDB_SEASON_PAGE);
 // 换季时作废上一次的线路请求与结果。
 layer.streamSeq=(layer.streamSeq||0)+1;
 layer.groups=[];layer.streamError='';layer.streamsLoading=false;
 layer.seasonLoading=true;renderTmdb(layer);
 const reply=await tmdbGet(`tv/${layer.id}/season/${number}`,{language:'zh-CN'});
 if(layers.at(-1)!==layer||layer.season!==number)return;
 layer.seasonLoading=false;
 if(!reply.ok||!reply.body){layer.seasonError=tmdbText(reply.error);renderTmdb(layer);return}
 layer.episodes=Array.isArray(reply.body.episodes)?reply.body.episodes.filter(e=>e&&Number.isSafeInteger(e.episode_number)):[];
 renderTmdb(layer);
 popup.scrollTop=layer.scroll||0;
}
function tmdbEpisode(index){
 const layer=layers.at(-1);
 if(layer?.kind!=='tmdbDetail')return;
 const row=layer.episodes?.[Number(index)];
 if(!row)return;
 const same=layer.pendingEpisode?.episode_number===row.episode_number;
 // 同一集再点一次：线路已经列好就不重复请求。
 if(same&&(layer.groups?.length||layer.streamsLoading))return;
 layer.pendingEpisode=row;
 layer.groups=[];layer.streamError='';
 const y=popup.scrollTop;
 renderTmdb(layer);
 popup.scrollTop=y;
 // 选中集数即自动匹配线路，不必再点顶部的播放按钮。
 tmdbResolve(layer).catch(()=>{});
}
function tmdbRetry(){
 const layer=layers.at(-1);
 if(layer?.kind==='tmdbHome'){loadTmdbHome(layer);return}
 if(layer?.kind!=='tmdbDetail')return;
 if(!layer.data){loadTmdb(layer);return}
 if(layer.season!=null&&!layer.episodes?.length){tmdbSeason(layer.season);return}
 if(layer.pendingEpisode)tmdbResolve(layer).catch(()=>{});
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
  ${status}${!layer.loading&&!layer.error&&!playable?'<p class="detailEmpty">此条目未提供播放资源</p>':''}<div class="actions">${!layer.loading&&playable?act('extPlay',icon('play',16)+`<span>${escapeText(playText)}</span>`,'btn gold'):''}${act('extBack','返回列表','btn')}</div>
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
 popup.innerHTML=`<div class="page">${header(escapeText(layer.title))}<div id="extBody"><div class="empty loading" role="status">正在读取模块…</div></div></div>`;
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
 if(!keyword&&!layer.entryId){body.innerHTML=`<div class="empty">${icon('search',24)}<b>搜索内容</b><small>输入关键词后在模块中查找。</small></div>`;return}
 const request={op:keyword?'search':'list',page,offset:layer.offsets[page]||0,view:1,
  params:{...layer.shared,...(keyword?layer.searchParams:layer.local)}};
 if(keyword)request.keyword=keyword;else request.entryId=layer.entryId;
 let reply=pages.get(page);
 if(!reply){
  layer.reply=null;
  body.innerHTML='<div class="empty loading" role="status">正在加载…</div>';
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
 box.innerHTML=`<div class="empty">${icon('info',32)}<b>${escapeText(moduleErrors[code]||'模块没有返回可用数据')}</b>${act('extRetry','重试','btn')}${layer.page>1?act('extPrev','返回上一页','pill'):''}</div>`;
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
  (cards?`<div class="grid">${cards}</div>`:`<div class="empty">${icon('search',24)}<b>${layer.page>1?'已经浏览完全部结果':'没有找到内容'}</b><small>${layer.page>1?'可以返回上一页或换个入口。':'换个关键词或入口试试。'}</small></div>`)+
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
 const reply=await runExternal(layer.moduleId,{op:'resource',page:1,context,params:{...layer.shared}},45000);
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
  'extStreamRow'+(layer.selected===i?' current':''),'',`aria-pressed="${layer.selected===i}"`)).join('');
 popup.innerHTML=`<div class="page extStreamsPage">${header('选择线路')}
  <h1>${externalTitle(layer.item)}</h1>${rows?`<p class="hint">${layer.episode?externalTitle(layer.episode)+' · ':''}${layer.streams.length} 条线路可选</p>`:`<div class="empty">${icon('info',24)}<b>暂无可用线路</b></div>`}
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
 $('#extBody').innerHTML='<div class="empty loading" role="status">正在读取…</div>';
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
