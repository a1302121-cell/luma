'use strict';
// Emby 接入：登录、媒体库浏览、按集播放、进度回写。
// 令牌只存在原生侧，网页只拿数据；网页预览没有原生代理时给出明确提示。

let embyProfile=null;          // 白名单展示资料；凭据与播放地址仅由原生保管。
let embyProfileLoaded=false,embyAuthSeq=0,embyStatusSeq=0,embyStatusFlight=null;
const EMBY_PAGE_SIZE=60,EMBY_SEASON_SIZE=24,EMBY_EPISODE_SIZE=30;
const EMBY_FIELDS='Overview,Genres,People,Studios,Taglines,ParentId';
const EMBY_MEDIA_FIELDS='MediaSources,MediaStreams';

const embyErrors={
 timeout:'Emby 请求超时，服务器暂时没有回应',
 native:'网页预览不能连接 Emby',
 '尚未登录 Emby':'请先在模块中心登录 Emby',
 'Emby 登录已失效，请重新登录':'Emby 登录已失效，请重新登录',
 storage:'无法保存 Emby 登录信息',
 argument:'参数不正确'
};
function embyText(code){
 if(!code)return 'Emby 请求失败';
 if(embyErrors[code])return embyErrors[code];
 // 不展示可能夹带私有地址或凭据的异常消息。
 if(typeof code==='string'&&/[^\x00-\x7f]/.test(code)&&!/(https?:|token|api_key|authorization)/i.test(code))return code;
 return 'Emby 请求失败，请稍后重试';
}

/* ---------- 通道 ---------- */
function embyBridge(kind,extra={}){
 if(!native)return Promise.resolve({ok:false,error:'native'});
 try{return Promise.resolve(moduleBridge(kind,extra,kind==='embyPlay'?105000:25000)).catch(()=>({ok:false,error:'execution'}))}
 catch(_){return Promise.resolve({ok:false,error:'execution'})}
}
function embyBase(value){
 try{const u=new URL(String(value||''));return ['http:','https:'].includes(u.protocol)&&u.hostname&&!u.username&&!u.password&&!u.search&&!u.hash?u.href.replace(/\/+$/,''):''}catch(_){return ''}
}
function embySetProfile(profile){
 embyProfile={configured:profile?.configured===true,base:embyBase(profile?.base),
  userId:String(profile?.userId||profile?.user?.id||profile?.id||''),
  userName:String(profile?.userName||''),serverName:String(profile?.serverName||'')};
 embyProfileLoaded=true;
 const entry=$('#embyEntry');if(entry)entry.outerHTML=embyEntryLink();
 return embyProfile;
}
async function embyStatus(force=false){
 if(!native){embySetProfile(null);embyProfile.web=true;return embyProfile}
 if(embyProfileLoaded&&!force)return embyProfile;
 if(embyStatusFlight&&!force)return embyStatusFlight;
 const auth=embyAuthSeq,seq=++embyStatusSeq;
 const flight=(async()=>{
  const reply=await embyBridge('embyStatus');
  if(auth===embyAuthSeq&&seq===embyStatusSeq)embySetProfile(reply?.ok?reply.profile:null);
  return embyProfile;
 })();
 embyStatusFlight=flight;
 try{return await flight}finally{if(embyStatusFlight===flight)embyStatusFlight=null}
}
function embyCurrent(layer){return !!layer&&layers.at(-1)===layer}
function embyValid(layer,seq,auth){return embyCurrent(layer)&&(layer.seq||0)===seq&&auth===embyAuthSeq}
function embyInvalidate(layer){
 if(!layer)return;
 layer.seq=(layer.seq||0)+1;layer.playSeq=(layer.playSeq||0)+1;layer.playingId='';
 layer.seasonSeq=(layer.seasonSeq||0)+1;layer.episodeSeq=(layer.episodeSeq||0)+1;layer.selectSeq=(layer.selectSeq||0)+1;
 layer.mediaInfoSeq=(layer.mediaInfoSeq||0)+1;
 layer.loading=false;layer.loadingMore=false;
 for(const state of [layer.seasons,layer.episodes])if(state){state.loading=false;state.loadingMore=false}
}
function embyRender(layer){if(embyCurrent(layer))showLayer()}
function embyActionValue(value){try{return decodeURIComponent(value||'')}catch(_){return ''}}
// 统一的 GET 封装：失败时把原生错误转成可读文案抛出去。
async function embyGet(path){
 const reply=await embyBridge('embyGet',{path});
 if(!reply||!reply.ok)throw new Error(embyText(reply?.error));
 return reply.body||{};
}
async function embyPost(kind,extra){
 const reply=await embyBridge(kind,extra);
 if(!reply||!reply.ok)throw new Error(embyText(reply?.error));
 return reply;
}

/* ---------- 图片与条目 ---------- */
// Emby 的图片要走 /Items/{id}/Images/{type}，带上 maxWidth 省流量。
function embyImage(item,kind='Primary',width=300){
 const base=embyBase(embyProfile?.base);
 if(!embyProfile?.configured||!base||!item?.Id||!['Primary','Backdrop'].includes(kind))return '';
 let id=item.Id,tag=kind==='Backdrop'?item.BackdropImageTags?.[0]:item.ImageTags?.Primary;
 if(!tag&&kind==='Primary'&&item.SeriesPrimaryImageTag){id=item.SeriesId;tag=item.SeriesPrimaryImageTag}
 if(!tag&&kind==='Backdrop'&&item.ParentBackdropImageTags?.[0]){id=item.ParentBackdropItemId;tag=item.ParentBackdropImageTags[0]}
 if(!id||typeof tag!=='string'||!tag)return '';
 const size=Number.isFinite(Number(width))?Math.max(1,Math.min(1280,Math.round(Number(width)))):300;
 const segment=kind==='Backdrop'?'Backdrop/0':kind;
 return `${base}/Items/${encodeURIComponent(id)}/Images/${segment}?maxWidth=${size}&tag=${encodeURIComponent(tag)}`;
}
function embyPoster(item){
 const primary=embyImage(item,'Primary',300);
 if(primary)return primary;
 if(item?.BackdropImageTags?.length)return embyImage(item,'Backdrop',400);
 return '';
}
function embyYear(item){
 const date=item?.ProductionYear;
 if(Number.isFinite(date)&&date>0)return String(date);
 const raw=item?.PremiereDate||item?.DateCreated||'';
 const match=/^(\d{4})/.exec(String(raw));
 return match?match[1]:'';
}
// Emby 的 RunTimeTicks 是 100 纳秒单位，除以 1e7 得到秒，再换成分钟。
function embyRuntime(item){
 const ticks=Number(item?.RunTimeTicks);
 if(!Number.isFinite(ticks)||ticks<=0)return 0;
 return Math.max(1,Math.round(ticks/10000000/60));
}
function embySummary(item,limit=120){
 const text=String(item?.Overview||'').replace(/\s+/g,' ').trim();
 if(!text)return '';
 return text.length>limit?text.slice(0,limit)+'…':text;
}
function embyIsPlayable(item){
 const type=String(item?.Type||'');
 return type==='Movie'||type==='Episode'||type==='Video'||type==='MusicVideo';
}
function embyIsFolder(item){
 const type=String(item?.Type||'');
 return type==='Series'||type==='Season'||type==='BoxSet'||type==='Folder'||
  type==='CollectionFolder'||type==='UserView'||type==='MusicAlbum'||type==='PhotoAlbum';
}
// 上次看到的位置，用于条目标注「继续观看」。
function embyResumeSeconds(item){
 const ticks=Number(item?.UserData?.PlaybackPositionTicks);
 if(!Number.isFinite(ticks)||ticks<=0)return 0;
 return ticks/10000000;
}

