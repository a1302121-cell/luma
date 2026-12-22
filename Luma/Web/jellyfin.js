'use strict';
// Jellyfin 独立账号与页面。密码仅提交给原生；播放只传不透明句柄，不接收媒体地址或请求头。
let jellyfinProfile=null,jellyfinProfileLoaded=false;
let jellyfinAuthSeq=0,jellyfinStatusSeq=0,jellyfinStatusFlight=null;
const JELLYFIN_PAGE_SIZE=100;

function jellyfinText(code){
 const errors={native:'网页预览不能连接 Jellyfin',argument:'请检查服务器地址、用户名和密码',
  network:'无法连接 Jellyfin 服务器，请检查地址和网络',timeout:'连接 Jellyfin 超时，请稍后重试',
  auth:'Jellyfin 登录已失效，请重新登录',unauthorized:'用户名或密码不正确，或登录已失效',
  storage:'无法保存 Jellyfin 登录信息',execution:'Jellyfin 请求失败，请稍后重试'};
 if(errors[code])return errors[code];
 // 不显示原始英文异常（可能含私有 URL 或令牌）。原生的中文错误说明可以直接展示。
 if(typeof code==='string'&&/[^\x00-\x7f]/.test(code)&&!/(https?:|token|api_key|authorization)/i.test(code))return code;
 return 'Jellyfin 请求失败，请稍后重试';
}
function jellyfinBridge(kind,extra={}){
 if(!native)return Promise.resolve({ok:false,error:'native'});
 try{return Promise.resolve(moduleBridge(kind,extra)).catch(()=>({ok:false,error:'execution'}))}
 catch(_){return Promise.resolve({ok:false,error:'execution'})}
}
function jellyfinBase(value){
 try{
  const url=new URL(String(value||''));
  if(!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password||url.search||url.hash)return '';
  return url.href.replace(/\/+$/,'');
 }catch(_){return ''}
}
function jellyfinSetProfile(profile){
 // 原生维护账号 JSON；网页只保留明确允许的展示字段，绝不缓存意外返回的令牌。
 jellyfinProfile={configured:profile?.configured===true,base:jellyfinBase(profile?.base),
  userId:typeof profile?.userId==='string'?profile.userId:'',
  userName:typeof profile?.userName==='string'?profile.userName:'',
  serverName:typeof profile?.serverName==='string'?profile.serverName:''};
 jellyfinProfileLoaded=true;
 const entry=$('#jellyfinEntry');
 if(entry)entry.outerHTML=jellyfinEntryLink();
 return jellyfinProfile;
}
async function jellyfinStatus(force=false){
 if(!native){jellyfinSetProfile(null);jellyfinProfile.web=true;return jellyfinProfile}
 if(jellyfinProfileLoaded&&!force)return jellyfinProfile;
 if(jellyfinStatusFlight&&!force)return jellyfinStatusFlight;
 const auth=jellyfinAuthSeq,seq=++jellyfinStatusSeq;
 const flight=(async()=>{
  const reply=await jellyfinBridge('jellyfinStatus');
  if(auth!==jellyfinAuthSeq||seq!==jellyfinStatusSeq)return jellyfinProfile;
  jellyfinSetProfile(reply?.ok?reply.profile:null);
  return jellyfinProfile;
 })();
 jellyfinStatusFlight=flight;
 try{return await flight}finally{if(jellyfinStatusFlight===flight)jellyfinStatusFlight=null}
}
async function jellyfinGet(path){
 const reply=await jellyfinBridge('jellyfinGet',{path});
 if(!reply?.ok)throw new Error(jellyfinText(reply?.error));
 return reply.body&&typeof reply.body==='object'?reply.body:{};
}
function jellyfinCurrent(layer){return !!layer&&layers.at(-1)===layer}
function jellyfinValid(layer,seq,auth){
 return jellyfinCurrent(layer)&&layer.seq===seq&&auth===jellyfinAuthSeq;
}
function jellyfinInvalidate(layer){
 layer.seq=(layer.seq||0)+1;layer.playSeq=(layer.playSeq||0)+1;
 layer.playingId='';
}
function jellyfinRender(layer){if(jellyfinCurrent(layer))showLayer()}

