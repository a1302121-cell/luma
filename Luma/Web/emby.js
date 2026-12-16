'use strict';
// Emby 接入：登录、媒体库浏览、按集播放、进度回写。
// 令牌只存在原生侧，网页只拿数据；网页预览没有原生代理时给出明确提示。

let embyProfile=null;          // {configured,base,userName,serverName}
let embyProfileLoaded=false;

const embyErrors={
 native:'网页预览不能连接 Emby',
 '尚未登录 Emby':'请先在模块中心登录 Emby',
 'Emby 登录已失效，请重新登录':'Emby 登录已失效，请重新登录',
 storage:'无法保存 Emby 登录信息',
 argument:'参数不正确'
};
function embyText(code){
 if(!code)return 'Emby 请求失败';
 if(embyErrors[code])return embyErrors[code];
 // 原生给的中文说明直接显示，英文代码兜底；英文也带出来，方便定位问题。
 if(/[^\x00-\x7f]/.test(code))return code;
 if(/^[A-Za-z][\w ]{0,40}$/.test(code))return 'Emby 请求失败（'+code+'）';
 return 'Emby 请求失败';
}

/* ---------- 通道 ---------- */
function embyBridge(kind,extra={}){
 return moduleBridge(kind,extra).catch(()=>({ok:false,error:'execution'}));
}
async function embyStatus(force=false){
 if(!native){embyProfile={configured:false,web:true};embyProfileLoaded=true;return embyProfile}
 if(embyProfileLoaded&&!force)return embyProfile;
 const reply=await embyBridge('embyStatus');
 embyProfile=reply&&reply.ok?reply.profile:{configured:false};
 embyProfileLoaded=true;
 return embyProfile;
}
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
 if(!embyProfile?.configured||!embyProfile.base||!item?.Id)return '';
 // 只有条目真的带了这个类型的图片标签才拼地址，否则交给占位图标。
 const tag=kind==='Backdrop'
  ?(item.BackdropImageTags?.[0]||'')
  :(item.ImageTags?.[kind]||'');
 if(!tag)return '';
 const segment=kind==='Backdrop'?'Backdrop/0':kind;
 const base=embyProfile.base.replace(/\/$/,'');
 return `${base}/Items/${encodeURIComponent(item.Id)}/Images/${segment}?maxWidth=${width}&tag=${encodeURIComponent(tag)}`;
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
function embyBindSettings(box,layer){
 const form=$('#embyForm');
 if(form)form.onsubmit=e=>{
  e.preventDefault();
  const server=($('#embyServer')?.value||'').trim();
  const username=($('#embyUser')?.value||'').trim();
  const password=$('#embyPass')?.value||'';
  if(!server||!username){toast('请填写服务器地址和用户名');return}
  const submit=form.querySelector('button[type="submit"]');
  if(submit){submit.disabled=true;submit.textContent='正在登录…'}
  embyBridge('embyLogin',{server,username,password}).then(async reply=>{
   if(submit){submit.disabled=false;submit.textContent='登录'}
   if(!reply||!reply.ok){toast(embyText(reply?.error));return}
   embyProfile=null;embyProfileLoaded=false;
   await embyStatus(true);
   toast('已连接 Emby：'+(embyProfile.serverName||embyProfile.base||''));
   const host=$('#embyBox');
   if(host){host.innerHTML=embyLoginForm();embyBindSettings(host,layer)}
   const link=$('#embyEntry');
   if(link)link.outerHTML=embyEntryLink();
  }).catch(()=>{if(submit){submit.disabled=false;submit.textContent='登录'}toast('登录失败')});
 };
 const out=$('#embySignOut');
 if(out)out.onclick=()=>{
  out.disabled=true;
  embyBridge('embyLogout').then(reply=>{
   if(!reply?.ok){out.disabled=false;toast('退出失败');return}
   embyProfile=null;embyProfileLoaded=false;
   toast('已退出 Emby');
   const host=$('#embyBox');
   if(host){host.innerHTML=embyLoginForm();embyBindSettings(host,layer)}
   const link=$('#embyEntry');
   if(link)link.outerHTML=embyEntryLink();
  });
 };
}