/* ---------- 登录与状态 ---------- */
function embyLoginForm(){
 const ready=embyProfile?.configured===true;
 const who=ready?(embyProfile.userName||'已登录'):'未登录';
 const where=ready?(embyProfile.serverName||embyProfile.base||''):'';
 return `<details class="extSettings embySettings"${ready?'':' open'}>
  <summary>Emby 媒体库 <small>${escapeText(who)}${where?' · '+escapeText(where):''}</small></summary>
  ${native?'':`<p class="hint">网页预览不能连接 Emby，请在 iPhone 应用里登录。</p>`}
  ${ready?`<p class="hint">已连接到 ${escapeText(embyProfile.base||'')}。令牌只保存在本机，不会交给模块。</p>
   <div class="inline"><button type="button" class="pill" id="embySignOut">退出登录</button></div>`:
  `<p class="hint">填写自己 Emby 服务器的地址与账号。地址示例 <code>http://192.168.1.10:8096</code>，局域网可直接用 http。</p>
   <form id="embyForm">
    <label>服务器地址<input id="embyServer" type="text" maxlength="300" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="http://192.168.1.10:8096" required></label>
    <label>用户名<input id="embyUser" type="text" maxlength="120" autocapitalize="none" autocomplete="username" spellcheck="false" required></label>
    <label>密码<input id="embyPass" type="password" maxlength="256" autocomplete="current-password" placeholder="没有密码可留空"></label>
    <div class="inline"><button type="submit" class="pill on"${native?'':' disabled'}>登录</button></div>
   </form>`}
 </details>`;
}
function embyRefreshSettings(box,layer){
 if(!embyCurrent(layer))return;
 if(layer.kind==='embyHome'){embyRender(layer);return}
 if(box){box.innerHTML=embyLoginForm();embyBindSettings(box,layer)}
}
function embyBindSettings(box,layer){
 if(!box)return;
 const form=box.querySelector('#embyForm');
 if(form)form.onsubmit=async e=>{
  e.preventDefault();
  const server=(box.querySelector('#embyServer')?.value||'').trim(),username=(box.querySelector('#embyUser')?.value||'').trim();
  const field=box.querySelector('#embyPass');let password=field?.value||'';if(field)field.value='';
  if(!native||!embyCurrent(layer)||form.embyBusy){password='';return}
  if(!embyBase(server)||!username){password='';toast('请填写有效的服务器地址和用户名');return}
  form.embyBusy=true;
  const submit=form.querySelector('button[type="submit"]');if(submit){submit.disabled=true;submit.textContent='正在登录…'}
  const auth=++embyAuthSeq;++embyStatusSeq;embyStatusFlight=null;
  const request=embyBridge('embyLogin',{server,username,password});password='';const reply=await request;
  if(auth!==embyAuthSeq)return;
  form.embyBusy=false;if(submit){submit.disabled=false;submit.textContent='登录'}
  if(!reply?.ok){if(embyCurrent(layer))toast(embyText(reply?.error));return}
  if(reply.profile)embySetProfile(reply.profile);else{embyProfileLoaded=false;await embyStatus(true)}
  if(auth!==embyAuthSeq||!embyCurrent(layer))return;
  if(!embyProfile?.configured){toast('登录状态不可用，请重试');embyRefreshSettings(box,layer);return}
  toast('已连接 Emby：'+(embyProfile.serverName||embyProfile.base||''));
  if(layer.kind==='embyHome'){
   embyInvalidate(layer);layer.stack=[];layer.libraryStates=new Map();layer.libraryId='';layer.parent='';
   layer.keyword='';layer.type='';layer.browseMode='catalog';layer.scroll=0;await embyLoadViews(layer);
  }else embyRefreshSettings(box,layer);
 };
 const out=box.querySelector('#embySignOut');if(out)out.onclick=()=>embySignOut(layer);
}
async function embySignOut(layer){
 if(!native||!embyCurrent(layer)||layer.signingOut)return;
 layer.signingOut=true;
 for(const row of layers)if(['embyHome','embyDetail'].includes(row.kind))embyInvalidate(row);
 const auth=++embyAuthSeq;++embyStatusSeq;embyStatusFlight=null;
 const reply=await embyBridge('embyLogout');if(auth!==embyAuthSeq)return;
 layer.signingOut=false;
 if(!reply?.ok){if(embyCurrent(layer))toast('退出 Emby 失败，请重试');return}
 embySetProfile(null);
 for(const row of layers)if(['embyHome','embyDetail'].includes(row.kind)){
  embyInvalidate(row);row.items=[];row.stack=[];row.libraryStates=new Map();row.libraries=[];
  row.item=null;row.base=null;row.seasons={items:[]};row.episodes={items:[]};row.selectedEpisode=null;
  row.loading=false;row.loadingMore=false;row.error='';row.moreError='';row.scroll=0;
 }
 if(!embyCurrent(layer))return;
 toast('已退出 Emby');embyRefreshSettings($('#embyBox'),layer);
}

/* ---------- 首页入口 ---------- */
function embyEntryLink(){
 const ready=embyProfile?.configured===true;
 const sub=ready?(embyProfile.serverName||embyProfile.userName||'已连接'):'连接自己的 Emby 服务器';
 return act('emby',`<span class="showImages">${['cosmos','charge','spring'].map(id=>`<img src="media/${id}-p.jpg" alt="">`).join('')}</span><span class="fill"><small>私人媒体库</small><strong>Emby</strong></span><span class="moreMix"><span class="clip">${escapeText(sub)}</span>${icon('next',15)}</span>`,'showLink','','id="embyEntry"');
}

