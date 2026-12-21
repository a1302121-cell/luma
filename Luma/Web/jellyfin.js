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
 return playable||folder?act((playable?'jellyfinPlay:':'jellyfinItem:')+escapeText(item.Id),body,'tile embyTile'):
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
 if(!jellyfinCurrent(layer)||layer.kind!=='jellyfinHome'||!native||!jellyfinProfile?.configured||layer.signingOut)return;
 if(layer.playingId||(typeof nativeSource!=='undefined'&&nativeSource))return;
 const item=(layer.items||[]).find(row=>row.Id===itemId);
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
 if(!jellyfinCurrent(layer))return;
 toast('已退出 Jellyfin');
 jellyfinRefreshSettings($('#jellyfinBox'),layer);
}