/* ---------- 首页入口 ---------- */
function embyEntryLink(){
 const ready=embyProfile?.configured===true;
 const sub=ready?(embyProfile.serverName||embyProfile.userName||'已连接'):'连接自己的 Emby 服务器';
 return act('emby',`<span class="showImages">${['cosmos','charge','spring'].map(id=>`<img src="media/${id}-p.jpg" alt="">`).join('')}</span><span class="fill"><small>私人媒体库</small><strong>Emby</strong></span><span class="moreMix"><span class="clip">${escapeText(sub)}</span>${icon('next',15)}</span>`,'showLink');
}

/* ---------- 浏览页 ---------- */
async function openEmbyHome(){
 if(layers.length)layers.at(-1).scroll=popup.scrollTop;
 const layer={kind:'embyHome',view:null,parent:null,title:'Emby',items:[],loading:false,error:'',scroll:0,stack:[]};
 layers.push(layer);showLayer();
 await embyStatus();
 if(!embyProfile?.configured){layer.error='尚未登录 Emby';showLayer();return}
 await embyLoadViews(layer);
}
async function embyLoadViews(layer){
 layer.loading=true;layer.error='';layer.title='Emby 媒体库';showLayer();
 try{
  const user=embyUserId();
  if(!user)throw new Error('尚未登录 Emby');
  const body=await embyGet(`Users/${encodeURIComponent(user)}/Views`);
  const items=Array.isArray(body.Items)?body.Items.filter(row=>row&&row.Id):[];
  layer.items=items;layer.loading=false;layer.view={kind:'views'};
  showLayer();
 }catch(error){
  layer.loading=false;layer.error=error.message||'Emby 请求失败';showLayer();
 }
}
function embyUserId(){
 // profile 里只放展示字段，用户标识单独从 status 通道拿不到，这里用 userId 字段兜底。
 return embyProfile?.userId||embyProfile?.user?.id||embyProfile?.id||'';
}
async function embyOpenFolder(layer,item){
 layer.stack=layer.stack||[];
 layer.stack.push({view:layer.view,parent:layer.parent,title:layer.title,items:layer.items});
 layer.parent=item.Id;layer.title=item.Name||'Emby';layer.view={kind:'items',item};
 layer.items=[];layer.loading=true;layer.error='';showLayer();
 await embyLoadItems(layer);
}
async function embyBack(layer){
 layer.stack=layer.stack||[];
 const previous=layer.stack.pop();
 if(!previous){popLayer();return}
 layer.view=previous.view;layer.parent=previous.parent;layer.title=previous.title;
 layer.items=previous.items;layer.loading=false;layer.error='';
 showLayer();
 layer.scroll=previous.scroll||0;
}
async function embyLoadItems(layer){
 try{
  const user=embyUserId();
  const params=[
   `ParentId=${encodeURIComponent(layer.parent||'')}`,
   'Recursive=false',
   'Fields=Overview,ProductionYear,PremiereDate,RunTimeTicks,UserData,ImageTags,BackdropImageTags,SeriesId,SeriesName,IndexNumber,ParentIndexNumber',
   'ImageTypeLimit=1','EnableImageTypes=Primary,Backdrop',
   'SortBy=SortName','SortOrder=Ascending','Limit=200'
  ].join('&');
  const body=await embyGet(`Users/${encodeURIComponent(user)}/Items?${params}`);
  if(layers.at(-1)!==layer)return;
  const rows=Array.isArray(body.Items)?body.Items:[];
  // 剧集下的分季通常另有接口，但 Items 已经能带出 Season/Episode，这里统一按类型渲染。
  layer.items=rows.filter(row=>row&&row.Id);
  layer.loading=false;layer.error='';
  showLayer();
 }catch(error){
  if(layers.at(-1)!==layer)return;
  layer.loading=false;layer.error=error.message||'Emby 请求失败';showLayer();
 }
}
function embyHomeLayer(layer){
 const ready=embyProfile?.configured===true;
 if(!native){
  popup.innerHTML=`<div class="page">${header('Emby')}<div class="about"><p>网页预览不能连接 Emby。要在 iPhone 应用里登录自己的 Emby 服务器后使用。</p></div></div>`;
  return;
 }
 if(!ready){
  popup.innerHTML=`<div class="page">${header('Emby')}
   <div class="about"><p>连接自己的 Emby 服务器，直接浏览媒体库、按集播放，并把观看进度写回服务器。</p></div>
   <div id="embyBox">${embyLoginForm()}</div></div>`;
  embyBindSettings($('#embyBox'),layer);
  return;
 }
 const items=layer.items||[];
 const body=layer.loading?'<div class="empty" role="status">正在读取 Emby…</div>':
  layer.error?`<div class="empty">${icon('info',30)}${escapeText(layer.error)}${act('embyRetry','重试','pill')}</div>`:
  (items.length?`<div class="grid">${items.map(item=>embyCard(item)).join('')}</div>`:
   '<div class="empty">这里没有内容</div>');
 const crumb=layer.stack?.length?`<p class="hint">${escapeText(layer.stack.map(row=>row.title).filter(Boolean).join(' / '))}</p>`:'';
 const backButton=layer.stack?.length?act('embyUp',icon('back',16)+'上一级','pill'):'';
 popup.innerHTML=`<div class="page extLibrary embyPage">${header('Emby')}
  <div class="section-title"><h2>${escapeText(layer.title||'Emby')}</h2><small>${escapeText(embyProfile.serverName||embyProfile.base||'')}</small></div>
  ${crumb}
  <div class="inline">${backButton}${act('embySignOutPage','退出登录','pill')}</div>
  <div id="embyBody">${body}</div>
  <div class="foot">Emby 数据来自 ${escapeText(embyProfile.base||'')} · 令牌只保存在本机</div></div>`;
}
function embyCard(item){
 const poster=embyPoster(item);
 const year=embyYear(item);
 const runtime=embyRuntime(item);
 const resume=embyResumeSeconds(item);
 const meta=[year,runtime?runtime+' 分钟':'',resume?'继续 '+time(resume):''].filter(Boolean).join(' · ');
 const act_=embyIsPlayable(item)?`embyPlay:${item.Id}`:`embyItem:${item.Id}`;
 return act(act_,`<div class="poster">${poster?`<img src="${escapeText(poster)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:`<span class="posterFallback">${icon(embyIsPlayable(item)?'play':'library',22)}</span>`}</div>
  <strong>${escapeText(item.Name||'未命名')}</strong><small>${escapeText(meta||item.Type||'')}</small>`,'tile embyTile');
}

/* ---------- 播放 ---------- */
// 播放地址由原生代理解析，令牌只落在播放器的请求头里，网页拿不到明文。
async function embyPlay(layer,itemId){
 const item=(layer.items||[]).find(row=>row.Id===itemId);
 toast('正在获取播放地址…');
 try{
  const reply=await embyBridge('embyPlay',{itemId});
  if(!reply||!reply.ok)throw new Error(embyText(reply?.error));
  if(!reply.url)throw new Error('Emby 没有给出可播放的地址');
  // session 用 emby: 前缀，播放器上报进度时据此识别并写回服务器。
  openSource({kind:'stream',url:reply.url,start:Number(reply.resume)||0,
   headers:reply.headers||{},session:`emby:${itemId}`,origin:'emby',
   title:item?.Name||'Emby'});
 }catch(error){
  toast(error.message||'无法播放');
 }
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