/* ---------- 浏览页 ---------- */
async function openEmbyHome(){
 if(layers.length)layers.at(-1).scroll=popup.scrollTop;
 const layer={kind:'embyHome',view:{kind:'items'},parent:'',libraryId:'',libraries:[],libraryStates:new Map(),
  title:'Emby 媒体库',browseMode:'catalog',type:'',keyword:'',items:[],loading:true,loadingMore:false,
  error:'',moreError:'',scroll:0,stack:[],seq:0,nextStart:0,total:null,hasMore:false};
 layers.push(layer);embyRender(layer);
 const seq=layer.seq,auth=embyAuthSeq;
 await embyStatus();
 if(!embyValid(layer,seq,auth))return;
 layer.loading=false;
 if(!embyProfile?.configured){embyRender(layer);return}
 await embyLoadViews(layer);
}
async function embyLoadViews(layer){
 if(!embyCurrent(layer))return;
 embyInvalidate(layer);
 const seq=layer.seq,auth=embyAuthSeq;
 layer.loading=true;layer.error='';layer.loadingViews=true;embyRender(layer);
 try{
  const user=embyUserId();if(!user)throw new Error('尚未登录 Emby，请重新登录');
  const body=await embyGet(`Users/${encodeURIComponent(user)}/Views`);
  if(!embyValid(layer,seq,auth))return;
  layer.libraries=embyRows(body.Items);layer.loadingViews=false;layer.loading=false;
  layer.viewsLoaded=true;
  await embyLoadItems(layer);
 }catch(error){
  if(!embyValid(layer,seq,auth))return;
  layer.loading=false;layer.loadingViews=false;layer.error=error.message||'Emby 请求失败';embyRender(layer);
 }
}
function embyRows(rows){return Array.isArray(rows)?rows.filter(row=>row&&typeof row.Id==='string'&&row.Id):[]}
function embyQuery(values){return Object.entries(values).filter(([,v])=>v!==''&&v!=null).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(String(v))).join('&')}
function embySnapshot(layer){
 const saved={};
 for(const key of ['view','parent','title','items','browseMode','type','keyword','nextStart','total','hasMore','error','moreError'])saved[key]=layer[key];
 saved.scroll=popup.scrollTop;return saved;
}
async function embyChooseLibrary(layer,id){
 if(!embyCurrent(layer)||layer.kind!=='embyHome'||id&&!(layer.libraries||[]).some(row=>row.Id===id))return;
 if(id===(layer.libraryId||''))return;
 layer.libraryStates??=new Map();
 if(!layer.loading&&!layer.loadingMore)layer.libraryStates.set(layer.libraryId||'',{...embySnapshot(layer),stack:layer.stack});
 embyInvalidate(layer);layer.libraryId=id;
 const cached=layer.libraryStates.get(id);
 if(cached){Object.assign(layer,cached,{loading:false,loadingMore:false});embyRender(layer);return}
 layer.parent=id;layer.title=layer.libraries.find(row=>row.Id===id)?.Name||'Emby 媒体库';
 layer.view={kind:'items'};layer.browseMode='catalog';layer.type='';layer.keyword='';layer.stack=[];layer.scroll=0;
 return embyLoadItems(layer);
}
function embySetMode(layer,mode){
 if(!embyCurrent(layer)||!['catalog','folders'].includes(mode)||layer.browseMode===mode)return;
 layer.browseMode=mode;layer.parent=layer.libraryId||'';layer.stack=[];layer.scroll=0;
 layer.view={kind:mode==='folders'&&!layer.parent?'views':'items'};
 return embyLoadItems(layer);
}
function embySetType(layer,type){
 if(!embyCurrent(layer)||!['','Movie','Series','Episode','Video'].includes(type)||type===(layer.type||''))return;
 layer.type=type;layer.scroll=0;return embyLoadItems(layer);
}
function embySearch(layer,value){
 if(!embyCurrent(layer))return;
 const keyword=String(value||'').trim().slice(0,80);
 if(keyword===(layer.keyword||''))return;
 layer.keyword=keyword;layer.scroll=0;return embyLoadItems(layer);
}
function embyUserId(){
 // profile 里只放展示字段，用户标识单独从 status 通道拿不到，这里用 userId 字段兜底。
 return embyProfile?.userId||embyProfile?.user?.id||embyProfile?.id||'';
}
async function embyOpenFolder(layer,item){
 if(!embyCurrent(layer)||!item?.Id)return;
 const row=(layer.items||[]).find(row=>row.Id===item.Id);
 if(!row||!embyIsFolder(row))return;
 layer.stack??=[];layer.stack.push(embySnapshot(layer));
 layer.parent=row.Id;layer.title=row.Name||'Emby';layer.view={kind:'items',item:row};
 layer.browseMode='folders';layer.keyword='';layer.type='';layer.scroll=0;
 return embyLoadItems(layer);
}
async function embyBack(layer){
 if(!embyCurrent(layer))return;
 embyInvalidate(layer);
 const previous=layer.stack?.pop();
 if(!previous){popLayer();return}
 Object.assign(layer,previous,{loading:false,loadingMore:false});embyRender(layer);
}
function embyItemsPath(layer,start){
 const user=embyUserId();if(!user)throw new Error('尚未登录 Emby，请重新登录');
 return `Users/${encodeURIComponent(user)}/Items?`+embyQuery({
  ParentId:layer.parent||'',Recursive:layer.browseMode!=='folders'||!!layer.keyword||!!layer.type,
  IncludeItemTypes:layer.type||(layer.browseMode==='folders'&&!layer.keyword?'':'Movie,Series,Video,MusicVideo'),
  SearchTerm:layer.keyword||'',StartIndex:start,Limit:EMBY_PAGE_SIZE,EnableTotalRecordCount:true,
  Fields:EMBY_FIELDS,EnableUserData:true,ImageTypeLimit:1,EnableImageTypes:'Primary,Backdrop',
  SortBy:layer.type==='Episode'?'ParentIndexNumber,IndexNumber':'SortName',SortOrder:'Ascending'});
}
function embyApplyPage(target,body,start,more,size,key='items'){
 const raw=Array.isArray(body?.Items)?body.Items:[],rows=embyRows(raw);
 const before=more?(target[key]||[]):[],seen=new Set(before.map(row=>row.Id));
 const added=rows.filter(row=>{if(seen.has(row.Id))return false;seen.add(row.Id);return true});
 target[key]=before.concat(added);target.nextStart=start+raw.length;
 const count=Number(body?.TotalRecordCount);
 target.total=body?.TotalRecordCount!=null&&Number.isFinite(count)&&count>=0?Math.floor(count):null;
 target.hasMore=raw.length>0&&(target.total!==null?target.nextStart<target.total:raw.length>=size);
 if(more&&!added.length&&rows.length)target.hasMore=false;
 target.loading=false;target.loadingMore=false;target.error='';target.moreError='';
}
function embyLoadItems(layer){return embyLoadPage(layer,false)}
async function embyLoadPage(layer,more=false){
 if(!embyCurrent(layer)||!native||!embyProfile?.configured)return;
 if(more&&(layer.loading||layer.loadingMore||!layer.hasMore))return;
 embyInvalidate(layer);
 const seq=layer.seq,auth=embyAuthSeq,start=more?(layer.nextStart||0):0;
 layer.scroll=more?popup.scrollTop:layer.scroll||0;
 layer.loading=!more;layer.loadingMore=more;layer.error='';layer.moreError='';
 if(!more){layer.items=[];layer.nextStart=0;layer.total=null;layer.hasMore=false}
 embyRender(layer);
 try{
  const rootFolders=layer.browseMode==='folders'&&!layer.parent&&!layer.keyword&&!layer.type;
  const body=rootFolders?{Items:layer.libraries||[],TotalRecordCount:(layer.libraries||[]).length}:await embyGet(embyItemsPath(layer,start));
  if(!embyValid(layer,seq,auth))return;
  embyApplyPage(layer,body,start,more,EMBY_PAGE_SIZE);if(rootFolders)layer.hasMore=false;
  layer.scroll=popup.scrollTop;embyRender(layer);
 }catch(error){
  if(!embyValid(layer,seq,auth))return;
  layer.loading=false;layer.loadingMore=false;
  layer[more?'moreError':'error']=error.message||'Emby 请求失败';layer.scroll=popup.scrollTop;embyRender(layer);
 }
}
function embyMore(layer){return embyLoadPage(layer,true)}
function embyRetry(layer){
 if(!embyCurrent(layer))return;
 if(layer.kind==='embyDetail')return embyLoadDetail(layer);
 return layer.moreError?embyMore(layer):layer.viewsLoaded?embyLoadItems(layer):embyLoadViews(layer);
}
function embyHomeLayer(layer){
 if(!embyCurrent(layer))return;
 if(!native||!embyProfile?.configured){
  popup.innerHTML=`<div class="page">${header('Emby')}<div class="about"><p>${!native?'网页预览不能连接 Emby，请在 iPhone 应用里登录自己的 Emby 服务器。':'连接自己的 Emby 服务器，浏览电影、剧集与分季。无需 TMDB 密钥，元数据直接来自 Emby。'}</p></div>
   <div id="embyBox">${embyLoginForm()}</div></div>`;
  embyBindSettings($('#embyBox'),layer);return;
 }
 const items=layer.items||[],tabs=[{Id:'',Name:'全部媒体'},...(layer.libraries||[])];
 const body=layer.loading?'<div class="empty" role="status">正在读取 Emby…</div>':layer.error?
  `<div class="empty">${icon('info',30)}${escapeText(layer.error)}${act('embyRetry','重试','pill')}</div>`:
  items.length?`<div class="grid">${items.map(embyCard).join('')}</div>`:'<div class="empty">没有匹配的内容，可切换媒体库、类型或文件夹浏览</div>';
 const more=layer.loadingMore?'<p class="hint" role="status">正在加载更多…</p>':layer.moreError?
  `<p class="hint">${escapeText(layer.moreError)}</p>${act('embyMore','重试加载更多','pill')}`:layer.hasMore?act('embyMore','加载更多','pill'):'';
 popup.innerHTML=`<div class="page extLibrary embyPage">${header('Emby')}
  <div class="section-title"><h2>${escapeText(layer.title||'Emby 媒体库')}</h2><small>${escapeText(embyProfile.serverName||embyProfile.userName||'')}</small></div>
  <div class="scroll chips embyTabs" role="group" aria-label="媒体库">${tabs.map(row=>act('embyLibrary:'+encodeURIComponent(row.Id),escapeText(row.Name||'未命名媒体库'),'pill '+((layer.libraryId||'')===row.Id?'on':''),'',`aria-pressed="${(layer.libraryId||'')===row.Id}"`)).join('')}</div>
  <div class="inline embyModes">${['catalog','folders'].map(mode=>act('embyMode:'+mode,mode==='catalog'?'海报分类':'文件夹浏览','pill '+((layer.browseMode||'catalog')===mode?'on':''))).join('')}${act('embySignOutPage','退出登录','pill')}</div>
  <form id="embySearchForm"><label class="bar">${icon('search',18)}<input id="embySearch" type="search" enterkeyhint="search" autocomplete="off" maxlength="80" placeholder="在当前媒体库搜索" aria-label="搜索 Emby" value="${escapeText(layer.keyword||'')}"><button type="submit">搜索</button>${layer.keyword?act('embyClear','清空'):''}</label></form>
  <div class="scroll chips embyTypes" role="group" aria-label="媒体类型">${[['','全部'],['Movie','电影'],['Series','剧集'],['Episode','单集'],['Video','其他视频']].map(([value,label])=>act('embyType:'+value,label,'pill '+((layer.type||'')===value?'on':''))).join('')}</div>
  ${layer.stack?.length?`<p class="hint">${escapeText(layer.stack.map(row=>row.title).join(' / '))}</p><div class="inline">${act('embyUp',icon('back',16)+'上一级','pill')}</div>`:''}
  <div id="embyBody" aria-live="polite">${body}${!layer.loading&&!layer.error?`<p class="hint embyCount">已显示 ${items.length} 项${layer.total!=null?'，共 '+layer.total+' 项':''}</p>`:''}${more}</div>
  <div class="foot">Emby 原生元数据 · 不需要 TMDB 密钥 · 登录凭据仅保存在本机</div></div>`;
 const form=$('#embySearchForm');if(form)form.onsubmit=e=>{e.preventDefault();const field=$('#embySearch');field?.blur?.();embySearch(layer,field?.value||'')};
 embyBindImages();
}
function embyBindImages(){
 if(typeof popup.querySelectorAll!=='function')return;
 popup.querySelectorAll('.embyPage img,.embyDetail img').forEach(img=>{
  img.onerror=()=>{img.hidden=true;img.parentElement?.classList.add('embyImageFailed')};
 });
}
function embyTypeName(item){return ({Movie:'电影',Series:'剧集',Episode:'单集',Season:'季',Video:'视频',MusicVideo:'音乐视频'})[item?.Type]||'文件夹'}
function embyCard(item){
 const poster=embyPoster(item),runtime=embyRuntime(item),resume=embyResumeSeconds(item);
 const rating=Number(item?.CommunityRating);
 const meta=[embyYear(item),rating>0&&Number.isFinite(rating)?'★ '+rating.toFixed(1):'',runtime?runtime+' 分钟':'',resume?'继续 '+time(resume):'',embyTypeName(item)].filter(Boolean).join(' · ');
 const supported=embyIsPlayable(item)||embyIsFolder(item);
 const body=`<div class="poster"><span class="posterFallback">${icon(embyIsPlayable(item)?'play':'library',22)}</span>${poster?`<img src="${escapeText(poster)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}</div><strong>${escapeText(item.Name||'未命名')}</strong><small>${escapeText(meta)}</small>`;
 return supported?act('embyItem:'+encodeURIComponent(item.Id),body,'tile embyTile'):`<div class="tile embyTile" aria-disabled="true">${body}</div>`;
}