/* ---------- 无账号依赖的条目辅助函数 ---------- */
function jellyfinYear(item){
 const year=Number(item?.ProductionYear);
 if(Number.isFinite(year)&&year>0)return String(year);
 return /^(\d{4})/.exec(String(item?.PremiereDate||item?.DateCreated||''))?.[1]||'';
}
function jellyfinRuntime(item){
 const ticks=Number(item?.RunTimeTicks);
 return Number.isFinite(ticks)&&ticks>0?Math.max(1,Math.round(ticks/10000000/60)):0;
}
function jellyfinResumeSeconds(item){
 const ticks=Number(item?.UserData?.PlaybackPositionTicks);
 return Number.isFinite(ticks)&&ticks>0?ticks/10000000:0;
}
function jellyfinIsPlayable(item){
 return ['Movie','Episode','Video','MusicVideo'].includes(item?.Type);
}
function jellyfinIsFolder(item){
 // 不把 MusicAlbum、PhotoAlbum 或纯音乐/照片媒体库伪装成视频文件夹。
 if(['music','photos','audiobooks','books'].includes(String(item?.CollectionType||'').toLowerCase()))return false;
 return ['Series','Season','BoxSet','Folder','CollectionFolder','UserView'].includes(item?.Type);
}
function jellyfinImage(item,kind='Primary',width=300){
 if(!jellyfinProfile?.configured||!item?.Id)return '';
 const base=jellyfinBase(jellyfinProfile.base);
 if(!base||!['Primary','Backdrop'].includes(kind))return '';
 const tag=kind==='Backdrop'?item.BackdropImageTags?.[0]:item.ImageTags?.[kind];
 if(typeof tag!=='string'||!tag)return '';
 const size=Number.isFinite(Number(width))?Math.max(1,Math.min(1200,Math.round(Number(width)))):300;
 const segment=kind==='Backdrop'?'Backdrop/0':kind;
 return `${base}/Items/${encodeURIComponent(item.Id)}/Images/${segment}?maxWidth=${size}&tag=${encodeURIComponent(tag)}`;
}
function jellyfinCard(item){
 const playable=jellyfinIsPlayable(item),folder=jellyfinIsFolder(item);
 const poster=jellyfinImage(item)||jellyfinImage(item,'Backdrop',400);
 const runtime=jellyfinRuntime(item),resume=jellyfinResumeSeconds(item);
 const meta=[jellyfinYear(item),runtime?runtime+' 分钟':'',resume?'继续 '+time(resume)+'（'+Math.floor(resume)+' 秒）':'',
  !playable&&!folder?'暂不支持此类内容':''].filter(Boolean).join(' · ');
 const body=`<div class="poster">${poster?`<img src="${escapeText(poster)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:
  `<span class="posterFallback">${icon(playable?'play':'library',22)}</span>`}</div>
  <strong>${escapeText(item.Name||'未命名')}</strong><small>${escapeText(meta||(folder?'打开目录':'视频'))}</small>`;
 // act 不会替调用者转义属性；条目 ID 必须在这里转义。
 // 剧集进入详情层；电影等可播放条目仍直接起播；季与其他文件夹维持原目录浏览。
 const detail=item?.Type==='Series',entry=playable?'jellyfinPlay:':detail?'jellyfinDetail:':'jellyfinItem:';
 return playable||folder?act(entry+escapeText(item.Id),body,'tile embyTile'):
  `<div class="tile embyTile" aria-disabled="true">${body}</div>`;
}

/* ---------- 登录与模块中心设置 ---------- */
function jellyfinLoginForm(){
 const ready=jellyfinProfile?.configured===true;
 const who=ready?(jellyfinProfile.userName||'已登录'):'未登录';
 const where=ready?(jellyfinProfile.serverName||jellyfinProfile.base||''):'';
 return `<details class="extSettings embySettings"${ready?'':' open'}>
  <summary>Jellyfin 媒体库 <small>${escapeText(who)}${where?' · '+escapeText(where):''}</small></summary>
  ${native?'':'<p class="hint">网页预览不能连接 Jellyfin，请在 iPhone 应用中登录真实服务。</p>'}
  ${ready?`<p class="hint">已连接到 ${escapeText(jellyfinProfile.base||'')}。登录凭据仅保存在本机，播放进度由原生播放器管理。</p>
   <div class="inline"><button type="button" class="pill" id="jellyfinSignOut">退出登录</button></div>`:
  `<p class="hint">填写自己的 Jellyfin 服务器地址和账号。支持子目录，例如 <code>https://nas/jellyfin</code>；局域网也可使用 http。</p>
   <form id="jellyfinForm">
    <label>服务器地址<input id="jellyfinServer" type="text" maxlength="500" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="https://nas/jellyfin" required></label>
    <label>用户名<input id="jellyfinUser" type="text" maxlength="120" autocapitalize="none" autocomplete="username" spellcheck="false" required></label>
    <label>密码<input id="jellyfinPass" type="password" maxlength="256" autocomplete="off" placeholder="没有密码可留空"></label>
    <div class="inline"><button type="submit" class="pill on"${native?'':' disabled'}>登录</button></div>
   </form>`}
 </details>`;
}
function jellyfinRefreshSettings(box,layer){
 if(!jellyfinCurrent(layer))return;
 if(layer.kind==='jellyfinHome'){jellyfinRender(layer);return}
 if(box){box.innerHTML=jellyfinLoginForm();jellyfinBindSettings(box,layer)}
}
function jellyfinBindSettings(box,layer){
 if(!box)return;
 const form=box.querySelector('#jellyfinForm');
 if(form)form.onsubmit=async e=>{
  e.preventDefault();
  const serverField=box.querySelector('#jellyfinServer'),userField=box.querySelector('#jellyfinUser');
  const passField=box.querySelector('#jellyfinPass');
  const server=(serverField?.value||'').trim(),username=(userField?.value||'').trim();
  let password=passField?.value||'';
  // 无论成功、失败或校验未通过，提交后都不把密码留在 DOM 或本地存储。
  if(passField)passField.value='';
  if(!native){password='';toast('网页预览不能连接 Jellyfin');return}
  if(!jellyfinCurrent(layer)||form.jellyfinBusy){password='';return}
  if(!server||!username||!jellyfinBase(server)){password='';toast('请填写有效的服务器地址和用户名');return}
  form.jellyfinBusy=true;
  const submit=form.querySelector('button[type="submit"]');
  if(submit){submit.disabled=true;submit.textContent='正在登录…'}
  const auth=++jellyfinAuthSeq;
  ++jellyfinStatusSeq;jellyfinStatusFlight=null;
  const request=jellyfinBridge('jellyfinLogin',{server,username,password});password='';
  const reply=await request;
  if(auth!==jellyfinAuthSeq)return;
  form.jellyfinBusy=false;
  if(submit){submit.disabled=false;submit.textContent='登录'}
  if(!reply?.ok){if(jellyfinCurrent(layer))toast(jellyfinText(reply?.error));return}
  if(reply.profile)jellyfinSetProfile(reply.profile);
  else{jellyfinProfileLoaded=false;await jellyfinStatus(true)}
  if(auth!==jellyfinAuthSeq||!jellyfinCurrent(layer))return;
  if(!jellyfinProfile?.configured){toast('登录状态不可用，请重试');jellyfinRefreshSettings(box,layer);return}
  toast('已连接 Jellyfin：'+(jellyfinProfile.serverName||jellyfinProfile.base||''));
  if(layer.kind==='jellyfinHome'){
   jellyfinInvalidate(layer);layer.stack=[];layer.parent=null;layer.scroll=0;
   await jellyfinLoadViews(layer);
  }else jellyfinRefreshSettings(box,layer);
 };
 const out=box.querySelector('#jellyfinSignOut');
 if(out)out.onclick=()=>jellyfinSignOut(layer);
}
function jellyfinEntryLink(){
 const ready=jellyfinProfile?.configured===true;
 const sub=ready?(jellyfinProfile.serverName||jellyfinProfile.userName||'已连接'):'连接自己的 Jellyfin 服务器';
 return act('jellyfin',`<span class="showImages">${['cosmos','charge','spring'].map(id=>`<img src="media/${id}-p.jpg" alt="">`).join('')}</span><span class="fill"><small>私人媒体库</small><strong>Jellyfin</strong></span><span class="moreMix"><span class="clip">${escapeText(sub)}</span>${icon('next',15)}</span>`,'showLink','','id="jellyfinEntry"');
}

/* ---------- 浏览：媒体库 → 文件夹 / 剧集 → 季 → 集 ---------- */
async function openJellyfinHome(){
 if(layers.length)layers.at(-1).scroll=popup.scrollTop;
 const layer={kind:'jellyfinHome',view:{kind:'views'},parent:null,title:'Jellyfin 媒体库',items:[],
  loading:true,loadingMore:false,error:'',moreError:'',scroll:0,stack:[],nextStart:0,total:null,hasMore:false,seq:0};
 layers.push(layer);jellyfinRender(layer);
 const seq=++layer.seq,auth=jellyfinAuthSeq;
 await jellyfinStatus();
 if(!jellyfinValid(layer,seq,auth))return;
 layer.loading=false;
 if(!jellyfinProfile?.configured){jellyfinRender(layer);return}
 await jellyfinLoadViews(layer);
}
function jellyfinLoadViews(layer){
 if(!jellyfinCurrent(layer))return Promise.resolve();
 layer.view={kind:'views'};layer.parent=null;layer.title='Jellyfin 媒体库';
 return jellyfinLoadPage(layer,false);
}
function jellyfinLoadItems(layer){return jellyfinLoadPage(layer,false)}
function jellyfinPagePath(layer,start){
 const user=encodeURIComponent(jellyfinProfile?.userId||'');
 if(!user)throw new Error('尚未登录 Jellyfin，请重新登录');
 const paging=`startIndex=${start}&limit=${JELLYFIN_PAGE_SIZE}`;
 if(layer.view?.kind==='views')return `UserViews?userId=${user}`;
 return `Items?userId=${user}&parentId=${encodeURIComponent(layer.parent||'')}&${paging}`+
  '&enableUserData=true&recursive=false'+
  // 年份、时长、图片标签和集号是基础字段；fields 仅传官方合法的 ItemFields 枚举。
  '&fields=Overview,ParentId'+
  '&imageTypeLimit=1&enableImageTypes=Primary,Backdrop&sortBy=SortName&sortOrder=Ascending';
}
async function jellyfinLoadPage(layer,more=false){
 if(!jellyfinCurrent(layer)||!native||!jellyfinProfile?.configured)return;
 if(more&&(layer.loading||layer.loadingMore||!layer.hasMore))return;
 // 每次浏览与播放互相失效，返回/重试/快速选库后旧响应一概不能落页。
 jellyfinInvalidate(layer);
 const seq=layer.seq,auth=jellyfinAuthSeq;
 const start=more?(layer.nextStart||0):0;
 layer.scroll=more?popup.scrollTop:layer.scroll||0;
 layer.loading=!more;layer.loadingMore=more;layer.error='';layer.moreError='';
 if(!more){layer.items=[];layer.nextStart=0;layer.total=null;layer.hasMore=false}
 jellyfinRender(layer);
 try{
  const body=await jellyfinGet(jellyfinPagePath(layer,start));
  if(!jellyfinValid(layer,seq,auth))return;
  const raw=Array.isArray(body.Items)?body.Items:[];
  const rows=raw.filter(row=>row&&typeof row.Id==='string'&&row.Id);
  const previous=more?layer.items:[],seen=new Set(previous.map(row=>row.Id));
  const added=rows.filter(row=>{if(seen.has(row.Id))return false;seen.add(row.Id);return true});
  layer.items=previous.concat(added);
  // 用原始记录数递增偏移，不能用过滤后卡片数，否则坏条目/重复记录会造成漏页。
  layer.nextStart=start+raw.length;
  const count=Number(body.TotalRecordCount);
  layer.total=body.TotalRecordCount!=null&&Number.isFinite(count)&&count>=0?Math.floor(count):null;
  layer.hasMore=layer.view?.kind!=='views'&&raw.length>0&&(layer.total!==null?layer.nextStart<layer.total:raw.length>=JELLYFIN_PAGE_SIZE);
  // 防止服务器忽略 StartIndex 时无限追加同一页。
  if(more&&!added.length&&rows.length)layer.hasMore=false;
  layer.loading=false;layer.loadingMore=false;
  // 首屏等待期间滚动过页面，也不要强行跳回顶部。
  layer.scroll=popup.scrollTop;
  jellyfinRender(layer);
 }catch(error){
  if(!jellyfinValid(layer,seq,auth))return;
  layer.loading=false;layer.loadingMore=false;
  if(more)layer.moreError=error.message||'Jellyfin 加载失败';
  else layer.error=error.message||'Jellyfin 加载失败';
  layer.scroll=popup.scrollTop;jellyfinRender(layer);
 }
}
async function jellyfinOpenFolder(layer,item){
 if(!jellyfinCurrent(layer)||!jellyfinProfile?.configured||!item?.Id)return;
 // 只接受当前列表的目录，避免过期按钮或其他数据源的 ID 发起浏览。
 const row=(layer.items||[]).find(row=>row.Id===item.Id);
 if(!row||!jellyfinIsFolder(row)){toast('暂不支持打开此类内容');return}
 layer.stack=layer.stack||[];
 layer.stack.push({view:layer.view,parent:layer.parent,title:layer.title,items:layer.items,
  scroll:popup.scrollTop,nextStart:layer.nextStart,total:layer.total,hasMore:layer.hasMore,
  error:layer.error,moreError:layer.moreError});
 layer.parent=row.Id;layer.title=row.Name||'Jellyfin';layer.view={kind:'items',item:row};
 layer.scroll=0;
 await jellyfinLoadItems(layer);
}
async function jellyfinBack(layer){
 if(!jellyfinCurrent(layer))return;
 jellyfinInvalidate(layer);
 const previous=layer.stack?.pop();
 if(!previous){popLayer();return}
 Object.assign(layer,previous,{loading:false,loadingMore:false});
 jellyfinRender(layer);
}
function jellyfinRetry(layer){
 if(!jellyfinCurrent(layer))return Promise.resolve();
 if(layer.moreError)return jellyfinMore(layer);
 return layer.view?.kind==='views'?jellyfinLoadViews(layer):jellyfinLoadItems(layer);
}
function jellyfinMore(layer){return jellyfinLoadPage(layer,true)}
function jellyfinHomeLayer(layer){
 if(!jellyfinCurrent(layer))return;
 if(!native||!jellyfinProfile?.configured){
  const message=!native?'网页预览不能连接 Jellyfin，请在 iPhone 应用中登录真实服务。':
   '连接自己的 Jellyfin 服务器，独立浏览视频媒体库、剧集与分季。播放与进度同步由原生播放器负责。';
  popup.innerHTML=`<div class="page jellyfinPage">${header('Jellyfin')}<div class="about"><p>${message}</p></div>
   ${layer.loading&&native?'<div class="hint" role="status">正在读取 Jellyfin 登录状态…</div>':''}
   <div id="jellyfinBox">${jellyfinLoginForm()}</div></div>`;
  jellyfinBindSettings($('#jellyfinBox'),layer);return;
 }
 const items=layer.items||[];
 const body=layer.loading?'<div class="empty" role="status">正在读取 Jellyfin…</div>':layer.error?
  `<div class="empty">${icon('info',24)}<b>${escapeText(layer.error)}</b>${act('jellyfinRetry','重试','pill')}</div>`:
  (items.length?`<div class="grid">${items.map(jellyfinCard).join('')}</div>`:'<div class="empty">'+icon('search',24)+'<b>这里没有可显示的内容</b><small>可切换媒体库或稍后再试</small></div>');
 const crumb=layer.stack?.length?`<p class="hint">${escapeText(layer.stack.map(row=>row.title).filter(Boolean).join(' / '))}</p>`:'';
 const back=layer.stack?.length?act('jellyfinUp',icon('back',16)+'上一级','pill'):'';
 const more=layer.loadingMore?'<p class="hint" role="status">正在加载更多…</p>':layer.moreError?
  `<p class="hint">${escapeText(layer.moreError)}</p>${act('jellyfinRetry','重试加载更多','pill')}`:
  layer.hasMore?act('jellyfinMore','加载更多','pill'):'';
 const count=!layer.loading&&!layer.error?`<p class="hint embyCount">已显示 ${items.length} 项${layer.total!==null&&layer.total!==undefined?'，共 '+layer.total+' 项':''}</p>`:'';
 popup.innerHTML=`<div class="page extLibrary embyPage jellyfinLibrary">${header('Jellyfin')}
  <div class="section-title"><h2>${escapeText(layer.title||'Jellyfin 媒体库')}</h2><small>${escapeText(jellyfinProfile.serverName||jellyfinProfile.base||'')} · ${escapeText(jellyfinProfile.userName||'已登录')}</small></div>
  ${crumb}<div class="inline">${back}${act('jellyfinSignOutPage',layer.signingOut?'正在退出…':'退出登录','pill','',''+(layer.signingOut?'disabled':''))}</div>
  <div id="jellyfinBody">${body}${count}${more}</div>
  <div class="foot"><span>Jellyfin 数据来自 ${escapeText(jellyfinProfile.base||'')}</span><span>凭据仅保存在本机</span></div></div>`;
}

/* ---------- 私有播放句柄：一次使用、五分钟有效，失败重试必须重新准备 ---------- */
async function jellyfinPlay(layer,itemId,forceTranscode=false){
 if(!jellyfinCurrent(layer)||!['jellyfinHome','jellyfinDetail'].includes(layer.kind)||!native||!jellyfinProfile?.configured||layer.signingOut)return;
 if(layer.playingId||(typeof nativeSource!=='undefined'&&nativeSource))return;
 const item=layer.kind==='jellyfinDetail'?jellyfinDetailItem(layer,itemId):(layer.items||[]).find(row=>row.Id===itemId);
 if(!item||!jellyfinIsPlayable(item)){toast('此内容暂不支持播放');return}
 const seq=layer.seq,auth=jellyfinAuthSeq,playSeq=(layer.playSeq||0)+1;
 layer.playSeq=playSeq;layer.playingId=itemId;
 toast('正在准备 Jellyfin 播放…');
 try{
  const reply=await jellyfinBridge('jellyfinPlay',forceTranscode?{itemId,forceTranscode:true}:{itemId});
  if(!jellyfinValid(layer,seq,auth)||layer.playSeq!==playSeq||layer.signingOut)return;
  if(!reply?.ok)throw new Error(jellyfinText(reply?.error));
  if(typeof reply.playbackId!=='string'||!reply.playbackId.trim())throw new Error('Jellyfin 没有返回有效的播放句柄');
  const seconds=Number(reply.resume),start=Number.isFinite(seconds)&&seconds>0?seconds:0;
  const title=typeof reply.title==='string'&&reply.title?reply.title:(item.Name||'Jellyfin');
  // 白名单组装：即使回包意外携带 url / headers / token，也一概不读、不传、不存。
  // 原生负责句柄兑换和进度回写；网页没有 jellyfinProgress 通道。
  openSource({kind:'stream',playbackId:reply.playbackId,origin:'jellyfin',session:'jellyfin:'+itemId,itemId,start,title});
 }catch(error){
  if(jellyfinValid(layer,seq,auth)&&layer.playSeq===playSeq)toast(error.message||'无法播放 Jellyfin 内容');
 }finally{if(layer.playSeq===playSeq)layer.playingId=''}
}
async function jellyfinSignOut(layer){
 if(!native||!jellyfinCurrent(layer)||layer.signingOut)return;
 layer.signingOut=true;jellyfinInvalidate(layer);
 const auth=++jellyfinAuthSeq;
 ++jellyfinStatusSeq;jellyfinStatusFlight=null;
 if(layer.kind==='jellyfinHome')jellyfinRender(layer);
 const reply=await jellyfinBridge('jellyfinLogout');
 if(auth!==jellyfinAuthSeq)return;
 layer.signingOut=false;
 if(!reply?.ok){
  if(jellyfinCurrent(layer)){
   toast('退出 Jellyfin 失败，请重试');
   if(layer.kind==='jellyfinHome'){
    layer.loading=false;layer.loadingMore=false;jellyfinRender(layer);
   }
  }
  return;
 }
 jellyfinSetProfile(null);
 // 清掉所有仍留在栈内的 Jellyfin 列表，返回也不能看到上一个账号的数据。
 for(const row of layers)if(row.kind==='jellyfinHome'){
  jellyfinInvalidate(row);row.items=[];row.stack=[];row.view={kind:'views'};row.parent=null;
  row.title='Jellyfin 媒体库';row.loading=false;row.loadingMore=false;row.error='';row.moreError='';
  row.nextStart=0;row.total=null;row.hasMore=false;row.scroll=0;
 }
 for(const row of layers)if(row.kind==='jellyfinDetail'){
  jellyfinInvalidate(row);row.items=[];row.series=null;row.parent=null;row.title='';row.loading=false;
  row.error='';row.moreError='';row.hasMore=false;row.nextStart=0;row.total=null;row.scroll=0;
 }
 if(!jellyfinCurrent(layer))return;
 toast('已退出 Jellyfin');
 jellyfinRefreshSettings($('#jellyfinBox'),layer);
}

/* ---------- 详情层（电影 / 剧集），复用 Emby 详情页样式类，动作与状态独立 ---------- */
const JELLYFIN_EP_PAGE=200,JELLYFIN_EP_GROUP=30;
function jellyfinDecode(value){try{return decodeURIComponent(String(value??''))}catch(error){return String(value??'')}}
function jellyfinDetailItem(layer,itemId){
 const rows=[...(layer.episodes?.items||[]),...(layer.items||[]),layer.series,layer.selectedEpisode].filter(Boolean);
 return rows.find(row=>row.Id===itemId)||null;
}
function jellyfinDetailLayer(layer){
 if(!jellyfinCurrent(layer))return;
 const prevRange=popup.querySelector?.('.embyRangeRow'),prevCards=popup.querySelector?.('.embyEpCards');
 const keepRange={key:prevRange?.getAttribute?.('data-emby-range-row')||'',left:Number(prevRange?.scrollLeft)||0};
 const keepCards={key:prevCards?.getAttribute?.('data-emby-cards-key')||'',left:Number(prevCards?.scrollLeft)||0};
 const item=layer.item||layer.base||{},series=layer.series||item;
 const playable=layer.selectedEpisode||(jellyfinIsPlayable(item)?item:null);
 const isSeries=['Series','Season'].includes(item?.Type);
 popup.innerHTML=`<article class="page externalPage embyDetail jellyfinDetail" aria-label="Jellyfin 详情">${jellyfinHeroMarkup(item)}<div class="embyBody">${layer.loading?'<p class="hint" role="status">正在读取 Jellyfin 详情…</p>':''}${layer.error?`<div class="embyNotice">${escapeText(layer.error)}${act('jellyfinDetailRetry','重试','pill')}</div>`:''}${jellyfinPlayRow(layer,playable)}${jellyfinPlayErrorMarkup(layer)}${jellyfinSynopsisMarkup(layer,item)}${jellyfinServerCard(layer)}${jellyfinCastMarkup(item)}${isSeries?jellyfinEpisodesSection(layer,playable):''}${!isSeries?`<details class="embyFold embyMovieMedia"><summary>媒体信息</summary>${jellyfinMediaInfoMarkup(layer,item)}</details>`:''}</div></article>`;
 jellyfinBindImages();
 const seasonSelect=popup.querySelector?.('[data-jf-season]');
 if(seasonSelect)seasonSelect.addEventListener?.('change',()=>jellyfinSelectSeason(layer,seasonSelect.value));
 const range=popup.querySelector?.('.embyRangeRow');
 if(range){if(keepRange.key&&range.getAttribute('data-emby-range-row')===keepRange.key)range.scrollLeft=keepRange.left;jellyfinReveal(range,range.querySelector('.embyRange.current'))}
 const cards=popup.querySelector?.('.embyEpCards');
 if(cards){if(keepCards.key&&cards.getAttribute('data-emby-cards-key')===keepCards.key)cards.scrollLeft=keepCards.left;jellyfinReveal(cards,cards.querySelector('.embyEpCard.current'))}
 const synopsis=popup.querySelector?.('.embySynopsisText'),more=popup.querySelector?.('.embySynopsisMore');
 if(synopsis&&more&&!layer.summaryOpen)more.hidden=!(Number(synopsis.scrollHeight)>Number(synopsis.clientHeight)+2);
 popup.onscroll=()=>{
  const art=popup.querySelector?.('.embyHeroMedia');
  if(!art){popup.onscroll=null;return}
  const y=Math.max(0,Math.min(Number(popup.scrollTop)||0,520));
  art.style.transform=`translate3d(0,${Math.min(y*.2,44).toFixed(1)}px,0)`;
 };
}
function jellyfinOpenDetail(parent,id){id=jellyfinDecode(id);
 if(!id)return;
 const layer={kind:'jellyfinDetail',id,item:null,base:null,series:null,title:'Jellyfin 详情',loading:true,error:'',
  seasons:{items:[],loading:false,error:'',loaded:false},seasonId:null,
  episodes:{items:[],total:0,group:0,hasMore:false,nextStart:0,loading:false,loadingMore:false,error:'',moreError:''},
  selectedEpisode:null,mediaInfo:null,summaryOpen:false,epViewMode:'card',playingId:'',playError:'',scroll:0,seq:0};
 layers.push(layer);jellyfinLoadDetail(layer);jellyfinRender(layer);
}
function jellyfinUserQuery(){
 const user=encodeURIComponent(jellyfinProfile?.userId||'');
 if(!user)throw new Error('尚未登录 Jellyfin，请重新登录');
 return 'userId='+user;
}
async function jellyfinLoadDetail(layer){
 if(!jellyfinCurrent(layer)||!native||!jellyfinProfile?.configured)return;
 jellyfinInvalidate(layer);
 const seq=layer.seq,auth=jellyfinAuthSeq,id=layer.id;
 layer.loading=true;layer.error='';layer.item=null;layer.series=null;layer.selectedEpisode=null;layer.mediaInfo=null;
 jellyfinRender(layer);
 try{
  const item=await jellyfinGet(`Items/${encodeURIComponent(id)}?${jellyfinUserQuery()}`);
  if(!jellyfinValid(layer,seq,auth))return;
  if(!item||item.Id!==id)throw new Error('Jellyfin 未返回该条目');
  layer.item=item;layer.series=['Series','Season'].includes(item.Type)?item:null;layer.loading=false;
  if(item.Type==='Series'){
   layer.selectedEpisode=null;
   jellyfinRender(layer);
   await jellyfinLoadSeasons(layer);
  }else if(item.Type==='Season'){
   layer.seasonId=item.Id;layer.seasons={items:[item],loading:false,error:'',loaded:true};
   layer.selectedEpisode=null;jellyfinRender(layer);
   await jellyfinLoadEpisodes(layer,false);
  }else{
   layer.mediaInfo={itemId:item.Id,loading:false,sources:jellyfinMediaSources(item),error:''};
   jellyfinRender(layer);
  }
 }catch(error){
  if(!jellyfinValid(layer,seq,auth))return;
  layer.loading=false;layer.error=error.message||'读取 Jellyfin 详情失败';
  jellyfinRender(layer);
 }
}
function jellyfinSeasonsPath(layer){
 return `Items?${jellyfinUserQuery()}&parentId=${encodeURIComponent(layer.id)}&includeItemTypes=Season&recursive=false&sortBy=IndexNumber,SortName&sortOrder=Ascending&fields=Overview&enableUserData=true&limit=100`;
}
async function jellyfinLoadSeasons(layer){
 const seasons=layer.seasons;if(!jellyfinCurrent(layer)||!layer.series)return;
 const seq=layer.seq,auth=jellyfinAuthSeq;
 seasons.loading=true;seasons.error='';jellyfinRender(layer);
 try{
  const body=await jellyfinGet(jellyfinSeasonsPath(layer));
  if(!jellyfinValid(layer,seq,auth))return;
  seasons.items=(Array.isArray(body.Items)?body.Items:[]).filter(row=>row&&typeof row.Id==='string'&&row.Id)
   .sort((a,b)=>(Number(a.IndexNumber)||0)-(Number(b.IndexNumber)||0));
  seasons.loaded=true;seasons.loading=false;
  if(seasons.items.length){
   const first=seasons.items[0];layer.seasonId=first.Id;
   jellyfinRender(layer);
   await jellyfinLoadEpisodes(layer,false);
  }else{
   // 没有分季信息的剧集：尝试按剧集直属单集读取（不递归）。
   layer.seasonId=null;jellyfinRender(layer);
   await jellyfinLoadEpisodes(layer,false);
  }
 }catch(error){
  if(!jellyfinValid(layer,seq,auth))return;
  seasons.loading=false;seasons.error=error.message||'读取季列表失败';jellyfinRender(layer);
 }
}
function jellyfinEpisodesPath(layer,start){
 const parent=layer.seasonId||layer.id;
 return `Items?${jellyfinUserQuery()}&parentId=${encodeURIComponent(parent)}&includeItemTypes=Episode&recursive=false&sortBy=ParentIndexNumber,IndexNumber&sortOrder=Ascending&fields=Overview&enableUserData=true&startIndex=${start}&limit=${JELLYFIN_EP_PAGE}`;
}
async function jellyfinLoadEpisodes(layer,more=false){
 const eps=layer.episodes;if(!jellyfinCurrent(layer)||!layer.series)return;
 if(more&&(eps.loading||eps.loadingMore||!eps.hasMore))return;
 const seq=layer.seq,auth=jellyfinAuthSeq,start=more?(eps.nextStart||0):0;
 eps.loading=!more;eps.loadingMore=more;eps.error='';eps.moreError='';
 if(!more){eps.items=[];eps.total=0;eps.group=0;eps.nextStart=0;eps.hasMore=false}
 jellyfinRender(layer);
 try{
  const body=await jellyfinGet(jellyfinEpisodesPath(layer,start));
  if(!jellyfinValid(layer,seq,auth))return;
  const raw=Array.isArray(body.Items)?body.Items:[];
  const rows=raw.filter(row=>row&&typeof row.Id==='string'&&row.Id);
  const previous=more?eps.items:[],seen=new Set(previous.map(row=>row.Id));
  eps.items=previous.concat(rows.filter(row=>{if(seen.has(row.Id))return false;seen.add(row.Id);return true}));
  eps.nextStart=start+raw.length;
  const count=Number(body.TotalRecordCount);
  eps.total=body.TotalRecordCount!=null&&Number.isFinite(count)&&count>=0?Math.floor(count):eps.items.length;
  eps.hasMore=raw.length>0&&(body.TotalRecordCount!=null?eps.nextStart<eps.total:raw.length>=JELLYFIN_EP_PAGE);
  if(more&&!rows.length)eps.hasMore=false;
  eps.loading=false;eps.loadingMore=false;
  // 当前集：优先用户上次观看且未看完的一集，其次第一集未看，否则第一集。
  if(!more&&!layer.selectedEpisode){
   const picked=rows.find(row=>jellyfinResumeSeconds(row)>0&&!row.UserData?.Played)||rows.find(row=>!row.UserData?.Played)||rows[0]||null;
   if(picked)layer.selectedEpisode=picked;
  }
  jellyfinRender(layer);
 }catch(error){
  if(!jellyfinValid(layer,seq,auth))return;
  eps.loading=false;eps.loadingMore=false;
  if(more)eps.moreError=error.message||'Jellyfin 加载失败';
  else eps.error=error.message||'Jellyfin 加载失败';
  jellyfinRender(layer);
 }
}
function jellyfinSelectSeason(layer,id){id=jellyfinDecode(id);
 if(!layer.seasons?.items.some(row=>row.Id===id)||layer.seasonId===id)return;
 jellyfinInvalidate(layer);
 layer.seasonId=id;layer.selectedEpisode=null;layer.mediaInfo=null;layer.episodes.group=0;layer.scroll=popup.scrollTop;
 jellyfinRender(layer);
 jellyfinLoadEpisodes(layer,false);
}
function jellyfinSelectEpisode(layer,id){id=jellyfinDecode(id);
 const item=jellyfinDetailItem(layer,id);if(!item||item.Type!=='Episode')return;
 if(!jellyfinCurrent(layer))return;
 layer.selectSeq=(layer.selectSeq||0)+1;layer.playSeq=(layer.playSeq||0)+1;layer.playingId='';layer.playError=null;
 layer.selectedEpisode=item;layer.scroll=popup.scrollTop;jellyfinRender(layer);
 jellyfinLoadMediaInfo(layer,item);
}
async function jellyfinJumpRange(layer,group){
 const eps=layer.episodes;if(!eps||!jellyfinCurrent(layer))return;
 const total=Number(eps.total)>0?eps.total:eps.items.length;
 const groups=Math.max(1,Math.ceil(total/JELLYFIN_EP_PAGE));
 group=Math.min(Math.max(0,Number(group)||0),groups-1);
 eps.group=group;eps.pendingGroup=group;layer.scroll=popup.scrollTop;jellyfinRender(layer);
 let guard=0;
 while((eps.items||[]).length<(group+1)*JELLYFIN_EP_PAGE&&eps.hasMore&&!eps.moreError&&guard++<10&&jellyfinCurrent(layer)){
  await jellyfinLoadEpisodes(layer,true);
 }
 eps.pendingGroup=null;
 const loaded=Math.max(1,Math.ceil((eps.items||[]).length/JELLYFIN_EP_PAGE));
 eps.group=Math.min(group,loaded-1);layer.scroll=popup.scrollTop;jellyfinRender(layer);
}
function jellyfinSetEpisodeView(layer,mode){
 if(!jellyfinCurrent(layer))return;
 layer.epViewMode=mode==='grid'?'grid':'card';layer.scroll=popup.scrollTop;jellyfinRender(layer);
}
function jellyfinToggleSummary(layer){layer.summaryOpen=!layer.summaryOpen;layer.scroll=popup.scrollTop;jellyfinRender(layer)}
function jellyfinDetailRetry(layer){layer.item?jellyfinLoadSeasons(layer):jellyfinLoadDetail(layer)}
function jellyfinEpisodesMore(layer){return jellyfinLoadEpisodes(layer,true)}
function jellyfinEpisodesRetry(layer){return jellyfinLoadEpisodes(layer,false)}
function jellyfinSeasonsRetry(layer){return jellyfinLoadSeasons(layer)}
function jellyfinBackToLibrary(){
 const layer=layers.at(-1);if(layer?.kind==='jellyfinDetail'){jellyfinInvalidate(layer);popLayer()}
}
function jellyfinReveal(wrap,el){
 if(!wrap||!el||!wrap.clientWidth)return;
 const left=el.offsetLeft,right=left+el.offsetWidth,view=wrap.scrollLeft,edge=wrap.clientWidth;
 if(left<view+8)wrap.scrollLeft=Math.max(0,left-8);
 else if(right>view+edge-8)wrap.scrollLeft=Math.min(wrap.scrollWidth-edge,right-edge+8);
}
function jellyfinBindImages(){
 const imgs=popup.querySelectorAll?.('img.embyBackdrop,img.embyEpThumb');
 if(imgs)for(const img of imgs)img.addEventListener?.('error',()=>{img.hidden=true},{once:true});
}
/* ---- 详情页各区块（复用 embyDetail 的 CSS 类） ---- */
function jellyfinTypeName(type){
 return {Movie:'电影',Series:'剧集',Season:'季',Episode:'集',BoxSet:'合集'}[type]||'';
}
function jellyfinHeroMarkup(item){
 const backdrop=jellyfinImage(item,'Backdrop',1280);
 const poster=jellyfinImage(item,'Primary',300);
 const kicker=[jellyfinTypeName(item?.Type),jellyfinYear(item),Array.isArray(item?.Genres)?item.Genres[0]:''].filter(Boolean).join(' · ');
 const meta=[];
 if(jellyfinYear(item))meta.push(jellyfinYear(item));
 const runtime=jellyfinRuntime(item);if(runtime)meta.push(runtime+' 分钟');
 if(item?.OfficialRating)meta.push(String(item.OfficialRating));
 const rating=Number(item?.CommunityRating);if(Number.isFinite(rating)&&rating>0)meta.push(rating.toFixed(1));
 if(item?.Type==='Series'&&Number(item?.RecursiveItemCount)>0)meta.push('共 '+item.RecursiveItemCount+' 集');
 return `<header class="embyHero${backdrop?'':' noBackdrop'}"><div class="embyHeroMedia" aria-hidden="true">${poster?`<span class="embyHeroBlur" style="background-image:url('${escapeText(poster)}')"></span>`:''}${backdrop?`<img class="embyBackdrop" src="${escapeText(backdrop)}" alt="" decoding="async">`:''}</div><div class="embyHeroShade" aria-hidden="true"></div><div class="embyHeroTop"><button data-act="back" class="round" aria-label="返回">${icon('back',21)}</button></div><div class="embyHeroCopy">${kicker?`<p class="embyHeroKicker">${escapeText(kicker)}</p>`:''}<h1 class="embyHeroName">${escapeText(item?.Name||'未命名')}</h1>${meta.length?`<div class="meta embyHeroMeta">${meta.map(x=>`<span>${escapeText(x)}</span>`).join('')}</div>`:''}</div></header>`;
}
function jellyfinSynopsisMarkup(layer,item){
 const text=String(item?.Overview||'').replace(/\s+/g,' ').trim();
 if(!text)return '<section class="embySynopsis"><p class="copy embySynopsisText hint">Jellyfin 暂未提供简介</p></section>';
 const open=!!layer.summaryOpen;
 return `<section class="embySynopsis${open?' open':''}"><p class="copy embySynopsisText">${escapeText(text)}</p>${act('jellyfinSummary',open?'收起':'展开','embySynopsisMore','',`aria-expanded="${open}"`)}</section>`;
}
function jellyfinPlayRow(layer,playable){
 const quality=jellyfinQualityBadges(layer);
 const html=quality.length?`<div class="embyQuality">${quality.map(b=>`<span class="embyQualityBadge" title="${escapeText(b.title||b.text)}">${escapeText(b.text)}</span>`).join('')}</div>`:'';
 if(!playable)return `<div class="embyPlayRow"><button class="embyPlayBtn" disabled><span class="embyPlayLabel">${icon('play',15)}播放</span></button>${html}</div>`;
 const progress=jellyfinEpisodeProgress(playable);
 const episode=playable.Type==='Episode'&&Number.isFinite(Number(playable.IndexNumber))?Number(playable.IndexNumber):0;
 const resume=progress>0;
 const text=layer.playingId?'正在准备…':(resume?'继续播放':'播放')+(episode?' 第 '+episode+' 集':'');
 return `<div class="embyPlayRow">${act('jellyfinDetailPlay:'+encodeURIComponent(playable.Id),`<span class="embyPlayLabel">${icon('play',15)}${escapeText(text)}</span>${progress>0?`<span class="embyPlayBar" aria-hidden="true"><b style="width:${progress.toFixed(1)}%"></b></span>`:''}`,'embyPlayBtn','',layer.playingId?'disabled':'')}${html}</div>`;
}
function jellyfinPlayErrorMarkup(layer){
 const text=typeof layer?.playError==='string'?layer.playError:'';
 return text?`<div class="embyNotice embyPlayError" role="alert">${escapeText(text)}</div>`:'';
}
function jellyfinEpisodeProgress(item){
 const user=item?.UserData||{},pct=Number(user.PlayedPercentage);
 if(Number.isFinite(pct)&&pct>0)return Math.max(0,Math.min(100,pct));
 const ticks=Number(user.PlaybackPositionTicks),total=Number(item?.RunTimeTicks);
 if(Number.isFinite(ticks)&&ticks>0&&Number.isFinite(total)&&total>0)return Math.max(0,Math.min(100,ticks/total*100));
 return 0;
}
function jellyfinCastMarkup(item){
 const people=(Array.isArray(item?.People)?item.People:[]).filter(p=>p&&String(p.Type).toLowerCase()==='actor'&&String(p.Name||'').trim()).slice(0,24);
 if(!people.length)return '';
 const cards=people.map(p=>{
  const name=String(p.Name).trim(),tag=p.PrimaryImageTag,face=tag?jellyfinImage({Id:p.Id,ImageTags:{Primary:tag}},'Primary',160):'';
  return `<div class="embyCastCard">${face?`<img class="embyCastFace" src="${escapeText(face)}" alt="${escapeText(name)}" loading="lazy" decoding="async">`:`<span class="embyCastFace embyCastInitial" aria-hidden="true">${escapeText(name.slice(0,1))}</span>`}<b>${escapeText(name)}</b>${p.Role?`<small>${escapeText(p.Role)}</small>`:''}</div>`;
 }).join('');
 return `<section class="embyCastSection"><div class="section-title"><h2>演员</h2></div><div class="embyCast">${cards}</div></section>`;
}
function jellyfinMediaText(v){return typeof v==='string'?v.trim():Number.isFinite(v)?String(v):''}
function jellyfinMediaRate(v){const n=Number(v);return Number.isFinite(n)&&n>0?(n>=1000000?(n/1000000).toFixed(1)+' Mbps':Math.round(n/1000)+' kbps'):''}
function jellyfinMediaSize(v){const n=Number(v);if(!Number.isFinite(n)||n<=0)return '';return n>=1024**3?(n/1024**3).toFixed(2)+' GB':(n/1024**2).toFixed(0)+' MB'}
function jellyfinMediaSources(data){
 const rows=Array.isArray(data?.MediaSources)?data.MediaSources.filter(x=>x&&typeof x==='object'):[];
 if(!rows.length&&Array.isArray(data?.MediaStreams))rows.push({Container:data.Container,Size:data.Size,Bitrate:data.Bitrate,MediaStreams:data.MediaStreams});
 return rows.slice(0,8).map(source=>({...source,MediaStreams:Array.isArray(source.MediaStreams)?source.MediaStreams:Array.isArray(data?.MediaStreams)?data.MediaStreams:[]}));
}
function jellyfinTrackMarkup(stream,type){
 const codec=jellyfinMediaText(stream.Codec)||'未知编码',title=jellyfinMediaText(stream.DisplayTitle||stream.Title),props=[];
 if(type==='Video'){
  const w=Number(stream.Width),h=Number(stream.Height);if(w>0&&h>0)props.push(w+' × '+h);
  if(stream.Profile)props.push(jellyfinMediaText(stream.Profile));
  if(Number(stream.BitDepth)>0)props.push(Number(stream.BitDepth)+' bit');
  if(stream.PixelFormat)props.push(jellyfinMediaText(stream.PixelFormat));
  const fps=Number(stream.RealFrameRate||stream.AverageFrameRate);if(Number.isFinite(fps)&&fps>0)props.push(fps.toFixed(3).replace(/0+$/,'').replace(/\.$/,'')+' fps');
  if(stream.VideoRange)props.push(jellyfinMediaText(stream.VideoRange));
 }else if(type==='Audio'){
  if(Number(stream.Channels)>0)props.push(Number(stream.Channels)+' 声道');
  if(stream.ChannelLayout)props.push(jellyfinMediaText(stream.ChannelLayout));
  if(Number(stream.SampleRate)>0)props.push(Math.round(Number(stream.SampleRate)/1000)+' kHz');
  const rate=jellyfinMediaRate(stream.BitRate);if(rate)props.push(rate);
 }else{
  if(stream.IsForced)props.push('强制');if(stream.IsExternal)props.push('外挂');
 }
 if(type!=='Video'&&stream.Language&&!props.includes(jellyfinMediaText(stream.Language)))props.push(jellyfinMediaText(stream.Language));
 const badges=[stream.IsDefault?'默认':'',stream.IsForced?'强制':''].filter(Boolean).map(x=>`<i>${escapeText(x)}</i>`).join('');
 return `<div class="embyMediaTrack"><b>${escapeText(type==='Video'?'视频':type==='Audio'?'音频':'字幕')} · ${escapeText(title||codec)}${badges}</b>${props.length?`<small>${props.map(escapeText).join(' · ')}</small>`:''}</div>`;
}
function jellyfinMediaInfoMarkup(layer,item){
 if(!item?.Id)return '';
 const state=layer.mediaInfo,heading=item.Type==='Episode'?`第 ${item.IndexNumber??''} 集媒体信息`:'媒体信息';
 if(!state||state.itemId!==item.Id||state.loading)return `<section class="embyMediaInfo"><div class="section-title"><h2>${escapeText(heading)}</h2></div><p class="hint" role="status">正在读取媒体信息…</p></section>`;
 if(state.error)return `<section class="embyMediaInfo"><div class="section-title"><h2>${escapeText(heading)}</h2></div><div class="embyNotice">${escapeText(state.error)}${act('jellyfinMediaRetry','重试','pill')}</div></section>`;
 if(!state.sources?.length)return `<section class="embyMediaInfo"><div class="section-title"><h2>${escapeText(heading)}</h2></div><p class="hint">Jellyfin 未返回媒体源或轨道信息</p></section>`;
 const cards=state.sources.map((source,index)=>{
  const streams=Array.isArray(source.MediaStreams)?source.MediaStreams:[];
  const videos=streams.filter(x=>String(x?.Type||'').toLowerCase()==='video'),audios=streams.filter(x=>String(x?.Type||'').toLowerCase()==='audio'),subs=streams.filter(x=>String(x?.Type||'').toLowerCase()==='subtitle');
  const container=jellyfinMediaText(source.Container).toUpperCase()||'未知容器',size=jellyfinMediaSize(source.Size),rate=jellyfinMediaRate(source.Bitrate);
  return `<div class="embyMediaSource"><b>媒体源 ${index+1} · ${escapeText(container)}</b>${size||rate?`<small>${[size,rate].filter(Boolean).map(escapeText).join(' · ')}</small>`:''}${videos.length?videos.map(x=>jellyfinTrackMarkup(x,'Video')).join(''):'<div class="embyMediaTrack"><b>未返回视频轨</b></div>'}${audios.map(x=>jellyfinTrackMarkup(x,'Audio')).join('')}${subs.map(x=>jellyfinTrackMarkup(x,'Subtitle')).join('')}${!audios.length?'<small>未返回音频轨信息</small>':''}</div>`;
 }).join('');
 return `<section class="embyMediaInfo"><div class="section-title"><h2>${escapeText(heading)}</h2></div>${cards}<p class="hint">信息来自 Jellyfin；未显示文件路径、令牌或播放地址。</p></section>`;
}
async function jellyfinLoadMediaInfo(layer,item,force=false){
 if(!jellyfinCurrent(layer)||!item?.Id||!native||!jellyfinProfile?.configured)return;
 const current=layer.mediaInfo;
 if(!force&&current?.itemId===item.Id&&(current.loading||Array.isArray(current.sources)))return;
 const request=layer.mediaInfoSeq=(layer.mediaInfoSeq||0)+1,seq=layer.seq||0,auth=jellyfinAuthSeq,id=item.Id;
 layer.mediaInfo={itemId:id,loading:true,sources:[],error:''};layer.scroll=popup.scrollTop;if(jellyfinCurrent(layer))showLayer();
 try{
  const data=await jellyfinGet(`Items/${encodeURIComponent(id)}?${jellyfinUserQuery()}`);
  if(!jellyfinValid(layer,seq,auth)||request!==layer.mediaInfoSeq||layer.selectedEpisode?.Id!==id)return;
  layer.mediaInfo={itemId:id,loading:false,sources:jellyfinMediaSources(data),error:''};
 }catch(error){
  if(!jellyfinValid(layer,seq,auth)||request!==layer.mediaInfoSeq||layer.selectedEpisode?.Id!==id)return;
  layer.mediaInfo={itemId:id,loading:false,sources:[],error:error.message||'读取媒体信息失败'};
 }
 layer.scroll=popup.scrollTop;if(jellyfinCurrent(layer))showLayer();
}
function jellyfinMediaRetry(layer){const item=layer.selectedEpisode||(jellyfinIsPlayable(layer.item)?layer.item:null);if(item)return jellyfinLoadMediaInfo(layer,item,true)}
function jellyfinQualityBadges(layer){
 const info=layer?.mediaInfo,active=layer?.selectedEpisode||(jellyfinIsPlayable(layer?.item)?layer.item:null);
 if(!info||!active||info.itemId!==active.Id)return [];
 const streams=Array.isArray(info.sources?.[0]?.MediaStreams)?info.sources[0].MediaStreams:[];
 const video=streams.find(s=>String(s?.Type||'').toLowerCase()==='video');if(!video)return [];
 const badges=[],w=Number(video.Width),h=Number(video.Height),size=w>0&&h>0?`${w}×${h}`:'';
 if(w>=3700||h>=2000)badges.push({text:'4K',title:size||'4K'});
 else if(h>=1000)badges.push({text:'1080P',title:size||'1080P'});
 else if(h>=700)badges.push({text:'720P',title:size||'720P'});
 else if(h>0)badges.push({text:h+'P',title:size||h+'P'});
 const range=[video.VideoRangeType,video.VideoRange,video.Profile].filter(Boolean).join(' ');
 if(/dolby|dovi|(^|\W)dv(\W|$)/i.test(range))badges.push({text:'DV',title:range});
 else if(/hdr|hlg/i.test(range))badges.push({text:'HDR',title:range});
 const codec=String(video.Codec||'').toLowerCase();
 const codecName={hevc:'HEVC',h265:'HEVC',av1:'AV1',h264:'H.264',avc:'H.264',vp9:'VP9'}[codec];
 if(codecName)badges.push({text:codecName,title:video.DisplayTitle||video.Codec||''});
 return badges.slice(0,3);
}
function jellyfinMediaSummary(layer){
 const info=layer?.mediaInfo,active=layer?.selectedEpisode||(jellyfinIsPlayable(layer?.item)?layer.item:null);
 if(!info||!active||info.itemId!==active.Id)return [];
 if(info.loading)return ['正在读取媒体信息…'];
 if(info.error)return [];
 const source=(info.sources||[])[0];if(!source)return [];
 const streams=Array.isArray(source.MediaStreams)?source.MediaStreams:[];
 const video=streams.find(s=>String(s.Type).toLowerCase()==='video'),audio=streams.find(s=>String(s.Type).toLowerCase()==='audio');
 const first=[],second=[];
 if(source.Container)first.push(String(source.Container).toUpperCase());
 if(video){const h=Number(video.Height);if(h>0)first.push(h>=2000?'4K':h+'p');if(video.Codec)first.push(String(video.Codec).toUpperCase())}
 if(audio?.Codec)second.push(String(audio.Codec).toUpperCase());
 const rate=jellyfinMediaRate(source.Bitrate),size=jellyfinMediaSize(source.Size);
 if(rate)second.push(rate);if(size)second.push(size);
 return [first.join(' · '),second.join(' · ')].filter(Boolean);
}
function jellyfinServerCard(layer){
 if(!jellyfinProfile?.configured)return '';
 const name=jellyfinProfile.serverName||'Jellyfin';
 const media=jellyfinMediaSummary(layer);
 const html=(media||[]).map((line,i)=>`<span class="embyServerMediaRow${i?' embyServerMediaSub':''}">${escapeText(line)}</span>`).join('');
 return `<section class="embyServerCard"><span class="embyServerMark" aria-hidden="true">${icon('library',15)}</span><div class="embyServerText"><b>${escapeText(name)}</b><span class="embyServerPill">已连接</span></div>${html?`<span class="embyServerMedia">${html}</span>`:''}</section>`;
}
function jellyfinEpisodesSection(layer,selected){
 const seasons=layer.seasons||{items:[]},eps=layer.episodes||{items:[]};
 if(!seasons.items.length&&seasons.loading)return `<section class="embyEpisodeSection"><div class="section-title embyEpsHead"><h2>选集</h2></div><p class="hint" role="status">正在读取分季…</p></section>`;
 if(!seasons.items.length&&seasons.error)return `<section class="embyEpisodeSection"><div class="section-title embyEpsHead"><h2>选集</h2></div><div class="embyNotice">${escapeText(seasons.error)}${act('jellyfinSeasonsRetry','重试读取季','pill')}</div></section>`;
 const total=Number(eps.total)>0?eps.total:eps.items.length,groups=Math.max(1,Math.ceil(total/JELLYFIN_EP_PAGE));
 const group=Math.min(Math.max(0,Math.floor(eps.group||0)),groups-1);eps.group=group;
 const shown=eps.items.slice(group*JELLYFIN_EP_PAGE,(group+1)*JELLYFIN_EP_PAGE);
 const ranges=groups>1?`<div class="embyRangeRow" data-emby-range-row="jellyfin-episodes" role="group" aria-label="集范围">${Array.from({length:groups},(_,i)=>{
  const from=i*JELLYFIN_EP_PAGE,to=Math.min((i+1)*JELLYFIN_EP_PAGE,total),chunk=eps.items.slice(from,from+JELLYFIN_EP_PAGE);
  const played=eps.items.length>=to&&chunk.length>0&&chunk.every(row=>row.UserData?.Played);
  return act('jellyfinRange:'+i,`${from+1}–${to}`,'embyRange'+(i===group?' current':'')+(played?' played':''),'',`aria-pressed="${i===group}"`);
 }).join('')}</div>`:'';
 const seasonPick=seasons.items.length>1?`<div class="embySeasonPick"><select class="embySeasonSelect" data-jf-season aria-label="选择季">${seasons.items.map(row=>{
  const label=row.Name||(row.IndexNumber!=null?'第 '+row.IndexNumber+' 季':'未命名季');
  return `<option value="${escapeText(row.Id)}"${row.Id===layer.seasonId?' selected':''}>${escapeText(label)}</option>`;
 }).join('')}</select></div>`:'';
 const mode=layer.epViewMode==='grid'?'grid':'card';
 const viewToggle=`<div class="embyViewToggle" role="group" aria-label="选集显示方式">${act('jellyfinEpView:grid',icon('library',16),'embyViewBtn'+(mode==='grid'?' current':''),'',`aria-pressed="${mode==='grid'}" title="网格模式"`)}${act('jellyfinEpView:card',icon('card',16),'embyViewBtn'+(mode==='card'?' current':''),'',`aria-pressed="${mode==='card'}" title="卡片模式"`)}</div>`;
 const seriesBackdrop=jellyfinImage(layer.series,'Backdrop',420)||jellyfinImage(layer.series,'Primary',420);
 const seasonRow=seasons.items.length>1?`<div class="embySeasonRow">${seasonPick}</div>`:'';
 const rows=shown.map((row,i)=>{
  const number=row.IndexNumber??(group*JELLYFIN_EP_GROUP+i+1),on=row.Id===selected?.Id;
  if(mode==='grid')return act('jellyfinEpisode:'+encodeURIComponent(row.Id),escapeText(String(number)),'embyEp'+(on?' current':''),'',`aria-pressed="${on}" aria-label="${escapeText('第 '+number+' 集 '+(row.Name||''))}" title="${escapeText(row.Name||'')}"`);
  return jellyfinEpCard(row,on,number,seriesBackdrop);
 }).join('');
 const more=eps.moreError&&!eps.loadingMore?`<div class="embyRangeHint">${escapeText(typeof eps.moreError==='string'?eps.moreError:'加载失败')}${act('jellyfinEpisodesMore','重试','embyRangeRetry')}</div>`
  :eps.loadingMore?`<div class="embyRangeHint" role="status">正在加载…</div>`
  :eps.hasMore?`<div class="embyRangeHint">${act('jellyfinEpisodesMore','加载更多集…','embyRangeRetry')}</div>`:'';
 return `<section class="embyEpisodeSection"><div class="section-title embyEpsHead"><h2>选集${total>0?`<small class="embyEpsCount">共 ${total} 集</small>`:''}</h2><div class="embyEpsTools">${seasons.items.length>1?'':seasonPick}${viewToggle}</div></div>${seasonRow}${eps.loading?`<p class="hint" role="status">正在读取分集…</p>`:''}${eps.error?`<div class="embyNotice">${escapeText(eps.error)}${act('jellyfinEpisodesRetry','重试读取分集','pill')}</div>`:''}${ranges}<div class="${mode==='grid'?'embyEpGrid':'embyEpCards'}" data-jf-cards-key="${escapeText(mode+':'+layer.seasonId+':'+group+':'+(shown[0]?.Id||'')+':'+(shown[shown.length-1]?.Id||''))}">${rows}</div>${more}${!eps.loading&&!eps.error&&!eps.items.length?'<p class="hint">暂无可显示的单集，可稍后重试。</p>':''}</section>`;
}
function jellyfinEpisodeThumb(row,seriesFallback=''){
 const image=jellyfinImage(row,'Primary',420);if(image)return `<img class="embyEpThumb" src="${escapeText(image)}" alt="" loading="lazy" decoding="async">`;
 const fallback=jellyfinImage(row,'Backdrop',420)||seriesFallback;
 if(fallback)return `<span class="embyEpThumb embyEpThumbFallback" style="background-image:url('${escapeText(fallback)}')" aria-hidden="true"></span>`;
 return `<span class="embyEpThumb embyEpThumbEmpty" aria-hidden="true">${icon('player',20)}</span>`;
}
function jellyfinEpCard(row,on,number,seriesFallback=''){
 const progress=jellyfinEpisodeProgress(row),runtime=jellyfinRuntime(row);
 const label=`<span class="embyEpShot">${jellyfinEpisodeThumb(row,seriesFallback)}${on?'<span class="embyEpNow">已选</span>':''}</span>${progress>0?`<span class="embyEpProgress" aria-hidden="true"><b style="width:${progress.toFixed(1)}%"></b></span>`:''}<span class="embyEpCardText"><b>第 ${escapeText(String(number))} 集</b><span>${escapeText(row.Name||'未命名单集')}</span></span>${runtime?`<small>${runtime} 分钟</small>`:''}`;
 return act('jellyfinEpisode:'+encodeURIComponent(row.Id),label,'embyEpCard'+(on?' current':''),'',`aria-pressed="${on}" aria-label="${escapeText('第 '+number+' 集 '+(row.Name||''))}"`);
}