/* ---------- 独立详情：只使用 Emby ID 与 Emby 元数据 ---------- */
function embyFindItem(layer,id){
 return [layer?.item,layer?.selectedEpisode,...(layer?.items||[]),...(layer?.episodes?.items||[])].find(row=>row?.Id===id);
}
/* ---------- 最近播放 ---------- */
// 记住最近播放的一集：回到详情页时直接展开那一季并定位到它，而不是每次都从第一集开始。
const EMBY_LAST_PLAYED_KEY='embyLastPlayed';
function embyLastPlayed(){
 try{const data=JSON.parse(localStorage.getItem(EMBY_LAST_PLAYED_KEY)||'null');return data&&typeof data.itemId==='string'&&data.itemId?data:null}catch(e){return null}
}
function embyRememberLastPlayed(itemId,seriesId='',seasonId=''){
 if(typeof itemId!=='string'||!itemId)return;
 try{localStorage.setItem(EMBY_LAST_PLAYED_KEY,JSON.stringify({itemId,seriesId:seriesId||'',seasonId:seasonId||'',at:Date.now()}))}catch(e){}
}
function embyRevealEpisode(layer){
 const el=popup.querySelector('.embyEp.current');
 if(!el)return;
 el.scrollIntoView?.({block:'center'});
 if(layer)layer.scroll=popup.scrollTop;
}
// 选集面板切集后由原生调用：记下新的一集，详情页同步停在它上面。
function embyNoteLastPlayed(itemId){
 if(typeof itemId!=='string'||!itemId)return;
 const layer=layers.at(-1);
 let seriesId='',seasonId='';
 if(layer?.kind==='embyDetail'){
  seriesId=layer.seriesId||'';
  const row=[...(layer.seasons?.items||[]),...(layer.episodes?.items||[])].find(row=>row.Id===itemId)||(layer.selectedEpisode?.Id===itemId?layer.selectedEpisode:null)||(layer.item?.Id===itemId?layer.item:null);
  if(row){seasonId=row.SeasonId||'';seriesId=row.SeriesId||seriesId}
  if(!seasonId)seasonId=layer.seasonId||'';
 }
 embyRememberLastPlayed(itemId,seriesId,seasonId);
 if(layer?.kind!=='embyDetail'||!embyCurrent(layer))return;
 layer.resumeEpisodeId=itemId;layer.resumeScanned=0;
 if(seasonId&&seasonId!==layer.seasonId)return embySelectSeason(layer,seasonId,true);
 const row=(layer.episodes?.items||[]).find(row=>row.Id===itemId);
 if(row){layer.selectedEpisode=row;layer.revealEpisode=itemId;layer.scroll=popup.scrollTop;embyRender(layer);embyRevealEpisode(layer)}
 else if(layer.episodes?.hasMore)embyLoadEpisodes(layer,true);
}
function embyOpenItem(layer,id){
 if(!embyCurrent(layer))return;
 const item=embyFindItem(layer,id);if(!item)return;
 if(embyIsPlayable(item)||['Series','Season'].includes(item.Type))return openEmbyDetail(layer,item);
 if(embyIsFolder(item))return embyOpenFolder(layer,item);
 toast('暂不支持打开此类内容');
}
async function openEmbyDetail(parent,item){
 if(!embyCurrent(parent)||!item?.Id)return;
 parent.scroll=popup.scrollTop;embyInvalidate(parent);parent.loadingMore=false;
 const layer={kind:'embyDetail',id:item.Id,item,base:item,title:item.Name||'Emby',scroll:0,seq:0,
  loading:false,error:'',seasons:{items:[]},episodes:{items:[]},selectedEpisode:item.Type==='Episode'?item:null};
 layers.push(layer);embyRender(layer);return embyLoadDetail(layer);
}
async function embyLoadDetail(layer){
 if(!embyCurrent(layer)||!embyProfile?.configured)return;
 embyInvalidate(layer);
 layer.mediaInfo=null;
 const seq=layer.seq,auth=embyAuthSeq;
 layer.loading=true;layer.error='';embyRender(layer);
 try{
  const user=embyUserId();if(!user)throw new Error('尚未登录 Emby，请重新登录');
  const data=await embyGet(`Users/${encodeURIComponent(user)}/Items/${encodeURIComponent(layer.id)}?Fields=${encodeURIComponent(EMBY_FIELDS)}`);
  if(!embyValid(layer,seq,auth))return;
  if(!data||typeof data!=='object'||data.Id&&data.Id!==layer.id)throw new Error('Emby 条目资料不完整');
  // 缺失的字段沿用卡片资料；不转换 ProviderIds，也不请求 TMDB。
  layer.item={...layer.base,...data,Id:layer.id};
 }catch(error){
  if(!embyValid(layer,seq,auth))return;
  layer.error=error.message||'详情读取失败，仍可使用已有资料';
 }
 if(!embyValid(layer,seq,auth))return;
 layer.loading=false;
 const item=layer.item||layer.base;
 layer.seriesId=item.Type==='Series'?item.Id:item.SeriesId||(item.Type==='Season'?item.ParentId:'')||'';
 layer.preferredSeasonId=item.Type==='Season'?item.Id:item.SeasonId||(item.Type==='Episode'?item.ParentId:'')||'';
 // 上次看到哪一集：同一部剧打开详情页时直接停在那一季、那一集。
 const lastPlayed=item.Type==='Series'?embyLastPlayed():null;
 if(lastPlayed&&lastPlayed.seriesId&&lastPlayed.seriesId===layer.seriesId){
  if(lastPlayed.seasonId)layer.preferredSeasonId=lastPlayed.seasonId;
  layer.resumeEpisodeId=lastPlayed.itemId;layer.resumeScanned=0;
 }
 layer.selectedEpisode=item.Type==='Episode'?item:null;
 layer.seasonId='';layer.seasons={items:[],nextStart:0};layer.episodes={items:[],nextStart:0};
 layer.scroll=popup.scrollTop;embyRender(layer);
 const mediaTarget=layer.selectedEpisode||(embyIsPlayable(item)?item:null);
 if(mediaTarget)embyLoadMediaInfo(layer,mediaTarget);
 if(['Series','Season','Episode'].includes(item.Type)&&layer.seriesId)return embyLoadSeasons(layer);
}
function embySeriesPath(layer,kind,start,limit){
 const user=embyUserId();if(!user||!layer.seriesId)throw new Error('缺少 Emby 剧集资料');
 return `Shows/${encodeURIComponent(layer.seriesId)}/${kind}?`+embyQuery({UserId:user,
  SeasonId:kind==='Episodes'?layer.seasonId:'',StartIndex:start,Limit:limit,EnableTotalRecordCount:true,
  Fields:EMBY_FIELDS,EnableUserData:true,ImageTypeLimit:1,EnableImageTypes:'Primary,Backdrop',
  // 分集必须按集号排；按名称排会把「第 10 集」排到「第 2 集」前面，看起来就是乱序。
  SortBy:kind==='Episodes'?'ParentIndexNumber,IndexNumber':'SortName',SortOrder:'Ascending'});
}
async function embyLoadSeasons(layer,more=false){
 if(!embyCurrent(layer)||!layer.seriesId)return;
 const state=layer.seasons??={items:[]};
 if(more&&(state.loading||state.loadingMore||!state.hasMore))return;
 const request=layer.seasonSeq=(layer.seasonSeq||0)+1,seq=layer.seq||0,auth=embyAuthSeq;
 const start=more?(state.nextStart||0):0;
 state.loading=!more;state.loadingMore=more;state.error='';state.moreError='';
 if(!more){state.items=[];state.hasMore=false}
 layer.scroll=popup.scrollTop;embyRender(layer);
 try{
  const body=await embyGet(embySeriesPath(layer,'Seasons',start,EMBY_SEASON_SIZE));
  if(!embyValid(layer,seq,auth)||request!==layer.seasonSeq)return;
  embyApplyPage(state,body,start,more,EMBY_SEASON_SIZE);
  layer.scroll=popup.scrollTop;embyRender(layer);
  if(!layer.seasonId){
   // Episode / Season 自身可能不在首个季分页里，仍直接按其 SeasonId 读取。
   const first=state.items.find(row=>row.Id===layer.preferredSeasonId)||state.items.find(row=>Number(row.IndexNumber)>0)||state.items[0];
   const id=layer.preferredSeasonId||first?.Id;
   if(id)return embySelectSeason(layer,id,true);
   // 某些库没有分季，只返回剧集直属单集，使用相同 Episodes 接口降级。
   return embyLoadEpisodes(layer);
  }
 }catch(error){
  if(!embyValid(layer,seq,auth)||request!==layer.seasonSeq)return;
  state.loading=false;state.loadingMore=false;state[more?'moreError':'error']=error.message||'读取季失败';
  layer.scroll=popup.scrollTop;embyRender(layer);
 }
}
function embySelectSeason(layer,id,internal=false){
 if(!embyCurrent(layer)||!internal&&!(layer.seasons?.items||[]).some(row=>row.Id===id))return;
 // 选季不让同层旧分集 / 旧单集详情 / 待起播响应覆盖新选择。
 layer.episodeSeq=(layer.episodeSeq||0)+1;layer.selectSeq=(layer.selectSeq||0)+1;
 layer.playSeq=(layer.playSeq||0)+1;layer.playingId='';
 layer.mediaInfoSeq=(layer.mediaInfoSeq||0)+1;layer.mediaInfo=null;
 const previousSeason=layer.seasonId;
 layer.seasonId=id;layer.episodes={items:[],nextStart:0};
 if((layer.selectedEpisode&&layer.selectedEpisode.SeasonId!==id&&!(internal&&layer.preferredSeasonId===id))||(!internal&&previousSeason!==id))layer.selectedEpisode=null;
 return embyLoadEpisodes(layer);
}
async function embyLoadEpisodes(layer,more=false){
 if(!embyCurrent(layer)||!layer.seriesId)return;
 const state=layer.episodes??={items:[]};
 if(more&&(state.loading||state.loadingMore||!state.hasMore))return;
 const request=layer.episodeSeq=(layer.episodeSeq||0)+1,seq=layer.seq||0,auth=embyAuthSeq,season=layer.seasonId;
 const start=more?(state.nextStart||0):0;
 state.loading=!more;state.loadingMore=more;state.error='';state.moreError='';
 if(!more){state.items=[];state.hasMore=false}
 layer.scroll=popup.scrollTop;embyRender(layer);
 try{
  const body=await embyGet(embySeriesPath(layer,'Episodes',start,EMBY_EPISODE_SIZE));
  if(!embyValid(layer,seq,auth)||request!==layer.episodeSeq||season!==layer.seasonId)return;
  embyApplyPage(state,body,start,more,EMBY_EPISODE_SIZE);
  if(!layer.selectedEpisode)layer.selectedEpisode=state.items.find(row=>embyIsPlayable(row))||null;
  // 定位到上次播放的那一集：当前分页里没有就继续往后翻，翻不到就放弃。
  if(layer.resumeEpisodeId){
   const target=state.items.find(row=>row.Id===layer.resumeEpisodeId);
   if(target){layer.selectedEpisode=target;layer.resumeEpisodeId='';layer.revealEpisode=target.Id;state.group=Math.floor(state.items.indexOf(target)/EMBY_EPISODE_SIZE)}
   else if(state.hasMore&&(layer.resumeScanned||0)<5){layer.resumeScanned=(layer.resumeScanned||0)+1;return embyLoadEpisodes(layer,true)}
   else layer.resumeEpisodeId='';
  }
  layer.scroll=popup.scrollTop;embyRender(layer);
  if(layer.revealEpisode){layer.revealEpisode='';embyRevealEpisode(layer)}
  if(layer.selectedEpisode)embyLoadMediaInfo(layer,layer.selectedEpisode);
 }catch(error){
  if(!embyValid(layer,seq,auth)||request!==layer.episodeSeq||season!==layer.seasonId)return;
  state.loading=false;state.loadingMore=false;state[more?'moreError':'error']=error.message||'读取分集失败';
  layer.scroll=popup.scrollTop;embyRender(layer);
 }
}
function embySelectEpisode(layer,id){
 if(!embyCurrent(layer))return;
 const item=(layer.episodes?.items||[]).find(row=>row.Id===id);if(!item)return;
 layer.selectSeq=(layer.selectSeq||0)+1;layer.playSeq=(layer.playSeq||0)+1;layer.playingId='';layer.playError=null;
 layer.selectedEpisode=item;layer.scroll=popup.scrollTop;embyRender(layer);
 embyLoadMediaInfo(layer,item);
}

function embyMediaActiveItem(layer){return layer?.selectedEpisode||(embyIsPlayable(layer?.item)?layer.item:null)}
function embyMediaText(value){return typeof value==='string'?value.trim():Number.isFinite(value)?String(value):''}
function embyMediaRate(value){const n=Number(value);return Number.isFinite(n)&&n>0?(n>=1000000?(n/1000000).toFixed(1)+' Mbps':Math.round(n/1000)+' kbps'):''}
function embyMediaSize(value){const n=Number(value);if(!Number.isFinite(n)||n<=0)return '';return n>=1024**3?(n/1024**3).toFixed(2)+' GB':(n/1024**2).toFixed(0)+' MB'}
function embyMediaSources(data){
 const rows=Array.isArray(data?.MediaSources)?data.MediaSources.filter(x=>x&&typeof x==='object'):[];
 if(!rows.length&&Array.isArray(data?.MediaStreams))rows.push({Container:data.Container,Size:data.Size,Bitrate:data.Bitrate,MediaStreams:data.MediaStreams});
 return rows.slice(0,8).map(source=>({...source,MediaStreams:Array.isArray(source.MediaStreams)?source.MediaStreams:
  Array.isArray(data?.MediaStreams)?data.MediaStreams:[]}));
}
function embyMediaTrackMarkup(stream,type){
 const codec=embyMediaText(stream.Codec)||'未知编码',title=embyMediaText(stream.DisplayTitle||stream.Title);
 const properties=[];
 if(type==='Video'){
  const width=Number(stream.Width),height=Number(stream.Height);
  if(width>0&&height>0)properties.push(width+' × '+height);
  if(stream.Profile)properties.push(embyMediaText(stream.Profile));
  if(Number(stream.BitDepth)>0)properties.push(Number(stream.BitDepth)+' bit');
  if(stream.PixelFormat)properties.push(embyMediaText(stream.PixelFormat));
  const fps=Number(stream.RealFrameRate||stream.AverageFrameRate);
  if(Number.isFinite(fps)&&fps>0)properties.push(fps.toFixed(3).replace(/0+$/,'').replace(/\.$/,'')+' fps');
  if(stream.VideoRange)properties.push(embyMediaText(stream.VideoRange));
  if(stream.ColorTransfer)properties.push(embyMediaText(stream.ColorTransfer));
 }else if(type==='Audio'){
  if(Number(stream.Channels)>0)properties.push(Number(stream.Channels)+' 声道');
  if(stream.ChannelLayout)properties.push(embyMediaText(stream.ChannelLayout));
  if(Number(stream.SampleRate)>0)properties.push(Math.round(Number(stream.SampleRate)/1000)+' kHz');
  const rate=embyMediaRate(stream.BitRate);if(rate)properties.push(rate);
 }else{
  if(stream.Language)properties.push(embyMediaText(stream.Language));
  if(stream.IsForced)properties.push('强制');
  if(stream.IsExternal)properties.push('外挂');
 }
 if(type!=='Video'&&stream.Language&&!properties.includes(embyMediaText(stream.Language)))properties.push(embyMediaText(stream.Language));
 const badges=[stream.IsDefault?'默认':'',stream.IsForced?'强制':''].filter(Boolean).map(x=>`<i>${escapeText(x)}</i>`).join('');
 return `<div class="embyMediaTrack"><b>${escapeText(type==='Video'?'视频':type==='Audio'?'音频':'字幕')} · ${escapeText(title||codec)}${badges}</b>${properties.length?`<small>${properties.map(escapeText).join(' · ')}</small>`:''}</div>`;
}
function embyMediaInfoMarkup(layer,item){
 if(!item?.Id)return '';
 const state=layer.mediaInfo,heading=item.Type==='Episode'?`第 ${item.IndexNumber??''} 集媒体信息`:'媒体信息';
 if(!state||state.itemId!==item.Id||state.loading)return `<section class="embyMediaInfo"><div class="section-title"><h2>${escapeText(heading)}</h2></div><p class="hint" role="status">正在读取本集媒体信息…</p></section>`;
 if(state.error)return `<section class="embyMediaInfo"><div class="section-title"><h2>${escapeText(heading)}</h2></div><div class="embyNotice">${escapeText(state.error)}${act('embyMediaRetry','重试','pill')}</div></section>`;
 if(!state.sources?.length)return `<section class="embyMediaInfo"><div class="section-title"><h2>${escapeText(heading)}</h2></div><p class="hint">Emby 未返回媒体源或轨道信息</p></section>`;
 const cards=state.sources.map((source,index)=>{
  const streams=Array.isArray(source.MediaStreams)?source.MediaStreams:[];
  const videos=streams.filter(x=>x?.Type==='Video'),audios=streams.filter(x=>x?.Type==='Audio'),subs=streams.filter(x=>x?.Type==='Subtitle');
  const container=embyMediaText(source.Container).toUpperCase()||'未知容器',size=embyMediaSize(source.Size),rate=embyMediaRate(source.Bitrate);
  return `<div class="embyMediaSource"><b>媒体源 ${index+1} · ${escapeText(container)}</b>${size||rate?`<small>${[size,rate].filter(Boolean).map(escapeText).join(' · ')}</small>`:''}${videos.length?videos.map(x=>embyMediaTrackMarkup(x,'Video')).join(''):'<div class="embyMediaTrack"><b>未返回视频轨</b></div>'}${audios.map(x=>embyMediaTrackMarkup(x,'Audio')).join('')}${subs.map(x=>embyMediaTrackMarkup(x,'Subtitle')).join('')}${!audios.length?'<small>未返回音频轨信息</small>':''}</div>`;
 }).join('');
 return `<section class="embyMediaInfo"><div class="section-title"><h2>${escapeText(heading)}</h2></div>${cards}<p class="hint">信息来自 Emby；未显示文件路径、令牌或播放地址。</p></section>`;
}
async function embyLoadMediaInfo(layer,item,force=false){
 if(!embyCurrent(layer)||!item?.Id||!embyProfile?.configured)return;
 const current=layer.mediaInfo;
 if(!force&&current?.itemId===item.Id&&(current.loading||Array.isArray(current.sources)))return;
 const request=layer.mediaInfoSeq=(layer.mediaInfoSeq||0)+1,seq=layer.seq||0,auth=embyAuthSeq,id=item.Id;
 layer.mediaInfo={itemId:id,loading:true,sources:[],error:''};layer.scroll=popup.scrollTop;embyRender(layer);
 try{
  const user=embyUserId();if(!user)throw new Error('尚未登录 Emby，请重新登录');
  const data=await embyGet(`Users/${encodeURIComponent(user)}/Items/${encodeURIComponent(id)}?Fields=${encodeURIComponent(EMBY_MEDIA_FIELDS)}`);
  if(!embyValid(layer,seq,auth)||request!==layer.mediaInfoSeq||embyMediaActiveItem(layer)?.Id!==id)return;
  layer.mediaInfo={itemId:id,loading:false,sources:embyMediaSources(data),error:''};
 }catch(error){
  if(!embyValid(layer,seq,auth)||request!==layer.mediaInfoSeq||embyMediaActiveItem(layer)?.Id!==id)return;
  layer.mediaInfo={itemId:id,loading:false,sources:[],error:error.message||'读取媒体信息失败'};
 }
 layer.scroll=popup.scrollTop;embyRender(layer);
}

function embyRetryMediaInfo(layer){const item=embyMediaActiveItem(layer);if(item)return embyLoadMediaInfo(layer,item,true)}

function embyPageControls(layer,name,size,label){
 const state=layer[name]||{items:[]},items=state.items||[];
 const groups=Math.max(1,Math.ceil(items.length/size));
 const group=Math.min(Math.max(0,Math.floor(state.group||0)),groups-1);state.group=group;
 const ranges=groups>1?`<label class="embyRanges">${label}范围 <select data-emby-range="${name}" aria-label="选择${label}范围">${Array.from({length:groups},(_,i)=>`<option value="${i}"${i===group?' selected':''}>${i*size+1} – ${Math.min((i+1)*size,items.length)}</option>`).join('')}</select></label>`:'';
 const more=state.loadingMore?'<p class="hint" role="status">正在加载更多…</p>':state.moreError?
  `<div class="embyNotice">${escapeText(state.moreError)}${act(name==='seasons'?'embySeasonsMore':'embyEpisodesMore','重试加载更多','pill')}</div>`:
  state.hasMore?act(name==='seasons'?'embySeasonsMore':'embyEpisodesMore','加载更多'+label,'pill'):'';
 return {shown:items.slice(group*size,(group+1)*size),offset:group*size,ranges,more};
}
function embyDetailLayer(layer){
 if(!embyCurrent(layer))return;
 const item=layer.item||layer.base||{},selected=layer.selectedEpisode;
 const year=embyYear(item),runtime=embyRuntime(item),rating=Number(item.CommunityRating);
 const poster=embyPoster(item);
 const summary=embySummary(item,420);
 const genres=Array.isArray(item.Genres)?item.Genres.filter(g=>typeof g==='string'):[];
 const people=Array.isArray(item.People)?item.People.filter(p=>p&&typeof p.Name==='string').slice(0,24):[];
 const playable=selected&&embyIsPlayable(selected)?selected:embyIsPlayable(item)?item:null;
 const seasons=layer.seasons||{items:[]},episodes=layer.episodes||{items:[]};
 const seasonPage=embyPageControls(layer,'seasons',EMBY_SEASON_SIZE,'季');
 const episodePage=embyPageControls(layer,'episodes',EMBY_EPISODE_SIZE,'集');
 const seasonInfo=seasons.items?.find(row=>row.Id===layer.seasonId);
 const playText=playable?(embyResumeSeconds(playable)>0?'继续观看':'播放')+(playable.Type==='Episode'?' · 第 '+(playable.IndexNumber??'')+' 集':''):'请先选择一集';
 const controls=playable?`<div class="actions embyPlayActions">${act('embyPlay:'+encodeURIComponent(playable.Id),icon('play',17)+escapeText(layer.playingId?'正在准备…':playText),'btn gold','',layer.playingId?'disabled':'')}${act('embyCompat:'+encodeURIComponent(playable.Id),'兼容播放（HLS）','btn','',layer.playingId?'disabled':'')}${act('embyKernel:'+encodeURIComponent(playable.Id),'系统内核','btn','',layer.playingId?'disabled':'')}</div>`:'';
 const playError=playable&&layer.playError&&layer.playError.id===playable.Id?`<div class="embyNotice embyPlayError" role="alert">${escapeText(layer.playError.text)}</div>`:'';
 const standaloneMedia=!layer.seriesId&&embyIsPlayable(item)?`<details class="embyFold"><summary>媒体信息</summary>${embyMediaInfoMarkup(layer,item)}</details>`:'';
 const seasonRows=layer.seriesId?`<section class="embySeasonSection"><div class="section-title"><h2>季</h2><small>${seasons.total!=null?'共 '+seasons.total+' 季':''}</small></div>
  ${seasons.loading?'<p class="hint" role="status">正在读取季…</p>':''}
  ${seasons.error?`<div class="embyNotice">${escapeText(seasons.error)}${act('embySeasonsRetry','重试读取季','pill')}</div>`:''}
  ${seasonPage.ranges}<div class="embySeasons">${seasonPage.shown.map(row=>act('embySeason:'+encodeURIComponent(row.Id),escapeText(row.Name||('第 '+(row.IndexNumber??'')+' 季'))+(row.ChildCount!=null?`<small>${escapeText(String(row.ChildCount))} 集</small>`:''),'embySeason'+(row.Id===layer.seasonId?' current':''),'',`aria-pressed="${row.Id===layer.seasonId}"`)).join('')}</div>${seasonPage.more}
  ${!seasons.loading&&!seasons.error&&!seasons.items?.length?'<p class="hint">未提供分季信息，尝试显示剧集直属单集。</p>':''}</section>`:'';
 const picked=selected?`<div class="embyPicked"><b>已选 第 ${escapeText(String(selected.IndexNumber??''))} 集</b><span>${escapeText(selected.Name||'未命名单集')}</span>${embyRuntime(selected)?`<small>${embyRuntime(selected)} 分钟</small>`:''}${embyResumeSeconds(selected)>0?`<small>继续 ${time(embyResumeSeconds(selected))}</small>`:''}</div>
  ${selected.Overview?`<details class="embyFold embyEpisodeFold"><summary>本集简介</summary><p class="copy">${escapeText(embySummary(selected,300))}</p></details>`:''}
  ${selected.Id!==layer.id?act('embyEpisodeDetail:'+encodeURIComponent(selected.Id),'查看本集详情','pill'):''}
  <details class="embyFold embyEpisodeFold"><summary>本集媒体信息</summary>${embyMediaInfoMarkup(layer,selected)}</details>`:'';
 const episodeRows=layer.seriesId?`<section class="embyEpisodeSection"><div class="section-title"><h2>${escapeText(seasonInfo?.Name||(layer.seasonId?'选集':'全部单集'))}</h2><small>${episodes.total!=null?'共 '+episodes.total+' 集':''}</small></div>
  ${picked}${episodes.loading?'<p class="hint" role="status">正在读取分集…</p>':''}
  ${episodes.error?`<div class="embyNotice">${escapeText(episodes.error)}${act('embyEpisodesRetry','重试读取分集','pill')}</div>`:''}
  ${episodePage.ranges}<div class="embyEpGrid">${episodePage.shown.map((row,i)=>{
   const number=row.IndexNumber??(episodePage.offset+i+1),on=row.Id===selected?.Id;
   return act('embyEpisode:'+encodeURIComponent(row.Id),escapeText(String(number)),'embyEp'+(on?' current':''),'',`aria-pressed="${on}" aria-label="${escapeText('第 '+number+' 集 '+(row.Name||''))}" title="${escapeText(row.Name||'')}"`);
  }).join('')}</div>${episodePage.more}
  ${!episodes.loading&&!episodes.error&&!episodes.items?.length?'<p class="hint">暂无可显示的单集，可稍后重试。</p>':''}</section>`:'';
 const cast=people.length?`<div class="embyCast">${people.map(person=>{
  const image=embyImage({Id:person.Id,ImageTags:{Primary:person.PrimaryImageTag}},'Primary',160);
  return `<div class="embyPerson"><div class="embyFace"><span>${icon('library',22)}</span>${image?`<img src="${escapeText(image)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}</div><strong>${escapeText(person.Name)}</strong><small>${escapeText(person.Role||person.Type||'演职员')}</small></div>`;
 }).join('')}</div>`:'<p class="hint">Emby 未提供演职员资料</p>';
 popup.innerHTML=`<article class="page externalPage embyDetail">${header('Emby 详情')}
  <div class="extSummary embySummary"><div class="poster"><span class="posterFallback">${icon('player',26)}</span>${poster?`<img src="${escapeText(poster)}" alt="" referrerpolicy="no-referrer">`:''}</div>
   <div class="fill"><small>Emby · ${escapeText(embyTypeName(item))}</small><h1>${escapeText(item.Name||layer.title||'未命名')}</h1><div class="meta">${[year,rating>0&&Number.isFinite(rating)?'★ '+rating.toFixed(1):'',runtime?runtime+' 分钟':'',item.OfficialRating||''].filter(Boolean).map(value=>`<span>${escapeText(value)}</span>`).join('')}</div>${genres.length?`<div class="embyGenres">${genres.map(g=>`<span>${escapeText(g)}</span>`).join('')}</div>`:''}</div></div>
  ${layer.loading?'<p class="hint" role="status">正在读取 Emby 详情…</p>':''}${layer.error?`<div class="embyNotice">${escapeText(layer.error)}${act('embyRetry','重试详情','pill')}</div>`:''}
  ${playError}${controls}${!playable&&['Movie','Episode','Video','MusicVideo'].includes(item.Type)?'<p class="hint">此条目暂不可播放</p>':''}
  ${seasonRows}${episodeRows}
  ${summary?`<details class="embyFold" open><summary>简介</summary><p class="copy">${escapeText(summary)}</p></details>`:'<p class="hint">Emby 暂未提供简介</p>'}
  ${standaloneMedia}
  ${people.length?`<details class="embyFold"><summary>演职员 · ${people.length}</summary>${cast}</details>`:''}</article>`;
 popup.querySelectorAll?.('[data-emby-range]').forEach(field=>{field.onchange=()=>{
  if(!embyCurrent(layer))return;
  const state=layer[field.dataset.embyRange],size=field.dataset.embyRange==='seasons'?EMBY_SEASON_SIZE:EMBY_EPISODE_SIZE;
  const group=Number(field.value);if(!state||!Number.isSafeInteger(group)||group<0||group>=Math.ceil(state.items.length/size))return;
  state.group=group;layer.scroll=popup.scrollTop;embyRender(layer);
 }});
 embyBindImages();
}

/* ---------- 播放 ---------- */
// 每次起播都重新协商一次性句柄；不接收、不保留、不转发 url / headers。
// Aether 是默认内核，系统播放器只作为回退；forceTranscode 走兼容（HLS）播放。
async function embyPlay(layer,itemId,forceTranscode=false,aether=true,options={}){
 if(!embyCurrent(layer)||!['embyHome','embyDetail'].includes(layer.kind)||!native||!embyProfile?.configured||layer.signingOut)return;
 if(layer.playingId||(typeof nativeSource!=='undefined'&&nativeSource))return;
 const item=embyFindItem(layer,itemId);
 if(!item||!embyIsPlayable(item)){toast('此内容暂不支持播放');return}
 embyRememberLastPlayed(itemId,item.SeriesId||layer.seriesId||'',item.SeasonId||layer.seasonId||'');
 const seq=layer.seq||0,auth=embyAuthSeq,playSeq=layer.playSeq=(layer.playSeq||0)+1;
 layer.playingId=itemId;layer.playError=null;layer.scroll=popup.scrollTop;embyRender(layer);
 toast(aether?'正在准备 Aether 内核播放…':forceTranscode?'正在准备 Emby 兼容播放…':'正在准备 Emby 播放…');
 try{
  const reply=await embyBridge('embyPlay',{itemId,forceTranscode:!!forceTranscode,aether:!!aether});
  if(!embyValid(layer,seq,auth)||layer.playSeq!==playSeq||layer.signingOut)return;
  if(!reply?.ok)throw new Error(embyText(reply?.error));
  if(typeof reply.playbackId!=='string'||!reply.playbackId.trim())throw new Error('Emby 没有返回有效的播放句柄');
  const resume=Number(reply.resume),start=Number.isFinite(resume)&&resume>0?resume:0;
  // 内核切换时前端知道更精确的位置，随播放消息带给原生侧。
  const exact=Number(options.resume),resumeAt=Number.isFinite(exact)&&exact>0?exact:undefined;
  const method=['Transcode','LocalRemux','LocalProxy','Aether'].includes(reply.method)?reply.method:'DirectStream';
  toast(method==='Aether'?(aether?'Emby 已响应，正在打开 Aether 内核…':'系统播放器不支持该片源，正在打开 Aether 内核…'):method==='LocalRemux'?'Emby 已响应，正在准备本机兼容播放窗口…':method==='LocalProxy'?'Emby 已响应，正在修正视频编码标记…':'Emby 已响应，正在打开系统播放器…');
  openSource({kind:'stream',origin:'emby',playbackId:reply.playbackId,start,session:`emby:${itemId}`,
   itemId,forceTranscode:!!forceTranscode,method,resume:resumeAt,title:typeof reply.title==='string'&&reply.title?reply.title:item.Name||'Emby',aether:method==='Aether'});
 }catch(error){
  if(embyValid(layer,seq,auth)&&layer.playSeq===playSeq){const message=error.message||'无法播放 Emby 内容';layer.playError={id:itemId,text:message};toast(message)}
 }finally{if(layer.playSeq===playSeq){layer.playingId='';layer.scroll=popup.scrollTop;embyRender(layer)}}
}

/* ---------- 进度回写 ---------- */
// 播放器上报的进度若属于 Emby 会话，就写回服务器。
function embyReportProgress(session,seconds,done){
 if(!session||!String(session).startsWith('emby:'))return;
 const itemId=String(session).slice(5);
 if(!itemId||!Number.isFinite(seconds))return;
 embyBridge('embyProgress',{itemId,seconds,played:!!done}).catch(()=>{});
}
function embySessionItem(session){
 if(!session||!String(session).startsWith('emby:'))return '';
 return String(session).slice(5);
}
