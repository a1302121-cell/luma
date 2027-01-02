'use strict';
// Emby 接入：登录、媒体库浏览、按集播放、进度回写。
// 令牌只存在原生侧，网页只拿数据；网页预览没有原生代理时给出明确提示。

let embyProfile=null;          // 白名单展示资料；凭据与播放地址仅由原生保管。
let embyProfileLoaded=false,embyAuthSeq=0,embyStatusSeq=0,embyStatusFlight=null;
let embyHomeMemory=null;
const EMBY_PAGE_SIZE=60,EMBY_SEASON_SIZE=24,EMBY_EPISODE_SIZE=30;
const EMBY_FIELDS='Overview,Genres,People,Studios,Taglines,ParentId,DateCreated,PremiereDate';
const EMBY_MEDIA_FIELDS='MediaSources,MediaStreams';
const EMBY_SORTS=[
 ['SortName','Ascending','标题'],['DateCreated','Descending','添加日期'],
 ['PremiereDate','Descending','发行日期'],['CommunityRating','Descending','公众评分'],
 ['CriticRating','Descending','影评人评分'],['OfficialRating','Ascending','分级'],
 ['PlayCount','Descending','播放次数'],['DatePlayed','Descending','播放日期'],['Filename','Ascending','文件名'],['Runtime','Descending','文件时长']
];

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
function embyHomeMemoryKey(profile=embyProfile){
 if(!profile?.configured||!profile.base||!profile.userId)return '';
 return `${profile.base}|${profile.userId}`;
}
// 排序按服务器、用户、库 ID 隔离。用户选择持久化，服务端初始值只在本次登录中使用。
const embySortSession=new Map();
function embySortSlot(id){
 const owner=embyHomeMemoryKey();
 return owner&&id?'luma.emby.sort.v1:'+JSON.stringify([owner,id]):'';
}
function embySavedSort(id){
 const slot=embySortSlot(id);if(!slot)return null;
 if(embySortSession.has(slot))return embySortSession.get(slot);
 try{
  const {sortBy,sortOrder}=JSON.parse(localStorage.getItem(slot)||'{}');
  if(EMBY_SORTS.some(([key])=>key===sortBy)&&['Ascending','Descending'].includes(sortOrder))return {sortBy,sortOrder};
 }catch(_){}
 return null;
}
// Emby Web 使用用户设置字典；有些版本只在浏览器内保存排序。
// 无有效偏好时按库类型回退；不写入用户手选。
const embyInitialSorts=new Map();
function embyBrowseSort(id,views=[]){
 const preferred=embySavedSort(id)||embyInitialSorts.get(embySortSlot(id));
 if(preferred)return preferred;
 const view=views.find(v=>v.Id===id);
 if(!view)return id?{sortBy:'',sortOrder:''}:{sortBy:'DateCreated',sortOrder:'Descending'};
 const movies=String(view.CollectionType||'').toLowerCase()==='movies';
 return {sortBy:movies?'PremiereDate':'DateCreated',sortOrder:'Descending'};
}
function embySortKey(value){
 if(value==='ProductionYear,PremiereDate,SortName')return 'PremiereDate';
 if(value==='IsFolder,Filename')return 'Filename';
 if(value==='SeriesDatePlayed,SortName')return 'DatePlayed';
 return EMBY_SORTS.find(([key])=>value===key||value===key+',SortName')?.[0]||'';
}
function embyInitialSort(view,prefs){
 const kind=String(view.CollectionType||'').toLowerCase();
 const prefix=view.Id+'-1',tab=kind==='tvshows'?'series':'videos';
 for(const base of [prefix+'-'+tab,prefix]){
  const sortBy=prefs[base+'-sortby'],sortOrder=prefs[base+'-sortorder'];
  if(embySortKey(sortBy)&&['Ascending','Descending'].includes(sortOrder))return {sortBy,sortOrder};
 }
 return null;
}
function embyReadInitialSorts(views){
 const owner=embyHomeMemoryKey(),auth=embyAuthSeq;
 const missing=views.filter(v=>!embyFolderOnly(v)&&!embySavedSort(v.Id)&&!embyInitialSorts.has(embySortSlot(v.Id)));
 if(!owner||!missing.length)return null;
 const user=encodeURIComponent(embyUserId());
 const current=()=>auth===embyAuthSeq&&owner===embyHomeMemoryKey();
 return (async()=>{
  // 新旧接口全库各至多一次。只读、限时，失败不影响媒体请求。
  let result=await moduleBridge('embyGet',{path:'UserSettings/'+user},1600);
  if(!current())return;
  let prefs=result.ok?result.body:null;
  if(!prefs&&result.error!=='timeout'){
   result=await moduleBridge('embyGet',{path:'DisplayPreferences/usersettings?userId='+user+'&client=emby'},1200);
   prefs=result.ok?result.body?.CustomPrefs:null;
  }
  if(!current()||!prefs||typeof prefs!=='object'||Array.isArray(prefs))return;
  for(const view of missing){
   const slot=embySortSlot(view.Id);
   if(!embySavedSort(view.Id)&&!embyInitialSorts.has(slot))embyInitialSorts.set(slot,embyInitialSort(view,prefs));
  }
 })().catch(()=>{});
}
function embySaveSort(layer){
 const {libraryId:id,sortBy,sortOrder}=layer,slot=embySortSlot(id);if(!slot)return;
 const sort={sortBy,sortOrder};embySortSession.set(slot,sort);
 try{localStorage.setItem(slot,JSON.stringify(sort))}catch(_){toast('排序仅本次有效，设备存储不可用')}
 embyRefreshSortedShelf(id);
}
function embyRefreshSortedShelf(id){
 embyHomeMemory=null;
 for(const home of layers){
  if(home.kind!=='embyHome'||home.home!==true)continue;
  const index=home.homeShelves?.findIndex(row=>row.view?.Id===id)??-1;
  if(index<0)continue;
  // 替换槽位让后台旧排序请求失效，保留其它分区、轮播和纵向位置。
  const {view}=home.homeShelves[index];
  home.homeShelves[index]={view,items:[],total:null,loading:true,pendingSort:true};
  embyIndexHome(home);
 }
}
// One short-lived shelf preview. Only display fields and two downscaled JPEGs survive restart.
const embyResumeSlot='luma.emby.resume.v1';
function embyResumePreviewClear(){try{localStorage.removeItem(embyResumeSlot)}catch(_){}}
function embyResumeCardData(item){
 const text=s=>typeof s==='string'&&s.length<=1024?s:'';
 const number=n=>Number.isFinite(n)&&n>=0?n:undefined;
 if(!text(item?.Id)||!embyIsPlayable(item)||!embyResumeSeconds(item))return null;
 return {Id:item.Id,Name:text(item.Name),Type:item.Type,SeriesName:text(item.SeriesName),SeriesId:text(item.SeriesId),SeasonId:text(item.SeasonId),
  IndexNumber:number(item.IndexNumber),ParentIndexNumber:number(item.ParentIndexNumber),RunTimeTicks:number(item.RunTimeTicks),
  UserData:{PlaybackPositionTicks:Number(item.UserData.PlaybackPositionTicks),PlayedPercentage:number(item.UserData.PlayedPercentage)},
  ImageTags:{Primary:text(item.ImageTags?.Primary)},BackdropImageTags:[text(item.BackdropImageTags?.[0])],
  SeriesPrimaryImageTag:text(item.SeriesPrimaryImageTag),ParentBackdropItemId:text(item.ParentBackdropItemId),ParentBackdropImageTags:[text(item.ParentBackdropImageTags?.[0])]};
}
function embyResumeArtKey(item){
 if(!item)return '';
 const back=item.BackdropImageTags?.[0],parent=item.ParentBackdropItemId&&item.ParentBackdropImageTags?.[0],main=item.ImageTags?.Primary;
 const tag=back||parent||main||(item.SeriesId&&item.SeriesPrimaryImageTag);
 return tag?JSON.stringify([item.Id,back?item.Id:parent?item.ParentBackdropItemId:main?item.Id:item.SeriesId,back||parent?'Backdrop':'Primary',tag]):'';
}
function embyResumePreviewRead(){
 const owner=embyHomeMemoryKey();if(!owner)return null;
 try{
  const raw=localStorage.getItem(embyResumeSlot);if(!raw)return null;
  const row=raw.length<320000&&JSON.parse(raw),age=Date.now()-row.at;
  if(row.owner===owner&&Number.isFinite(row.at)&&age>=0&&age<600000&&Array.isArray(row.cards)&&row.cards.length>0&&row.cards.length<=2){
   const cards=row.cards.map(embyResumeCardData);
   if(cards.every(Boolean))return {owner,at:row.at,cards,images:cards.map((card,i)=>{
    const src=row.images?.[i];
    return typeof src==='string'&&src.length<120000&&/^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(src)?src:'';
   })};
  }
 }catch(_){}
 embyResumePreviewClear();return null;
}
function embyResumeStore(row){
 try{localStorage.setItem(embyResumeSlot,JSON.stringify(row))}catch(_){embyResumePreviewClear()}
}
function embyResumePreviewSave(items){
 const owner=embyHomeMemoryKey(),cards=items.slice(0,2).map(embyResumeCardData).filter(Boolean);
 if(!owner||!cards.length){embyResumePreviewClear();return}
 const old=embyResumePreviewRead();
 const images=cards.map(card=>{
  const key=embyResumeArtKey(card),index=old&&key?old.cards.findIndex(c=>embyResumeArtKey(c)===key):-1;
  return index<0?'':old.images[index];
 });
 embyResumeStore({owner,at:Date.now(),cards,images});
}
function embyResumeImageSlot(img,choice){
 const action=img.closest('button.embyTile')?.dataset.act;
 if(!action?.startsWith('embyItem:')||!choice?.tag)return null;
 const row=embyResumePreviewRead();if(!row)return null;
 const key=JSON.stringify([embyActionValue(action.slice(9)),choice.item,choice.kind,choice.tag]);
 const index=row.cards.findIndex(c=>embyResumeArtKey(c)===key);
 return index<0?null:{row,index};
}
function embyResumeSaveImage(img){
 const slot=embyResumeImageSlot(img,img.dataset);if(!slot||!img.naturalWidth||!img.naturalHeight)return;
 const {row,index}=slot;if(row.images[index])return;
 try{
  const canvas=document.createElement('canvas');
  for(const width of [320,224,144]){
   const scale=Math.min(1,width/img.naturalWidth,width*1.5/img.naturalHeight);
   canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
   canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
   const src=canvas.toDataURL('image/jpeg',.75);
   if(src.startsWith('data:image/jpeg;base64,')&&src.length<120000){row.images[index]=src;embyResumeStore(row);break}
  }
 }catch(_){} // Direct cross-origin fallback can still display even when pixels are unavailable.
}
function embyResumeRequest(user){
 return embyGet(`Users/${user}/Items/Resume?`+embyQuery({...EMBY_SHELF_FIELDS,MediaTypes:'Video',Limit:10}))
  .then(body=>Array.isArray(body.Items)?embyRows(body.Items).filter(row=>embyIsPlayable(row)&&embyResumeSeconds(row)>0):null)
  .catch(()=>null);
}
function embyApplyResume(layer,items){
 if(items===null)return;
 layer.resumeItems=items;layer.resumeConfirmed=true;
 embyResumePreviewSave(items);
}

// One bounded preview, never persist request URLs or credentials.
const embyPreviewSlot='luma.emby.hero.v1';
let embyPreviewEpoch=0;
function embyPreviewClear(){
 ++embyPreviewEpoch;
 try{localStorage.removeItem(embyPreviewSlot)}catch(_){}
 popup.querySelector?.('.embyPreview')?.__drop?.();
}
function embyPreviewRead(){
 const owner=embyHomeMemoryKey();if(!owner)return null;
 try{
  const row=JSON.parse(localStorage.getItem(embyPreviewSlot));
  if(!row)return null;
  const age=Date.now()-row.at;
  const card=row.card;
  if(row.portrait===true&&card&&typeof card.Id==='string'&&card.Id&&card.Id.length<=512&&
   ['Movie','Episode','Series','MusicVideo','Video'].includes(card.Type)&&
   typeof card.Name==='string'&&card.Name&&card.Name.length<=1024&&typeof card.meta==='string'&&card.meta.length<=2048&&
   row.owner===owner&&age>=0&&age<86400000&&typeof row.src==='string'&&row.src.length<800000&&/^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(row.src)&&
   (!('tone' in row)||(Array.isArray(row.tone)&&row.tone.length===3&&row.tone.every(v=>Number.isFinite(v)&&v>=15&&v<=160))))return row;
 }catch(_){}
 embyPreviewClear();return null;
}
async function embyPreviewSave(img,owner,auth){
 const epoch=++embyPreviewEpoch;
 const valid=()=>epoch===embyPreviewEpoch&&auth===embyAuthSeq&&owner===embyHomeMemoryKey();
 try{
  // Use the slide identity, not the image provider (episodes can inherit series art).
  const card=JSON.parse(img.parentElement.dataset.heroCard);
  let source=img;
  // A direct cross-origin image cannot be exported from canvas.
  if(!img.src.startsWith('data:')){
   const {item,kind,tag}=img.dataset;
   const r=await embyBridge('embyImage',{itemId:item,imageKind:kind,tag,width:720});
   if(!valid()||!r?.ok||!r.data||!/^image\/[a-z0-9.+-]+$/i.test(r.mime))return;
   source=new Image();source.src=`data:${r.mime};base64,${r.data}`;await source.decode();
  }
  if(!valid()||!source.naturalWidth||!source.naturalHeight)return;
  const canvas=document.createElement('canvas'),scale=Math.min(1,720/source.naturalWidth,960/source.naturalHeight);
  canvas.width=Math.max(1,Math.round(source.naturalWidth*scale));canvas.height=Math.max(1,Math.round(source.naturalHeight*scale));
  canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
  const src=canvas.toDataURL('image/jpeg',.8),tone=embyHomeToneSample(source);
  if(src.length<800000&&src.startsWith('data:image/jpeg;base64,'))localStorage.setItem(embyPreviewSlot,JSON.stringify({owner,at:Date.now(),src,card,portrait:true,...(tone?{tone}:{})}));
 }catch(_){} // Storage quota / decode errors must never affect the live hero.
}
// Carry the decoded JPEG, not the old button or its click handler, across home renders.
function embyReadyPreview(layer){
 const img=popup.querySelector?.('.embyStreamPage .embyPreview.ready .embyPreviewArt');
 return img?.__previewLayer===layer&&img.__previewAuth===embyAuthSeq&&img.complete&&img.naturalWidth?img:null;
}
function embyPreviewAttach(layer,previous){
 if(layer.focusIndex||layer.previewDone||!popup.querySelector)return;
 const host=popup.querySelector('.embyHomeHeroSkeleton,.embyFocusSlide');
 if(!host?.matches||host.querySelector('.embyPreview')||host.matches('.hasFocusArt,.embyImageFailed'))return;
 const row=embyPreviewRead();if(!row)return;
 const {Id,Name,Type,meta,rating}=row.card;
 const skeleton=host.matches('.embyHomeHeroSkeleton'),action='embyItem:'+encodeURIComponent(Id);
 const original=host.dataset.act,label=host.getAttribute('aria-label'),same=original===action;
 const page=host.closest?.('.embyStreamPage');if(row.tone)embyHomeToneApply(page,row.tone);
 const reuse=previous&&previous.src===row.src&&layer.previewOwner===row.owner&&layer.previewItem?.Id===Id;
 const preview=document.createElement(skeleton?'button':'span'),art=reuse?previous:new Image();
 art.__previewLayer=layer;art.__previewAuth=embyAuthSeq;
 preview.className='embyPreview'+(same?' sameHero':'');
 if(skeleton)preview.type='button';
 art.className='embyPreviewArt';art.alt='';art.__homeBound=true;
 if(!same){
  const score=typeof rating==='string'&&/^\d{1,2}\.\d$/.test(rating)?`<b>★ ${rating}</b>`:'';
  preview.innerHTML=`<span class="embyFocusCopy"><strong>${escapeText(Name)}</strong><span>${score}${escapeText(meta)}</span></span>`;
 }
 preview.prepend(art);
 const target=skeleton?preview:host;
 let hold=null,restoreTimer,dropTimer;
 // Freeze only this cached slide. Other images and shelf requests keep loading.
 preview.__hold=()=>{
  clearTimeout(restoreTimer);clearTimeout(dropTimer);
  if(!skeleton&&host.classList.contains('hasFocusArt')){
   host.classList.remove('hasFocusArt');preview.__liveReady=true;
  }
  preview.style.transition='none';
  const token=hold={};
  return restored=>{
   if(hold!==token)return;
   if(!restored){hold=null;return}
   const resume=()=>{
    if(hold!==token||!preview.isConnected)return;
    hold=null;preview.style.transition='';
    if(row.owner!==embyHomeMemoryKey()||art.__previewAuth!==embyAuthSeq||preview.__failed){preview.__drop();return}
    if(preview.__liveReady){
     preview.__finish();host.classList.add('hasFocusArt');
     const live=host.querySelector?.('.embyFocusArt');
     if(live&&host.parentElement?.matches?.('.embyFocusRail'))embyFocusReady(host.parentElement,live);
    }
   };
   // Return the locked frame first, then use the normal preview crossfade.
   requestAnimationFrame(()=>requestAnimationFrame(resume));
  };
 };
 preview.__deferLive=()=>{if(!hold)return false;preview.__liveReady=true;return true};
 const restore=()=>{
  if(skeleton||same||preview.parentElement!==host)return;
  host.dataset.act=original;host.setAttribute('aria-label',label||'');
 };
 let upgradeArt;
 preview.__drop=()=>{
  if(hold){preview.__failed=true;return}
  clearTimeout(restoreTimer);clearTimeout(dropTimer);
  restore();if(skeleton)host.setAttribute('aria-hidden','true');preview.remove();
  if(upgradeArt){upgradeArt.width=0;upgradeArt=null}
  if(!skeleton)host.parentElement?.__focusIdle?.();
 };
 // When both images belong to this title, draw the HD pixels once above
 // the JPEG, then mask the pair. No second request, readback or RAF loop.
 const upgrade=()=>{
  if(!same||!host.clientWidth||!host.clientHeight)return;
  const live=host.querySelector('.embyFocusArt');
  if(!live?.complete||!live.naturalWidth||!live.naturalHeight||live.hidden)return;
  try{
   const copy=document.createElement('canvas');
   const scale=Math.min(window.devicePixelRatio||1,3,1280/host.clientWidth,1920/host.clientHeight);
   copy.width=Math.round(host.clientWidth*scale);copy.height=Math.round(host.clientHeight*scale);
   embyFocusDraw(copy,live);copy.className='embyPreviewUpgrade';copy.setAttribute('aria-hidden','true');
   preview.append(copy);upgradeArt=copy;
  }catch(_){} // Keep the normal preview fade if the canvas is unavailable.
 };
 preview.__finish=()=>{
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if(reduced||!preview.classList.contains('ready')){preview.__drop();return}
  host.classList.add('embyArtRetained');
  upgrade();
  if(!same&&page?.__glass&&embyHomeBackgroundMode()==='dynamic'){
   embyPreviewGlass(page,host,preview);
  }
  // ease-out crosses half opacity around 89 ms. Switch the tap target with it.
  restoreTimer=setTimeout(restore,89);dropTimer=setTimeout(preview.__drop,280);
 };
 const reveal=()=>{
  if(!preview.isConnected||host.matches('.hasFocusArt,.embyImageFailed'))return;
  if(art.__previewAuth!==embyAuthSeq||row.owner!==embyHomeMemoryKey()){preview.__drop();return}
  if(skeleton)host.removeAttribute('aria-hidden');
  layer.previewItem={Id,Name,Type};layer.previewOwner=row.owner;
  if(embyHomeBackgroundMode()==='dynamic'){
   const tone=embyPosterTonePalette(art);
   if(!row.tone)embyHomeToneApply(page,tone);
   if(page&&tone)embyGlassPaint(page,tone);
  }
  target.dataset.act=action;target.setAttribute('aria-label',Name);
  // A transient :has(.embyPreview) alone would restart the section animation on removal.
  host.closest('.embyHomeContentArrive')?.classList.remove('embyHomeContentArrive');
  preview.classList.add('ready');
 };
 art.onerror=()=>{if(!preview.isConnected)return;preview.__drop();layer.previewDone=true;if(embyPreviewRead()?.src===row.src)embyPreviewClear()};
 host.prepend(preview);
 // Do not set src again: WebKit would hide the preview until another load event.
 art.onload=reuse?null:reveal;
 if(reuse)reveal();else art.src=row.src;
}
function embyHomeMemoryRead(){
 const key=embyHomeMemoryKey();
 if(!key||!embyHomeMemory||embyHomeMemory.key!==key||Date.now()-embyHomeMemory.at>120000)return null;
 return {...embyHomeMemory,libraries:[...embyHomeMemory.libraries],homeShelves:embyHomeMemory.homeShelves.map(row=>({...row,loading:false})),
  resumeItems:[...embyHomeMemory.resumeItems],recentItems:[...(embyHomeMemory.recentItems||[])],items:[...embyHomeMemory.items]};
}
function embyHomeMemoryWrite(layer){
 const key=embyHomeMemoryKey();if(!key||!layer.homeLoadingComplete||layer.homeShelves?.some(row=>row.pendingSort))return;
 embyHomeMemory={key,at:Date.now(),libraries:[...(layer.libraries||[])],homeShelves:(layer.homeShelves||[]).map(row=>({...row,loading:false})),
  resumeConfirmed:!!layer.resumeConfirmed,resumeItems:[...(layer.resumeItems||[])],recentItems:[...(layer.recentItems||[])],items:[...(layer.items||[])],focusIndex:layer.focusIndex||0};
}
function embySetProfile(profile){
 const previousKey=embyHomeMemoryKey();
 embyProfile={configured:profile?.configured===true,base:embyBase(profile?.base),
  userId:String(profile?.userId||profile?.user?.id||profile?.id||''),
  userName:String(profile?.userName||''),serverName:String(profile?.serverName||'')};
 if(previousKey&&previousKey!==embyHomeMemoryKey()){embyInitialSorts.clear();embyHomeMemory=null;embyClearImageCaches();embyPreviewClear();embyResumePreviewClear()}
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
 embyFocusReset(layer);
 embyStopPaging(layer);
 if(layer.searchMode)embyCancelSearchTimer(layer);
 layer.seq=(layer.seq||0)+1;layer.playSeq=(layer.playSeq||0)+1;layer.playingId='';
 layer.seasonSeq=(layer.seasonSeq||0)+1;layer.episodeSeq=(layer.episodeSeq||0)+1;layer.selectSeq=(layer.selectSeq||0)+1;
 layer.mediaInfoSeq=(layer.mediaInfoSeq||0)+1;
 layer.loading=false;layer.loadingMore=false;
 for(const state of [layer.seasons,layer.episodes])if(state){state.loading=false;state.loadingMore=false;state.pendingGroup=null}
}
function embyRender(layer){
 if(embyCurrent(layer))showLayer();
 else if(typeof embyDetailFrame!=='undefined'&&embyDetailFrame?.parent===layer)layer.detailDirty=true;
}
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
 if(!embyProfile?.configured||!base||!item?.Id||!['Primary','Backdrop','Logo'].includes(kind))return '';
 let id=item.Id,tag=kind==='Backdrop'?item.BackdropImageTags?.[0]:kind==='Logo'?item.ImageTags?.Logo:item.ImageTags?.Primary;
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
// 先绑事件再指定 src；主图损坏时可以按原有标签切换至备用图。
function embyHomeImage(item,kinds,width,eager=false,css=''){
 const choices=[];
 for(const kind of kinds){
  const src=embyImage(item,kind,width);if(!src)continue;
  const tag=new URL(src).searchParams.get('tag');
  const id=kind==='Backdrop'&&!item.BackdropImageTags?.[0]?item.ParentBackdropItemId:
   kind==='Primary'&&!item.ImageTags?.Primary?item.SeriesId:item.Id;
  choices.push({src,item:id,kind,tag});
 }
 if(!choices.length)return '';
 return `<img class="${css}" data-emby-image="1" data-choices="${escapeText(JSON.stringify(choices))}" data-width="${width}" alt="" loading="${eager?'eager':'lazy'}" decoding="async" draggable="false" referrerpolicy="no-referrer">`;
}
function embyYear(item){
 const date=Number(item?.ProductionYear);
 if(Number.isInteger(date)&&date>=1000&&date<=9999)return String(date);
 // DateCreated is the library import date, not the release date.
 const match=/^([1-9]\d{3})(?=-|$)/.exec(String(item?.PremiereDate||''));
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

/* ---------- 首页背景显示偏好：本机保存，不改变 Emby 请求或播放 ---------- */
const EMBY_HOME_BACKGROUND_KEY='luma.embyHomeBackground';
function embyHomeBackgroundMode(){
 try{return localStorage.getItem(EMBY_HOME_BACKGROUND_KEY)==='dynamic'?'dynamic':'static'}catch(_){return 'static'}
}
function embyHomeBackgroundSettings(){
 const mode=embyHomeBackgroundMode();
 return `<section class="embyHomeLook" aria-labelledby="embyHomeLookTitle">
  <div><strong id="embyHomeLookTitle">Emby 背景</strong><p>同时应用于首页和详情页。动态模式随海报变色。</p></div>
  <div class="embyHomeLookOptions" role="group" aria-label="Emby 背景样式">
   <button type="button" data-emby-home-bg="static" aria-pressed="${mode==='static'}"><b>经典</b><small>原版渐变</small></button>
   <button type="button" data-emby-home-bg="dynamic" aria-pressed="${mode==='dynamic'}"><b>动态</b><small>海报色调</small></button>
  </div>
 </section>`;
}
function embyLoginForm(){
 const ready=embyProfile?.configured===true;
 const who=ready?(embyProfile.userName||'已登录'):'未登录';
 const where=ready?(embyProfile.serverName||embyProfile.base||''):'';
 return embyHomeBackgroundSettings()+`<details class="extSettings embySettings"${ready?'':' open'}>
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
 for(const button of box.querySelectorAll?.('[data-emby-home-bg]')||[])button.onclick=()=>{
  const mode=button.dataset.embyHomeBg==='dynamic'?'dynamic':'static';
  let saved=true;try{localStorage.setItem(EMBY_HOME_BACKGROUND_KEY,mode)}catch(_){saved=false}
  for(const option of box.querySelectorAll?.('[data-emby-home-bg]')||[])option.setAttribute('aria-pressed',String(option.dataset.embyHomeBg===mode));
  const page=popup.querySelector?.('.embyStreamPage'),rail=page?.querySelector('.embyFocusRail');
  if(mode==='static')embyHomeToneClear(page);
  else if(rail){
   const index=rail.__focusCurrent??0,img=embyFocusImage(rail,index,false);
   if(img)embyHomeTonePaint(rail,img);
   embyWarmGlass(rail);
  }
  const detail=popup.firstElementChild;
  if(detail?.__detailLayer)embyDetailToneSync(detail);
  if(!saved)toast('设备存储不可用，背景选项仅本次有效');
  else toast(mode==='dynamic'?'已启用海报色调背景':'已切换为经典背景');
 };
 const form=box.querySelector('#embyForm');
 if(form)form.onsubmit=async e=>{
  e.preventDefault();
  const server=(box.querySelector('#embyServer')?.value||'').trim(),username=(box.querySelector('#embyUser')?.value||'').trim();
  const field=box.querySelector('#embyPass');let password=field?.value||'';if(field)field.value='';
  if(!native||!embyCurrent(layer)||form.embyBusy){password='';return}
  if(!embyBase(server)||!username){password='';toast('请填写有效的服务器地址和用户名');return}
  form.embyBusy=true;
  const submit=form.querySelector('button[type="submit"]');if(submit){submit.disabled=true;submit.textContent='正在登录…'}
  const auth=++embyAuthSeq;++embyStatusSeq;embyStatusFlight=null;embyClearImageCaches();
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
 const auth=++embyAuthSeq;++embyStatusSeq;embyStatusFlight=null;embyClearImageCaches();
 const reply=await embyBridge('embyLogout');if(auth!==embyAuthSeq)return;
 layer.signingOut=false;
 if(!reply?.ok){if(embyCurrent(layer))toast('退出 Emby 失败，请重试');return}
 embySetProfile(null);
 for(const row of layers)if(['embyHome','embyDetail'].includes(row.kind)){
  embyInvalidate(row);row.items=[];row.stack=[];row.libraryStates=new Map();row.libraries=[];row.homeShelves=[];row.heroItems=[];row.resumeItems=[];row.recentItems=[];row.recentLoading=false;row.recentFailed=false;row.focusIndex=0;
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
function embyStartHomeSkeleton(layer){
 if(layer?.homeSkeletonTimer)clearTimeout(layer.homeSkeletonTimer);
 layer.homeSkeletonVisible=false;
 layer.homeSkeletonTimer=setTimeout(()=>{
  layer.homeSkeletonTimer=null;
  if(!embyCurrent(layer)||!layer.loading||layer.homeLoaded)return;
  layer.homeSkeletonVisible=true;layer.scroll=popup.scrollTop||0;embyRender(layer);
 },150);
}
function embyStopHomeSkeleton(layer){
 if(layer?.homeSkeletonTimer)clearTimeout(layer.homeSkeletonTimer);
 if(layer){layer.homeSkeletonTimer=null;layer.homeSkeletonVisible=false}
}
async function openEmbyHome(){
 if(layers.length)layers.at(-1).scroll=popup.scrollTop;
 const cached=embyHomeMemoryRead();
 const layer={kind:'embyHome',home:true,view:{kind:'items'},parent:'',libraryId:'',libraries:[],libraryStates:new Map(),
  title:'Emby 媒体库',browseMode:'catalog',type:'',genre:'',genreId:'',keyword:'',sortBy:'',sortOrder:'',items:cached?.items||[],recentItems:cached?.recentItems||[],loading:!cached,loadingMore:false,
  error:'',moreError:'',scroll:0,stack:[],seq:0,nextStart:0,total:null,hasMore:false,
  homeShelves:cached?.homeShelves||[],resumeItems:cached?.resumeItems||[],focusIndex:cached?.focusIndex||0,
  resumeConfirmed:!!cached?.resumeConfirmed,homeLoaded:!!cached,homeLoadingComplete:!!cached,homeSkeletonVisible:false};
 if(cached){layer.libraries=cached.libraries;layer.viewsLoaded=true}else embyStartHomeSkeleton(layer);
 layer.checkingProfile=!!native&&!embyProfileLoaded;
 layers.push(layer);embyRender(layer);
 const seq=layer.seq,auth=embyAuthSeq;
 await embyStatus();
 layer.checkingProfile=false;
 if(!embyValid(layer,seq,auth))return;
 layer.loading=!cached;
 if(!embyProfile?.configured){embyStopHomeSkeleton(layer);embyRender(layer);return}
 if(!cached){
  const preview=embyResumePreviewRead();
  if(preview){
   layer.resumeItems=preview.cards;embyIndexHome(layer);
   embyStopHomeSkeleton(layer);layer.homeSkeletonVisible=true;
  }
 }
 await embyLoadViews(layer,!!cached);
}
async function embyLoadViews(layer,preserveHome=false){
 if(!embyCurrent(layer))return;
 embyInvalidate(layer);
 const seq=layer.seq,auth=embyAuthSeq;
 layer.loading=!preserveHome;layer.error='';layer.loadingViews=true;
 if(layer.home!==false&&!preserveHome&&!layer.homeSkeletonTimer&&!layer.homeSkeletonVisible)embyStartHomeSkeleton(layer);
 embyRender(layer);
 try{
  const user=embyUserId();if(!user)throw new Error('尚未登录 Emby，请重新登录');
  // Resume is independent of Views. Once Views resolves the normal shelf loader
  // takes ownership of the same promise, including the empty and failure cases.
  const resume=layer.home!==false?embyResumeRequest(encodeURIComponent(user)):null;
  resume?.then(items=>{
   if(!embyValid(layer,seq,auth)||!layer.loadingViews||items===null)return;
   embyApplyResume(layer,items);embyIndexHome(layer);
   if(!preserveHome&&items.length){embyStopHomeSkeleton(layer);layer.homeSkeletonVisible=true}
   if(preserveHome||layer.homeSkeletonVisible)embyRender(layer);
  });
  const body=await embyListing(`Users/${encodeURIComponent(user)}/Views`);
  if(!embyValid(layer,seq,auth))return;
  layer.libraries=embyRows(body.Items);layer.loadingViews=false;
  layer.viewsLoaded=true;
  const initial=embyReadInitialSorts(layer.libraries);
  layer.initialSortFlight=initial;
  initial?.finally(()=>{if(layer.initialSortFlight===initial)layer.initialSortFlight=null});
  if(layer.home!==false)await embyLoadHomeShelves(layer,preserveHome,initial,resume);
  else{
   if(initial)await initial;
   if(!embyValid(layer,seq,auth))return;
   if(layer.libraryId)Object.assign(layer,embyBrowseSort(layer.libraryId,layer.libraries));
   layer.loading=false;await embyLoadItems(layer);
  }
 }catch(error){
  if(!embyValid(layer,seq,auth))return;
  layer.loading=false;layer.loadingViews=false;
  if(preserveHome&&layer.homeLoaded){embyStopHomeSkeleton(layer);embyRender(layer);return}
  layer.error=error.message||'Emby 请求失败';embyStopHomeSkeleton(layer);embyRender(layer);
 }
}
// 代理错误页和空响应不是空库；明确区分错误与合法的 Items:[]。
async function embyListing(path){
 const body=await embyGet(path);
 if(!Array.isArray(body?.Items))throw new Error('Emby 媒体列表响应格式异常，请重试');
 return body;
}
function embyFolderOnly(view){
 return ['music','books','photos','playlists','boxsets','audiobooks'].includes(String(view?.CollectionType||'').toLowerCase());
}
function embyRows(rows){return Array.isArray(rows)?rows.filter(row=>row&&typeof row.Id==='string'&&row.Id):[]}
function embyQuery(values){return Object.entries(values).filter(([,v])=>v!==''&&v!=null).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(String(v))).join('&')}
function embySnapshot(layer){
 const saved={};
 for(const key of ['view','parent','title','items','browseMode','type','genre','genreId','keyword','sortBy','sortOrder','genres','genreError','nextStart','total','hasMore','error','moreError'])saved[key]=layer[key];
 saved.scroll=popup.scrollTop;return saved;
}
async function embyChooseLibrary(layer,id){
 if(!embyCurrent(layer)||layer.kind!=='embyHome'||id&&!(layer.libraries||[]).some(row=>row.Id===id))return;
 if(layer.home===true)return embyOpenAll(layer,id);
 if(id===(layer.libraryId||''))return;
 layer.libraryStates??=new Map();
 if(!layer.loading&&!layer.loadingMore&&!layer.genreLoading)layer.libraryStates.set(layer.libraryId||'',{...embySnapshot(layer),stack:layer.stack});
 embyInvalidate(layer);layer.libraryId=id;
 const cached=layer.libraryStates.get(id);
 if(cached)return embyRestoreBrowse(layer,cached);
 const view=layer.libraries.find(row=>row.Id===id);
 layer.parent=id;layer.title=view?.Name||'Emby 媒体库';
 layer.view={kind:'items'};layer.browseMode=embyFolderOnly(view)?'folders':'catalog';layer.type='';layer.genre='';layer.genreId='';layer.keyword='';Object.assign(layer,embyBrowseSort(id,layer.libraries));layer.genres=[];layer.genreError='';layer.genreLoading=false;layer.stack=[];layer.scroll=0;
 return embyLoadItems(layer);
}
function embyRestoreBrowse(layer,state){
 Object.assign(layer,state,{loading:false,loadingMore:false,genreLoading:false});
 const sort=layer.libraryId?embyBrowseSort(layer.libraryId,layer.libraries):null;
 if(sort&&((layer.sortBy||'')!==sort.sortBy||(layer.sortOrder||'')!==sort.sortOrder)){
  Object.assign(layer,sort);
  if(layer.browseMode!=='genres'){layer.scroll=0;return embyLoadItems(layer)}
 }
 embyRender(layer);
 if(layer.browseMode==='genres')return embyLoadMosaics(layer);
}
function embySetMode(layer,mode){
 if(!embyCurrent(layer)||!['catalog','folders','genres'].includes(mode))return;
 if(layer.browseMode===mode&&!layer.genreId&&!layer.stack?.length)return;
 const id=layer.libraryId||'',view=layer.libraries?.find(v=>v.Id===id);
 Object.assign(layer,{browseMode:mode,parent:id,title:view?.Name||'全部媒体',stack:[],scroll:0,
  genre:'',genreId:'',genreLoading:false,genreError:'',type:'',keyword:'',view:{kind:mode==='folders'&&!id?'views':'items'}});
 return mode==='genres'?embyLoadGenres(layer):embyLoadItems(layer);
}
function embyGenreTypes(layer){
 const view=layer.libraries?.find(v=>v.Id===layer.libraryId);
 return ({movies:'Movie',tvshows:'Series'})[String(view?.CollectionType||'').toLowerCase()]||'Movie,Series';
}
async function embyLoadGenres(layer){
 if(!embyCurrent(layer))return;
 embyInvalidate(layer);const seq=layer.seq,auth=embyAuthSeq;
 Object.assign(layer,{genreLoading:true,genreError:'',genres:[],error:'',moreError:'',items:[],total:null,hasMore:false});embyRender(layer);
 try{
  const query=embyQuery({UserId:embyUserId(),ParentId:layer.libraryId||'',IncludeItemTypes:embyGenreTypes(layer),Recursive:true,SortBy:'SortName',SortOrder:'Ascending'});
  const body=await embyListing('Genres?'+query);if(!embyValid(layer,seq,auth))return;
  layer.genres=embyRows(body.Items).map(({Id,Name})=>({Id,Name}));
 }catch(error){if(!embyValid(layer,seq,auth))return;layer.genreError=error?.message||'类型读取失败'}
 layer.genreLoading=false;embyRender(layer);
 return embyLoadMosaics(layer);
}
// 只替换返回的拼贴，不重建正在滚动的列表；从子页返回后补齐未加载的卡片。
async function embyLoadMosaics(layer){
 const seq=layer.seq,auth=embyAuthSeq,rows=layer.genres||[],types=embyGenreTypes(layer);
 const current=()=>embyValid(layer,seq,auth)&&layer.browseMode==='genres';
 let cursor=0;
 async function worker(){
  while(current()&&cursor<rows.length){
   const index=cursor++,genre=rows[index];if(genre.posters)continue;
   const query=embyQuery({ParentId:layer.libraryId||'',Recursive:true,IncludeItemTypes:types,GenreIds:genre.Id,
    StartIndex:0,Limit:4,ImageTypes:'Primary',EnableImages:true,ImageTypeLimit:1,EnableImageTypes:'Primary',EnableTotalRecordCount:false});
   try{
    const body=await embyListing(`Users/${encodeURIComponent(embyUserId())}/Items?`+query);
    if(!current())return;
    genre.posters=embyRows(body.Items).slice(0,4);
    const cell=popup.querySelector?.(`[data-mosaic="${index}"]`);
    if(cell){cell.innerHTML=embyMosaic(genre);embyBindImages(cell)}
   }catch(_){/* 单张拼贴失败不影响类型入口 */}
  }
 }
 await Promise.all(Array.from({length:Math.min(4,rows.length)},worker));
}
function embyChooseGenre(layer,id,name){
 if(!embyCurrent(layer)||layer.browseMode!=='genres'||!id)return;
 layer.stack=[embySnapshot(layer)];layer.genreId=id;layer.genre=name||'';layer.browseMode='catalog';layer.scroll=0;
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

/* ---------- 首页独立全局搜索 ---------- */
const EMBY_SEARCH_TYPES=[['all','全部'],['Movie','电影'],['Series','剧集']];
const EMBY_SEARCH_HISTORY_LIMIT=8,EMBY_SEARCH_DEBOUNCE=420;
function embySearchTerm(value){return String(value??'').trim().slice(0,80).replace(/[\uD800-\uDBFF]$/,'')}
function embySearchHistoryKey(){
 const {base,userId,configured}=embyProfile||{};
 return configured&&base&&userId?'luma.emby.search.recent.v1:'+JSON.stringify([base,userId]):'';
}
function embySearchOwned(layer){return !!layer.searchOwner&&layer.searchOwner===embySearchHistoryKey()&&layer.searchAuth===embyAuthSeq}
function embySearchHistory(layer){
 if(!embySearchOwned(layer))return [];
 try{
  const rows=JSON.parse(localStorage.getItem(layer.searchOwner)||'[]');
  return Array.isArray(rows)?[...new Set(rows.filter(v=>typeof v==='string').map(embySearchTerm).filter(Boolean))].slice(0,EMBY_SEARCH_HISTORY_LIMIT):[];
 }catch(_){return []}
}
function embySearchWriteHistory(layer,rows){
 if(!embySearchOwned(layer))return;
 try{
  if(rows.length)localStorage.setItem(layer.searchOwner,JSON.stringify(rows.slice(0,EMBY_SEARCH_HISTORY_LIMIT)));
  else localStorage.removeItem(layer.searchOwner);
 }catch(_){/* local storage is optional */}
}
function embyRememberSearch(layer){
 if(!layer.keyword||!embySearchOwned(layer))return;
 const other=embySearchHistory(layer).filter(text=>text.toLowerCase()!==layer.keyword.toLowerCase());
 embySearchWriteHistory(layer,[layer.keyword,...other]);
}
// All three tabs share one ordered, deduplicated result set and paging cursor.
function embyGlobalSearchPath(layer,start,countOnly=false){
 const params={Recursive:true,IncludeItemTypes:countOnly?'Movie':'Movie,Series',SearchTerm:layer.keyword,
  StartIndex:start,Limit:countOnly?1:EMBY_PAGE_SIZE,EnableTotalRecordCount:true};
 if(!countOnly)Object.assign(params,{Fields:EMBY_FIELDS+',RecursiveItemCount',EnableUserData:true,ImageTypeLimit:1,EnableImageTypes:'Primary,Backdrop,Logo',SortBy:'SortName',SortOrder:'Ascending'});
 return `Users/${encodeURIComponent(embyUserId())}/Items?`+embyQuery(params);
}
function embySearchCounts(layer){
 const counts={all:layer.items.length,Movie:0,Series:0};
 for(const row of layer.items)counts[row.Type]++;
 if(!layer.hasMore)return counts;
 // Do not claim an unseen category is empty on the first page.
 const total=layer.total,movies=layer.movieTotal;
 if(total!=null&&movies!=null&&movies>=counts.Movie&&total-movies>=counts.Series)return {all:total,Movie:movies,Series:total-movies};
 for(const key of Object.keys(counts))counts[key]=counts[key]?counts[key]+'+':'…';
 if(total!=null)counts.all=total;
 return counts;
}
function embyGlobalSearchHistoryMarkup(layer){
 const rows=embySearchHistory(layer),editing=!!layer.historyEditing;
 if(!rows.length)return `<div class="embySearchPrompt">${icon('clock',34)}<p>暂无搜索记录</p></div>`;
 const tools=act('embySearchEdit',editing?'完成':'编辑','','',`aria-pressed="${editing}"`);
 const tags=rows.map(text=>{
  const action=(editing?'embySearchDelete:':'embySearchRecent:')+encodeURIComponent(text);
  return act(action,(editing?icon('x',14):'')+`<span>${escapeText(text)}</span>`,'embySearchHistoryItem',escapeText((editing?'删除：':'')+text));
 }).join('');
 const trash='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6h17M9 6V3h6v3M6 6l1 14a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-14M10 10v7M14 10v7"/></svg>';
 const clear=editing?act('embySearchHistoryClear',trash+'清空全部','embySearchClearAll'):'';
 return `<section class="embySearchHistory" aria-label="最近搜索"><div class="embySearchHistoryHead"><h2>最近搜索</h2><span class="embySearchHistoryCount">${rows.length}</span>${tools}</div><div class="embySearchHistoryList${editing?' editing':''}">${tags}</div>${clear}</section>`;
}
function embyGlobalSearchBody(layer){
 if(!embySearchOwned(layer))return '<div class="empty" role="status">Emby 登录已变更，请返回后重新打开搜索</div>';
 if(!layer.keyword)return embyGlobalSearchHistoryMarkup(layer);
 if(layer.searchTimer||layer.loading)return '<div class="empty loading" role="status">正在搜索…</div>';
 if(layer.error)return `<div class="empty"><p role="status">${escapeText(layer.error)}</p>${act('embySearchRetry','重试','pill')}</div>`;
 const counts=embySearchCounts(layer),all=layer.searchFilter==='all';
 const sections=EMBY_SEARCH_TYPES.slice(1).map(([type,label])=>{
  if(!all&&layer.searchFilter!==type)return '';
  const rows=layer.items.filter(row=>row.Type===type);
  if(!rows.length)return '';
  const toggle=all&&rows.length>3?act('embySearchLayout:'+type,icon('grid3',22),'embySearchLayout',label+'三列排列','aria-pressed="false" title="三列排列"'):'';
  const head=all?`<div class="embySearchSectionHead"><h2>${label}</h2><b>${counts[type]} 项</b>${toggle}</div>`:'';
  return `<section class="embySearchSection" data-search-type="${type}" aria-label="${label}">${head}<div class="${all?'embySearchRail':'embySearchGrid'}" data-search-rail="${type}">${rows.map(row=>embyCard(row,{home:true,kind:'search'})).join('')}</div></section>`;
 }).join('');
 if(sections)return sections;
 if(layer.hasMore&&counts[layer.searchFilter]!==0)return '<div class="empty" role="status">当前页没有匹配项，可继续加载</div>';
 if(layer.items.length)return '<div class="empty" role="status"><b>该分类没有搜索结果</b><span>可以切换其他分类查看结果。</span></div>';
 return '<div class="empty" role="status"><b>没有找到相关媒体</b><span>试试更短的片名，或检查输入是否有误。</span></div>';
}
function embyGlobalSearchFooter(layer){
 if(!embySearchOwned(layer)||!layer.keyword||layer.searchTimer||layer.loading||layer.error)return '';
 if(layer.hasMore&&layer.searchFilter!=='all'&&embySearchCounts(layer)[layer.searchFilter]===layer.items.filter(row=>row.Type===layer.searchFilter).length)return '';
 if(layer.loadingMore)return '<p class="hint" role="status">正在加载更多…</p>';
 if(layer.moreError)return `<p class="hint" role="status">${escapeText(layer.moreError)}</p>${act('embySearchRetry','重试加载更多','pill')}`;
 return layer.hasMore?act('embySearchMore','加载更多','pill'):'';
}
function embyGlobalSearchLayer(layer){
 // The form stays mounted during debounce, request, paging and layout changes.
 // Do not assign input.value on updates: that moves the caret and can end IME.
 let page=popup.firstElementChild;
 if(page?.__embySearchLayer!==layer){
  popup.innerHTML=`<div class="page embyPage embyCatalog embyGlobalSearch" aria-label="Emby 全局搜索"><div class="embyGlobalSearchTop">
   <div class="embyGlobalSearchLine">${act('embyGlobalCancel',icon('back',20),'embySearchBack','返回')}<form id="embyGlobalSearchForm" role="search"><div class="bar">${icon('search',19)}<input id="embyGlobalSearch" type="search" enterkeyhint="search" autocomplete="off" autocapitalize="none" maxlength="80" placeholder="搜索全部媒体库" aria-label="搜索 Emby 电影或剧集" value="${escapeText(layer.searchDraft)}">${act('embyGlobalClear',icon('x',16),'embyGlobalClear','清空输入','type="button" hidden')}</div><button type="submit" class="embySearchSubmit" tabindex="-1">搜索</button></form></div>
   <div class="embyGlobalFilters" role="group" aria-label="搜索类型" hidden>${EMBY_SEARCH_TYPES.map(([type,label])=>act('embySearchFilter:'+type,label)).join('')}</div></div>
   <div id="embyGlobalBody"></div><div class="embySearchFooter"></div>
   <dialog class="embySearchConfirm" aria-labelledby="embyConfirmTitle" aria-describedby="embyConfirmText"><h3 id="embyConfirmTitle">清空搜索记录？</h3><p id="embyConfirmText">清空后将无法恢复。</p><div><button type="button" autofocus>取消</button><button type="button">清空</button></div></dialog></div>`;
  page=popup.firstElementChild;
  page.__embySearchLayer=layer;
  page.__detailOwner=embyHomeMemoryKey();
  embyBindGlobalSearch(page,layer);
 }
 const input=page.querySelector('#embyGlobalSearch'),owned=embySearchOwned(layer);
 input.disabled=!owned;
 page.querySelector('.embyGlobalClear').hidden=!owned||!input.value;
 page.querySelector('.embyGlobalFilters').hidden=!owned||!layer.keyword;
 const counts=embySearchCounts(layer);
 const showCounts=owned&&layer.keyword&&!layer.searchTimer&&!layer.loading&&!layer.error;
 const filterButtons=page.querySelectorAll('.embyGlobalFilters button');
 EMBY_SEARCH_TYPES.forEach(([type,label],i)=>{
  const button=filterButtons[i];
  if(!button)return;
  const selected=layer.searchFilter===type;
  const text=showCounts?`${label} ${counts[type]}`:label;
  if(button.textContent!==text)button.textContent=text;
  button.setAttribute('aria-pressed',String(selected));
 });
 if(layer.searchComposing&&owned)return;
 const body=page.querySelector('#embyGlobalBody'),html=embyGlobalSearchBody(layer);
 if(body.__embySearchMarkup!==html){
  body.__embySearchMarkup=html;body.innerHTML=html;
  for(const rail of body.querySelectorAll('.embySearchRail'))embyApplySearchLayout(layer,rail);
  embyBindImages(body);
 }
 const footer=page.querySelector('.embySearchFooter'),extra=embyGlobalSearchFooter(layer);
 if(footer.__embySearchMarkup!==extra){footer.__embySearchMarkup=extra;footer.innerHTML=extra}
 if(layer.focusSearch){
  layer.focusSearch=false;
  // Synchronous focus during the home search click lets WKWebView show its keyboard.
  if(owned)input.focus({preventScroll:true});
 }
}
function embyBindGlobalSearch(page,layer){
 const input=page.querySelector('#embyGlobalSearch'),form=page.querySelector('#embyGlobalSearchForm');
 const active=()=>embyCurrent(layer)&&embySearchOwned(layer)&&popup.firstElementChild===page;
 const dialog=page.querySelector('.embySearchConfirm');
 const [cancel,confirm]=dialog.querySelectorAll('button');
 cancel.onclick=()=>dialog.close();
 confirm.onclick=()=>{
  if(!dialog.open)return;
  dialog.close();
  if(!active()||layer.keyword||!layer.historyEditing)return;
  embySearchWriteHistory(layer,[]);layer.historyEditing=false;embyRender(layer);
 };
 input.addEventListener('compositionstart',()=>{if(active()){layer.searchComposing=true;embyCancelSearchTimer(layer)}});
 input.addEventListener('compositionend',()=>{
  if(!active()||!layer.searchComposing)return;
  layer.searchComposing=false;embyGlobalSearchInput(layer,input.value);
 });
 input.oninput=e=>{
  if(!active())return;
  page.querySelector('.embyGlobalClear').hidden=!input.value;
  if(!layer.searchComposing&&!e.isComposing)embyGlobalSearchInput(layer,input.value);
 };
 input.onkeydown=e=>{
  if(e.key==='Enter'&&(layer.searchComposing||e.isComposing||e.keyCode===229))e.preventDefault();
 };
 form.onsubmit=e=>{
  e.preventDefault();if(!active()||layer.searchComposing)return;
  embyGlobalSearchSubmit(layer,input,input.value);
 };
 // A click on a search control should not dismiss the keyboard by focusing a button.
 page.onmousedown=e=>{
  const button=e.target.closest('button:not(.embyTile)');
  if(button?.dataset.act!=='embyGlobalCancel'&&button&&document.activeElement===input)e.preventDefault();
 };
}
// Switch the existing rail in place so its poster nodes and the search field survive.
function embyApplySearchLayout(layer,rail){
 const type=rail.dataset.searchRail,grid=layer.searchGrids.has(type);
 const button=rail.parentElement.querySelector('.embySearchLayout');
 rail.onscroll=null;
 rail.classList.toggle('embySearchRail',!grid);
 rail.classList.toggle('embySearchGrid',grid);
 button?.setAttribute('aria-pressed',String(grid));
 if(grid){rail.scrollLeft=0;return}
 rail.scrollLeft=layer.searchRails[type]||0;
 rail.onscroll=()=>{if(rail.isConnected&&embyCurrent(layer))layer.searchRails[type]=rail.scrollLeft};
}
function embyCaptureSearchRails(layer){
 for(const rail of popup.querySelectorAll('.embySearchRail'))layer.searchRails[rail.dataset.searchRail]=rail.scrollLeft;
}
function embyCancelSearchTimer(layer){clearTimeout(layer.searchTimer);layer.searchTimer=null}
function embyResetSearch(layer,keyword){
 embyInvalidate(layer);
 layer.searchGrids=new Set();
 Object.assign(layer,{keyword,searchFilter:'all',movieTotal:null,searchCountRequest:null,scroll:0,items:[],nextStart:0,total:null,hasMore:false,error:'',moreError:'',searchStarted:false,searchRails:{},historyEditing:false});
}
function embyGlobalSearchInput(layer,value){
 layer.searchDraft=value;
 const keyword=embySearchTerm(value);
 if(keyword!==layer.keyword)embyResetSearch(layer,keyword);
 else layer.scroll=popup.scrollTop;
 if(keyword&&!layer.searchStarted){
  embyCancelSearchTimer(layer);
  layer.searchTimer=setTimeout(()=>{
   layer.searchTimer=null;
   if(embyCurrent(layer)&&embySearchOwned(layer)&&!layer.searchComposing)void embyGlobalSearchLoad(layer);
  },EMBY_SEARCH_DEBOUNCE);
 }
 embyRender(layer);
}
function embyGlobalSearchSubmit(layer,input,value){
 layer.searchDraft=value;
 const keyword=embySearchTerm(value);
 if(keyword!==layer.keyword)embyResetSearch(layer,keyword);
 embyCancelSearchTimer(layer);
 input.blur();
 embyRememberSearch(layer);
 if(keyword&&(!layer.searchStarted||layer.error))return embyGlobalSearchLoad(layer);
 layer.scroll=popup.scrollTop;embyRender(layer);
}
async function embyGlobalSearchLoad(layer,more=false){
 if(!embyCurrent(layer)||!embySearchOwned(layer)||!layer.keyword||layer.searchComposing||layer.loading||layer.loadingMore||(more&&!layer.hasMore))return;
 embyCancelSearchTimer(layer);
 const seq=++layer.seq,auth=embyAuthSeq,start=more?layer.nextStart:0;
 const valid=()=>embyValid(layer,seq,auth)&&embySearchOwned(layer);
 layer.loading=!more;layer.loadingMore=more;layer.error='';layer.moreError='';
 layer.searchStarted=true;
 embyRender(layer);
 try{
  const body=await embyListing(embyGlobalSearchPath(layer,start));if(!valid())return;
  if(more)embyCaptureSearchRails(layer);
  embyApplyPage(layer,body,start,more,EMBY_PAGE_SIZE);
  layer.items=layer.items.filter(row=>row.Type==='Movie'||row.Type==='Series');
  // One lightweight subtotal only for truncated searches. Paging and switching
  // tabs must never alter the query, cursor or completed category totals.
  if(!more&&layer.hasMore&&layer.total!=null){
   const request=layer.searchCountRequest={};
   embyListing(embyGlobalSearchPath(layer,0,true)).then(result=>{
    const count=Number(result.TotalRecordCount);
    if(result.TotalRecordCount==null||!Number.isSafeInteger(count)||count<0||count>layer.total||
       !embyCurrent(layer)||!embySearchOwned(layer)||!layer.hasMore||layer.searchCountRequest!==request)return;
    layer.movieTotal=count;layer.scroll=popup.scrollTop;embyRender(layer);
   }).catch(()=>{/* Fall back to marked partial counts, never block search. */});
  }
 }catch(error){
  if(!valid())return;
  layer.loading=false;layer.loadingMore=false;
  layer[more?'moreError':'error']=error.message||'Emby 请求失败';
 }
 layer.scroll=popup.scrollTop;embyRender(layer);
}
// A single-use handoff, scoped to this home layer. Keep only the visible, loaded
// images. Other slides and pending requests use the regular image queue on return.
const embySearchHeroFrames=new WeakMap();
function embyKeepSearchHero(layer){
 const owner=embyHomeMemoryKey(),page=popup.querySelector?.('.embyStreamPage');
 if(!owner||page?.__detailOwner!==owner)return;
 const index=layer.focusIndex||0,slide=page.querySelector('.embyFocusRail')?.children[index];
 const ready=selector=>{
  const img=slide?.querySelector(selector);
  return img?.complete&&img.naturalWidth&&!img.hidden?img:null;
 };
 const art=slide?.classList.contains('hasFocusArt')&&ready('.embyFocusArt');
 const preview=!art&&embyReadyPreview(layer);
 if(!art&&!preview)return;
 const logo=art&&ready('.embyFocusCopy.hasLogo>.embyFocusLogo');
 // Drop all old handlers so the saved images don't retain a page or a queue.
 for(const img of [preview,art,logo])if(img){
  img.onload=img.onerror=img.__artStart=img.__artFinish=null;img.remove();
 }
 embySearchHeroFrames.set(layer,{owner,auth:embyAuthSeq,index,markup:layer.heroMarkup,art,logo,preview});
}
function embyRestoreSearchHero(layer){
 const frame=embySearchHeroFrames.get(layer);if(!frame)return;
 embySearchHeroFrames.delete(layer);
 if(frame.owner!==embyHomeMemoryKey()||frame.auth!==embyAuthSeq||frame.index!==(layer.focusIndex||0))return;
 if(frame.preview)return frame.preview;
 if(!frame.markup||frame.markup!==layer.heroMarkup)return;
 const slide=popup.querySelector('.embyFocusRail')?.children[frame.index];
 const move=(img,selector)=>{
  const target=slide?.querySelector(selector);
  if(!img||!target||!img.naturalWidth||target.dataset.choices!==img.dataset.choices)return false;
  target.replaceWith(img);return true;
 };
 if(!move(frame.art,'.embyFocusArt'))return;
 slide.classList.add('hasFocusArt','embyArtRetained');
 if(move(frame.logo,'.embyFocusLogo'))frame.logo.parentElement.classList.add('hasLogo');
}
function embyOpenGlobalSearch(layer){
 if(!embyCurrent(layer)||layer.home===false||!embyProfile?.configured)return;
 embyFocusReset(layer);
 layer.scroll=popup.scrollTop;
 embyKeepSearchHero(layer);
 const search={kind:'embyHome',home:false,searchMode:true,searchOwner:embySearchHistoryKey(),searchAuth:embyAuthSeq,searchFilter:'all',searchDraft:'',seq:0,focusSearch:true};
 embyResetSearch(search,'');layers.push(search);embyRender(search);
}
function embyGlobalSearchAction(layer,action,value){
 if(!embyCurrent(layer)||!layer?.searchMode)return;
 if(action==='embyGlobalCancel'){popLayer();return}
 if(!embySearchOwned(layer))return;
 const input=$('#embyGlobalSearch');
 layer.scroll=popup.scrollTop;
 if(action==='embyGlobalClear'){
  const composing=layer.searchComposing;
  layer.searchComposing=false;
  if(composing)input.blur();
  input.value=layer.searchDraft='';embyResetSearch(layer,'');embyRender(layer);
  input.focus({preventScroll:true});return;
 }
 if(layer.searchComposing)return;
 switch(action){
  case 'embySearchLayout':{
   if(layer.searchFilter!=='all'||(value!=='Movie'&&value!=='Series'))return;
   const rail=popup.querySelector(`[data-search-rail="${value}"]`);
   if(!rail||rail.children.length<=3)return;
   if(layer.searchGrids.has(value))layer.searchGrids.delete(value);
   else{layer.searchRails[value]=rail.scrollLeft;layer.searchGrids.add(value)}
   embyApplySearchLayout(layer,rail);
   return;
  }
  case 'embySearchFilter':
   if(!EMBY_SEARCH_TYPES.some(([type])=>type===value)||value===layer.searchFilter)return;
   embyCaptureSearchRails(layer);layer.searchFilter=value;layer.scroll=0;
   break;
  case 'embySearchMore':return embyGlobalSearchLoad(layer,true);
  case 'embySearchRetry':
   if(layer.moreError)return embyGlobalSearchLoad(layer,true);
   if(layer.error)return embyGlobalSearchLoad(layer);
   return;
  case 'embySearchEdit':if(!layer.keyword){input.blur();layer.historyEditing=!layer.historyEditing;}break;
  case 'embySearchDelete':
   if(!layer.keyword&&layer.historyEditing){
    const rows=embySearchHistory(layer).filter(term=>term!==embyActionValue(value));
    embySearchWriteHistory(layer,rows);if(!rows.length)layer.historyEditing=false;
   }
   break;
  case 'embySearchHistoryClear':
   if(!layer.keyword&&layer.historyEditing)popup.firstElementChild.querySelector('.embySearchConfirm').showModal();
   return;
  case 'embySearchRecent':{
   const text=embyActionValue(value);if(!embySearchHistory(layer).includes(text))return;
   input.value=text;return embyGlobalSearchSubmit(layer,input,text);
  }
 }
 embyRender(layer);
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
 layer.browseMode='folders';layer.keyword='';layer.type='';layer.genre='';layer.genreId='';layer.scroll=0;
 return embyLoadItems(layer);
}
async function embyBack(layer){
 if(!embyCurrent(layer))return;
 embyInvalidate(layer);
 const previous=layer.stack?.pop();
 if(!previous){popLayer();return}
 return embyRestoreBrowse(layer,previous);
}
const EMBY_SHELF_SIZE=12;
const EMBY_SHELF_FIELDS={EnableUserData:true,ImageTypeLimit:1,EnableImageTypes:'Primary,Backdrop,Logo',Fields:'DateCreated,Genres,RecursiveItemCount,Overview'};
function embyFetchShelf(view){
 const folder=embyFolderOnly(view),sort=view?embyBrowseSort(view.Id,[view]):{sortBy:'DateCreated',sortOrder:'Descending'};
 return embyListing(`Users/${encodeURIComponent(embyUserId())}/Items?`+embyQuery({...EMBY_SHELF_FIELDS,
  ParentId:view?.Id,Recursive:!folder,IncludeItemTypes:folder?'':'Movie,Series,Video,MusicVideo',StartIndex:0,
  Limit:EMBY_SHELF_SIZE,EnableTotalRecordCount:true,SortBy:sort.sortBy,SortOrder:sort.sortOrder}));
}
function embyShelfResult(view,body){
 const items=embyRows(body.Items).slice(0,EMBY_SHELF_SIZE),total=Number(body.TotalRecordCount);
 return {view,items,total:body.TotalRecordCount!=null&&Number.isSafeInteger(total)&&total>=items.length?total:null,loading:false};
}
function embyIndexHome(layer){
 const rows=layer.homeShelves.flatMap(row=>row.items||[]);
 layer.items=[...new Map([...(layer.recentItems||[]),...rows,...(layer.resumeItems||[])].map(item=>[item.Id,item])).values()];
}
// 无筛选的同一库首屏与首页查询范围相同时直接复用，不能用搜索、子目录或题材结果覆盖首页。
function embyShareFirstPage(layer,body){
 if(!layer.libraryId||layer.parent!==layer.libraryId||layer.keyword||layer.genreId||layer.type)return;
 for(const home of layers){
  if(home.home!==true||home.kind!=='embyHome')continue;
  const index=home.homeShelves?.findIndex(s=>s.pendingSort&&s.view.Id===layer.libraryId)??-1;
  if(index<0)continue;
  const {view}=home.homeShelves[index];
  if(embyFolderOnly(view)!==(layer.browseMode==='folders'))continue;
  home.homeShelves[index]=embyShelfResult(view,body);
  embyIndexHome(home);embyHomeMemoryWrite(home);
 }
}
// 快速返回或筛选中改排序：只补取缺失分区，同一槽位仅发一次。
async function embyResolveShelf(layer,index,slot){
 slot.fetching=true;
 const auth=embyAuthSeq,seq=layer.seq,owner=embyHomeMemoryKey(),view=slot.view;
 let result;
 try{result=embyShelfResult(view,await embyFetchShelf(view))}
 catch(_){result={view,items:[],total:null,loading:false,failed:true}}
 if(!layers.includes(layer)||layer.seq!==seq||auth!==embyAuthSeq||owner!==embyHomeMemoryKey()||layer.homeShelves[index]!==slot)return;
 layer.homeShelves[index]=result;embyIndexHome(layer);embyHomeMemoryWrite(layer);
 if(embyCurrent(layer))layer.scroll=popup.scrollTop||0;
 embyRender(layer);
}
// 首页以 Views 为目录，首个请求完成即呈现，其余分区按返回顺序补齐。
async function embyLoadHomeShelves(layer,preserveHome=!!layer.homeLoaded,initial=null,resumeFlight=null){
 if(!embyCurrent(layer)||!embyProfile?.configured)return;
 preserveHome=preserveHome||!!layer.homeLoaded||!!layer.homeShelves?.some(row=>row.items?.length);
 embyInvalidate(layer);
 const seq=layer.seq,auth=embyAuthSeq,user=encodeURIComponent(embyUserId());
 // 无可见分库时也只发一次全库请求，不再用空 view 创建第二份全库数据。
 const views=(layer.libraries||[]).filter(view=>String(view.CollectionType||'').toLowerCase()!=='music');
 layer.libraries=views;
 const previous=new Map((layer.homeShelves||[]).filter(row=>row.view?.Id).map(row=>[row.view.Id,row]));
 const slots=views.map(view=>{
  const old=view?.Id?previous.get(view.Id):null;
  return old&&!old.pendingSort?{...old,view,loading:true,failed:false}:{view,items:[],total:null,loading:true,failed:false};
 });
 Object.assign(layer,{home:true,loading:!preserveHome,error:'',homeShelves:slots,
  items:preserveHome?(layer.items||[]):(layer.resumeItems||[]),resumeItems:layer.resumeItems||[],
  recentItems:preserveHome?(layer.recentItems||[]):[],recentLoading:true,recentFailed:false,
  resumeLoading:true,homeLoadingComplete:false,homeRefreshing:preserveHome});
 if(!preserveHome&&!layer.homeSkeletonTimer&&!layer.homeSkeletonVisible)embyStartHomeSkeleton(layer);
 embyRender(layer);
 const current=()=>layers.includes(layer)&&layer.seq===seq&&auth===embyAuthSeq;
 const publish=()=>{
  if(!current())return;
  layer.loading=false;layer.homeSkeletonVisible=false;
  if(layer.homeSkeletonTimer){clearTimeout(layer.homeSkeletonTimer);layer.homeSkeletonTimer=null}
  embyIndexHome(layer);
  if(embyCurrent(layer))layer.scroll=popup.scrollTop||0;
  embyRender(layer);
 };
 const resume=(resumeFlight||embyResumeRequest(user)).then(items=>{
  if(!current())return;
  if(items!==layer.resumeItems)embyApplyResume(layer,items);
  layer.resumeLoading=false;publish();
 });
 async function loadRecent(){
  try{
   const body=await embyFetchShelf();
   if(!current())return;
   layer.recentItems=embyRows(body.Items);
  }catch(_){if(!current())return;layer.recentFailed=true}
  layer.recentLoading=false;publish();
 }
 let next=0;
 async function load(){
  if(initial)await initial;
  while(current()&&next<views.length){
   const index=next++,view=views[index],slot=slots[index];
   if(!slot.loading||slot.pendingSort)continue;
   let result;
   try{result=embyShelfResult(view,await embyFetchShelf(view))}
   catch(_){result={view,items:[],total:null,loading:false,failed:true}}
   if(!current()||slots[index]!==slot)continue;
   slots[index]=result;
   publish();
  }
 }
 await Promise.all([resume,loadRecent(),...Array.from({length:Math.min(4,views.length)},load)]);
 if(!current())return;
 layer.loading=false;layer.homeLoadingComplete=true;layer.homeLoaded=true;layer.homeRefreshing=false;
 layer.resumeLoading=false;layer.homeSkeletonVisible=false;embyIndexHome(layer);
 if(layer.homeSkeletonTimer){clearTimeout(layer.homeSkeletonTimer);layer.homeSkeletonTimer=null}
 if(embyCurrent(layer))layer.scroll=popup.scrollTop||0;
 embyHomeMemoryWrite(layer);embyRender(layer);
}
function embyItemsPath(layer,start){
 const user=embyUserId();if(!user)throw new Error('尚未登录 Emby，请重新登录');
 return `Users/${encodeURIComponent(user)}/Items?`+embyQuery({
  ParentId:layer.parent||'',Recursive:layer.browseMode!=='folders'||!!layer.keyword||!!layer.type,
  IncludeItemTypes:layer.type||(layer.genreId?embyGenreTypes(layer):layer.browseMode==='folders'&&!layer.keyword?'':'Movie,Series,Video,MusicVideo'),
  SearchTerm:layer.keyword||'',GenreIds:layer.genreId||'',StartIndex:start,Limit:EMBY_PAGE_SIZE,EnableTotalRecordCount:true,
  Fields:EMBY_FIELDS+',RecursiveItemCount',EnableUserData:true,ImageTypeLimit:1,EnableImageTypes:'Primary,Backdrop,Logo',
  SortBy:layer.sortBy,SortOrder:layer.sortOrder});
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
 const render=()=>{if(!more||!embyAppendPage(layer))embyRender(layer)};
 render();
 try{
  if(!more&&layer.libraryId&&!embySavedSort(layer.libraryId)){
   const flight=layers.find(h=>h.home===true&&h.libraries===layer.libraries)?.initialSortFlight;
   if(flight){
    await flight;
    if(!embyValid(layer,seq,auth))return;
    Object.assign(layer,embyBrowseSort(layer.libraryId,layer.libraries));
   }
  }
  const rootFolders=layer.browseMode==='folders'&&!layer.parent&&!layer.keyword&&!layer.type;
  const body=rootFolders?{Items:layer.libraries||[],TotalRecordCount:(layer.libraries||[]).length}:await embyListing(embyItemsPath(layer,start));
  if(!embyValid(layer,seq,auth))return;
  embyApplyPage(layer,body,start,more,EMBY_PAGE_SIZE);
  if(!more&&layer.home===false)embyShareFirstPage(layer,body);
  if(rootFolders)layer.hasMore=false;
  layer.scroll=popup.scrollTop;render();
 }catch(error){
  if(!embyValid(layer,seq,auth))return;
  layer.loading=false;layer.loadingMore=false;
  layer[more?'moreError':'error']=error.message||'Emby 请求失败';layer.scroll=popup.scrollTop;render();
 }
}
function embyMore(layer){return embyLoadPage(layer,true)}
function embyRetry(layer){
 if(!embyCurrent(layer))return;
 if(layer.kind==='embyDetail')return embyLoadDetail(layer);
 if(layer.home===false&&layer.browseMode==='genres')return embyLoadGenres(layer);
 if(layer.home===true&&layer.viewsLoaded)return embyLoadHomeShelves(layer);
 return layer.moreError?embyMore(layer):layer.viewsLoaded?embyLoadItems(layer):embyLoadViews(layer);
}
function embyOpenAll(layer,id='',folder=null,options={}){
 if(!embyCurrent(layer)||layer.home===false)return;
 const libraries=layer.libraries||[],view=libraries.find(row=>row.Id===id);
 if(id&&!view)return;
 embyFocusReset(layer);
 layer.scroll=popup.scrollTop;
 const browse={kind:'embyHome',home:false,viewsLoaded:true,libraries,libraryStates:new Map(),stack:[],
  parent:folder?.Id||id,libraryId:id,title:folder?.Name||view?.Name||'全部媒体',view:{kind:'items'},items:[],seq:0,scroll:0,
  browseMode:folder||embyFolderOnly(view)?'folders':'catalog',type:'',keyword:'',genres:[],genreLoading:false,genreError:'',genre:'',genreId:'',...embyBrowseSort(id,layer.libraries),...options};
 layers.push(browse);return embyLoadItems(browse);
}
function embyRecent(layer){
 if(!embyCurrent(layer)||layer.home===false)return;
 return embyOpenAll(layer,'',null,{sortBy:'DateCreated',sortOrder:'Descending'});
}
function embySort(layer,key){
 const row=EMBY_SORTS.find(item=>item[0]===key);
 if(!embyCurrent(layer)||layer.home!==false||layer.browseMode==='genres')return;
 if(!row)return;
 layer.sortOrder=embySortKey(layer.sortBy)===key?(layer.sortOrder==='Ascending'?'Descending':'Ascending'):row[1];
 layer.sortBy=key;layer.scroll=0;embySaveSort(layer);
 return embyLoadItems(layer);
}
function embyHomeIntro(){
 const server=escapeText(embyProfile.serverName||embyProfile.userName||'Emby');
 const rack='<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.65" stroke-linecap="round"><rect x="3" y="4" width="18" height="6" rx="2.2"/><rect x="3" y="14" width="18" height="6" rx="2.2"/><path d="M6.5 7H7m-.5 10H7M15 7h2.5M15 17h2.5"/></svg>';
 return `<div class="embyHomeIntro">${act('back',icon('back',20),'embyHomeRound','返回')}<div class="embyServerBadge">${rack}<strong>${server}</strong></div>${act('embyOpenSearch',icon('search',20),'embyHomeRound','搜索电影或剧集')}</div>`;
}
// Keep the same artwork on the rail and the full detail, including fallback order.
function embyPortraitArt(item,eager,css){
 return embyHomeImage(item,['Primary','Backdrop'],1280,eager,css);
}
function embyHomeHero(items,layer){
 // 优先用近期上架的不同影片和剧集，有实图才生成焦点页，不用占位图冒充内容。
 const rows=items.filter(item=>(item.Type==='Series'||embyIsPlayable(item))&&(embyImage(item,'Primary')||embyImage(item,'Backdrop'))).slice(0,5);
 layer.heroItems=rows;
 if(!rows.length)return '';
 const selected=Math.min(layer.focusIndex||0,rows.length-1);
 const slides=rows.map((item,index)=>{
  const art=embyPortraitArt(item,index===selected,'embyFocusArt');
  const logo=embyHomeImage(item,['Logo'],600,index===selected,'embyFocusLogo');
  const rating=Number(item.CommunityRating),genres=Array.isArray(item.Genres)?item.Genres.filter(Boolean).slice(0,3):[];
  const meta=[embyYear(item),embyTypeName(item),...genres].filter(Boolean).join(' · ');
  const name=escapeText(item.Name||'未命名');
  const score=Number.isFinite(rating)&&rating>0?`<b>★ ${rating.toFixed(1)}</b>`:'';
  const label=`<span class="embyFocusCopy">${logo}<strong>${name}</strong><span>${score}${escapeText(meta)}</span></span>`;
  const card={Id:item.Id,Name:item.Name||'未命名',Type:item.Type,meta,rating:rating>0?rating.toFixed(1):''};
  return act('embyItem:'+encodeURIComponent(item.Id),art+label,'embyFocusSlide',name,
   index===0?`data-hero-card="${escapeText(JSON.stringify(card))}"`:'');
 }).join('');
 const dots=rows.length>1?`<div class="embyFocusDots" aria-hidden="true">${rows.map((_,i)=>`<i class="${i===selected?'on':''}"></i>`).join('')}</div>`:'';
 return `<section class="embyHomeHero" aria-label="近期上架"><div class="embyFocusRail">${slides}</div>${dots}</section>`;
}
// Keep the original nodes (including decoded images and active scroll gestures)
// for sections whose server data did not change during progressive loading.
function embyPatchHome(layer,html,retainedPage){
 const template=document.createElement('template');template.innerHTML=html;
 let next=template.content.querySelector('.embyHomeContent');
 const current=popup.querySelector('.embyHomeContent');
 const key=node=>node.dataset.shelf?node.dataset.shelf+':'+node.dataset.scrollKey:node.className;
 let previous=current?.__homeOwner===layer?current:null;
 const nextBody=template.content.querySelector('#embyBody');
 // Keep decoded and in-flight thumbnails across skeleton removal and progress-only refreshes.
 const oldShelf=popup.querySelector('.embyStreamPage [data-shelf="resume"]');
 const freshShelf=nextBody?.querySelector('[data-shelf="resume"]');
 if(oldShelf&&freshShelf&&oldShelf.__resumeLayer===layer&&oldShelf.__resumeOwner===embyHomeMemoryKey()&&
    (!previous||!next||oldShelf.__source!==freshShelf.outerHTML)){
  const kept=new Map(Array.from(oldShelf.querySelectorAll('button.embyTile'),tile=>[tile.dataset.act,tile]));
  freshShelf.__resumeMarkup=freshShelf.outerHTML;
  for(const tile of freshShelf.querySelectorAll('button.embyTile')){
   const prior=kept.get(tile.dataset.act)?.querySelector('img[data-emby-image]'),image=tile.querySelector('img[data-emby-image]');
   if(prior&&image&&!prior.hidden&&prior.dataset.item&&prior.dataset.choices===image.dataset.choices){
    prior.classList.remove('embyResumeArrive');image.replaceWith(prior);
   }
  }
 }
 if(freshShelf){freshShelf.__resumeLayer=layer;freshShelf.__resumeOwner=embyHomeMemoryKey()}
 const oldBody=retainedPage?.parentNode===popup&&retainedPage.querySelector('#embyBody');
 if(!previous&&oldBody&&nextBody){
  // The first home response may contain only loading markup and no content wrapper.
  // Keep the captured page root, replacing only its body when the data arrives.
  oldBody.replaceChildren(...nextBody.childNodes);
  return;
 }
 if(!next||!previous){
  const sections=next||nextBody;
  if(sections){sections.__homeOwner=layer;for(const node of sections.children)node.__source=node.__resumeMarkup||node.outerHTML}
  popup.replaceChildren(template.content);return;
 }
 const old=new Map(Array.from(previous.children,node=>[key(node),node]));
 const anchor=Array.from(previous.children).find(node=>node.getBoundingClientRect().bottom>90&&node.dataset.shelf);
 const top=anchor?.getBoundingClientRect().top;
 let cursor=previous.firstElementChild;
 for(const fresh of Array.from(next.children)){
  const id=key(fresh),existing=old.get(id),source=fresh.__resumeMarkup||fresh.outerHTML;
  old.delete(id);
  let node=existing;
  if(!existing||existing.__source!==source){
   fresh.__source=source;node=fresh;
   if(existing){if(cursor===existing)cursor=fresh;existing.replaceWith(fresh)}
  }
  if(node!==cursor)previous.insertBefore(node,cursor);
  cursor=node.nextElementSibling;
 }
 for(const node of old.values())node.remove();
 if(anchor?.isConnected&&popup.scrollTop>90){
  popup.scrollTop+=anchor.getBoundingClientRect().top-top;layer.scroll=popup.scrollTop;
 }
}
function embyUpdateIntro(){
 if(!popup.firstElementChild?.__detailLayer)embyGlassScroll(popup.firstElementChild);
 const intro=popup.querySelector?.('.embyStreamPage .embyHomeIntro');
 const t=Math.min(1,Math.max(0,(popup.scrollTop-12)/128));
 intro?.style?.setProperty?.('--glass',String(t*t*(3-2*t)));
}
// The rail scrolls natively, even before JS receives touchstart/scroll. Keep
// the poster outside it from image readiness to page exit, including at rest.
const EMBY_FOCUS_LATE_MS=130,EMBY_FOCUS_IDLE_MS=6000,EMBY_FOCUS_SLIDE_MS=540;
let embyFocusBlend=null,embyFocusAuto=null;
function embyFocusReset(layer){
 const a=embyFocusAuto;
 if(a&&(!layer||a.layer===layer)){embyFocusAuto=null;a.dispose()}
 embyFocusUnpin(layer);
}
// Drawing can fall back to native snap without ending the rail's lifetime.
function embyFocusUnpin(layer){
 const b=embyFocusBlend;
 if(!b||layer&&layer!==b.layer)return;
 embyFocusBlend=null;
 embyFocusStopFade(b);
 // Search and detail capture expect the live title inside the original button.
 if(b.captions){
  for(const [slide,copy] of b.labels){copy.style.transform='';slide.append(copy)}
  b.captions.remove();
 }
 b.rail.classList.remove('embyBlending');b.view.remove();
 b.view.width=0;
}
function embyFocusDraw(canvas,img,opacity=1){
 // object-fit:cover; object-position:center top. No pixel reads or URL copies.
 const w=canvas.width,h=canvas.height,scale=Math.max(w/img.naturalWidth,h/img.naturalHeight);
 const width=img.naturalWidth*scale,ctx=canvas.getContext('2d',{alpha:false});
 if(opacity===1){ctx.fillStyle='#090d16';ctx.fillRect(0,0,w,h)}
 ctx.globalAlpha=opacity;
 ctx.drawImage(img,(w-width)/2,0,width,img.naturalHeight*scale);
 ctx.globalAlpha=1;return ctx;
}
// Sample the same real poster as the rail, then paint the page itself.
const embyHomeTones=new WeakMap(),embyHomeToneImages=new WeakMap(),embyHomeToneJobs=new Map();
// A tiny full-poster light map lives only as long as its sampled palette.
// Two blur radii retain broad areas of light without readable faces or type.
const embyGlassMaps=new WeakMap();
function embyGlassBlur(input,w,h,radius){
 let a=input,b=new Float32Array(input.length);
 for(let pass=0;pass<3;pass++)for(const horizontal of [true,false]){
  const count=horizontal?h:w,length=horizontal?w:h,stride=horizontal?4:4*w;
  for(let line=0;line<count;line++)for(let c=0;c<3;c++){
   const first=(horizontal?line*w:line)*4+c;
   let sum=0;
   for(let k=-radius;k<=radius;k++)sum+=a[first+Math.max(0,k)*stride];
   for(let i=0;i<length;i++){
    b[first+i*stride]=sum/(2*radius+1);
    sum+=a[first+Math.min(length-1,i+radius+1)*stride]-a[first+Math.max(0,i-radius)*stride];
   }
  }
  [a,b]=[b,a];
 }
 return a;
}
function embyGlassMap(img,color){
 if(!color||embyGlassMaps.has(color))return;
 try{
  const cv=document.createElement('canvas'),w=cv.width=36,h=cv.height=90;
  const ctx=cv.getContext('2d',{willReadFrequently:true});
  if(!ctx?.putImageData)return;
  ctx.imageSmoothingQuality='high';ctx.drawImage(img,0,0,w,h);
  const frame=ctx.getImageData(0,0,w,h),data=frame.data,mean=[0,0,0];
  for(let i=0;i<data.length;i+=4)for(let c=0;c<3;c++)mean[c]+=data[i+c]/(w*h);
  const light=v=>.21*v[0]+.72*v[1]+.07*v[2];
  const gain=Math.min(.61,Math.max(.34,30/(light(mean)+23)+.19));
  const base=color.map(v=>Math.min(29,9+.17*v));
  const soft=embyGlassBlur(Float32Array.from(data),w,h,3);
  const haze=embyGlassBlur(soft.slice(),w,h,6);
  const at=(u,v)=>4*(Math.max(0,Math.min(h-1,Math.round(v*(h-1))))*w+Math.max(0,Math.min(w-1,Math.round(u*(w-1)))));
  const rgb=[0,0,0];
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const u=x/(w-1),v=y/(h-1),i=(y*w+x)*4;
   const p=at(.03+.94*u+.13*Math.sin(3*Math.PI*v),.01+.96*v+.08*Math.sin(Math.PI*(1.65*u+v)));
   const q=at(1-u,.94-.83*v);
   for(let c=0;c<3;c++)rgb[c]=soft[p+c]*.57+haze[q+c]*.26+haze[p+c]*.17;
   const gray=(rgb[0]+rgb[1]+rgb[2])/3;
   for(let c=0;c<3;c++)rgb[c]=Math.max(0,(rgb[c]-.27*(mean[c]-rgb[c])+.31*(rgb[c]-gray))*gain);
   const limit=Math.min(1,65/Math.max(1,light(rgb)));
   for(let c=0;c<3;c++)data[i+c]=base[c]+limit*rgb[c];
   data[i+3]=255;
  }
  const smooth=embyGlassBlur(Float32Array.from(data),w,h,1);
  for(let i=0;i<data.length;i++)if(i%4!==3)data[i]=smooth[i];
  ctx.putImageData(frame,0,0);embyGlassMaps.set(color,cv);
 }catch(_){} // Keep the RGB fallback if the canvas is unavailable.
}
// Rubber-banding exposes the scrollport behind the sticky article. Reuse the
// small, already blurred map there without extending the scrollable bounds.
function embyGlassEdges(page,state,map){
 if(!page.__detailLayer||page!==popup.firstElementChild)return;
 try{
  const tile=document.createElement('canvas');tile.width=map.width;tile.height=map.height;
  const ctx=tile.getContext('2d');ctx.globalAlpha=.92;ctx.drawImage(map,0,0);
  popup.style.setProperty('--emby-edge-map',`url("${tile.toDataURL()}")`);
  state.edges=true;embyGlassScroll(page);
 }catch(_){popup.style.removeProperty('--emby-edge-map')}
}
function embyGlassClear(page){
 if(page?.__detailLayer&&page===popup.firstElementChild){
  popup.style.removeProperty('--emby-edge-map');popup.style.removeProperty('--emby-edge-y');
 }
 if(page?.__glass){page.__glass.box.remove();delete page.__glass}
}
function embyGlassScroll(page){
 const state=page?.__glass;if(!state)return;
 // A short synopsis may scroll by only a few lines. Cap travel at 16% of
 // the actual scroll distance and 12% of the viewport, including overscroll.
 const height=popup.clientHeight,max=Math.max(0,popup.scrollHeight-height);
 const range=Math.max(1,max,height*.75),y=Math.max(0,Math.min(max,popup.scrollTop));
 const t=embyCatalogReduced()?0:y/range;
 state.view.style.transform=`translate3d(0,${-(4+12*t)/1.2}%,0)`;
 if(state.edges&&page===popup.firstElementChild){
  // CSS positions a 120% image inside a 100% port by its 20% excess.
  const offset=Math.max(0,Math.min(100,20+60*t+500*(popup.scrollTop-y)/Math.max(1,height)));
  if(offset!==state.offset){popup.style.setProperty('--emby-edge-y',offset+'%');state.offset=offset}
 }
}
function embyGlassPaint(page,left,right=left,mix=0,from=null,progress=1){
 const a=embyGlassMaps.get(left),b=embyGlassMaps.get(right);
 if(!a||!b){embyGlassClear(page);return}
 try{
  let state=page.__glass;
  if(!state){
   const box=document.createElement('div'),view=document.createElement('canvas');
   box.className='embyGlass';box.setAttribute('aria-hidden','true');
   view.width=a.width;view.height=a.height;
   const ctx=view.getContext('2d');if(!ctx)return;
   const clip=document.createElement('div');clip.append(view);box.append(clip);
   page.prepend(box);state=page.__glass={box,view,ctx};
   embyGlassScroll(page);
  }
  const {view,ctx}=state;
  if(state.left===a&&state.right===b&&state.mix===mix&&progress===1&&state.progress===1)return;
  const previous=embyGlassMaps.get(from);
  ctx.globalAlpha=1;ctx.drawImage(a,0,0);
  if(mix&&a!==b){ctx.globalAlpha=mix;ctx.drawImage(b,0,0)}
  if(previous&&progress<1){ctx.globalAlpha=1-progress;ctx.drawImage(previous,0,0)}
  ctx.globalAlpha=1;
  if(page.__toneMounted&&!embyCatalogReduced()&&!popup.classList.contains('embyFocusMoving')){
   view.animate?.([{opacity:0},{opacity:1}],{duration:240,easing:'ease-in-out'});
  }
  Object.assign(state,{left:a,right:b,mix,progress});
  if(page.__detailLayer)embyGlassEdges(page,state,view);
 }catch(_){embyGlassClear(page)}
}
function embyHomeToneClear(page){
 embyGlassStop(page);
 embyGlassClear(page);
 page?.classList.remove('embyHomeToned');page?.style.removeProperty('--emby-home-tone');
 if(page){embyHomeTones.delete(page);page.classList.remove('embyToneTracking')}
}
function embyHomeToneApply(page,color){
 if(!page||embyHomeBackgroundMode()!=='dynamic'||!Array.isArray(color)||color.length!==3||!color.every(v=>Number.isFinite(v)&&v>=15&&v<=160))return false;
 const css=`rgb(${color.map(Math.round).join(', ')})`;
 if(embyHomeTones.get(page)?.css!==css){page.style.setProperty('--emby-home-tone',css);page.classList.add('embyHomeToned')}
 embyHomeTones.set(page,{color:[...color],css});return true;
}
function embyHomeToneSample(img){
 let color=null;
 {
  const cv=document.createElement('canvas');cv.width=cv.height=32;
  const ctx=cv.getContext('2d',{willReadFrequently:true}),top=Math.floor(img.naturalHeight*.47);
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(img,0,top,img.naturalWidth,img.naturalHeight-top,0,0,32,32);
  const data=ctx.getImageData(0,0,32,32).data;let r=0,g=0,b=0,n=0;
  for(let i=0;i<data.length;i+=4){
   const y=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
   if(data[i+3]<200||y<=12||y>=245)continue;
   r+=data[i];g+=data[i+1];b+=data[i+2];n++;
  }
  if(n){
   const avg=[r/n,g/n,b/n],y=.2126*avg[0]+.7152*avg[1]+.0722*avg[2],level=Math.min(91,Math.max(39,y*.53));
   color=avg.map(v=>Math.max(15,Math.min(160,level+(v-y)*.73)));
  }
 }
 return color;
}
function embySamePosterVersion(a,b){
 const x=a?.dataset,y=b?.dataset;
 return !!(x?.item&&x.kind&&x.tag&&x.item===y?.item&&x.kind===y.kind&&x.tag===y.tag);
}
// A tile and its HD poster may have different URLs or resolutions.
function embyDetailCarryTone(source,target){
 const saved=embyHomeToneImages.get(source);
 if(!saved?.color||!saved.src||saved.epoch!==embyImageEpoch||embyHomeBackgroundMode()!=='dynamic')return;
 const src=target.currentSrc||target.src;
 if(!src||saved.src!==(source.currentSrc||source.src))return;
 if(saved.src===src)embyHomeToneImages.set(target,saved);
 else if(embySamePosterVersion(source,target))embyHomeToneImages.set(target,{...saved,src});
}
// Only dynamic hero tones need readable pixels. Direct artwork remains untouched;
// a cross-origin canvas can use the existing native image bridge for a thumbnail.
function embyGlassPalette(img){
 const color=embyHomeToneSample(img);
 if(color)embyGlassMap(img,color);
 return color;
}
function embyPosterTonePalette(img,onReady){
 if(!img)return null;
 const src=img.currentSrc||img.src,saved=embyHomeToneImages.get(img),epoch=embyImageEpoch;
 if(saved&&saved.src===src&&saved.epoch===epoch)return saved.color;
 if(!img.naturalWidth||!img.naturalHeight)return null;
 const result={src,epoch,color:null};embyHomeToneImages.set(img,result);
 try{result.color=embyGlassPalette(img)}catch(error){
  const {item,kind,tag}=img.dataset||{};
  if(error.name!=='SecurityError'||!item||!kind||!onReady||!native)return null;
  result.color=undefined;
  const auth=embyAuthSeq,key=JSON.stringify([auth,epoch,item,kind,tag]);
  let job=embyHomeToneJobs.get(key);
  if(!job){
   job=embyBridge('embyImage',{itemId:item,imageKind:kind,tag,width:128}).then(async reply=>{
    if(auth!==embyAuthSeq||!reply?.ok||!reply.data||!/^image\/[a-z0-9.+-]+$/i.test(reply.mime))return null;
    const thumb=await embyDecodeImage({priority:1},`data:${reply.mime};base64,${reply.data}`);
    return thumb?embyGlassPalette(thumb):null;
   }).catch(()=>null).finally(()=>embyHomeToneJobs.delete(key));
   embyHomeToneJobs.set(key,job);
  }
  void job.then(color=>{
   if(auth!==embyAuthSeq||epoch!==embyImageEpoch||embyHomeToneImages.get(img)!==result||(img.currentSrc||img.src)!==src)return;
   result.color=color;
   onReady();
  });
 }
 return result.color;
}
// Warm only decoded neighbours in canonical order (a two-title rail also
// contains two mirror buttons). Never paint a neighbour just because it loaded.
function embyWarmGlass(rail){
 const count=rail.__focusCount;
 if(!count||rail.__glassWarm||embyHomeBackgroundMode()!=='dynamic')return;
 const owner=embyAuthSeq,epoch=embyImageEpoch;
 rail.__glassWarm=setTimeout(()=>{
  rail.__glassWarm=0;
  if(owner!==embyAuthSeq||epoch!==embyImageEpoch||!rail.isConnected||!popup.contains(rail)||embyHomeBackgroundMode()!=='dynamic')return;
  const i=rail.__focusCurrent??0;
  for(const index of new Set([(i+1)%count,(i+count-1)%count])){
   const img=embyFocusImage(rail,index,false);
   if(img)embyHomeTonePalette(img,rail);
  }
 },0);
}
function embyHomeTonePalette(img,rail){
 return embyPosterTonePalette(img,()=>{
   if(!rail.isConnected||!popup.contains(rail)||embyHomeBackgroundMode()!=='dynamic')return;
   const b=embyFocusBlend;
   if(b?.rail===rail){
    const left=embyFocusImage(rail,b.left,false),right=b.mix?embyFocusImage(rail,b.right,false):left;
    if((left===img||right===img)&&!b.waiting&&!b.frame)embyHomeTonePaint(rail,left,right,b.mix);
   }else if(embyFocusImage(rail,rail.__focusCurrent??0,false)===img)embyHomeTonePaint(rail,img);
 });
}
function embyHomeToneCapture(rail){
 const page=rail.closest('.embyStreamPage'),color=embyHomeTones.get(page)?.color;
 const view=page?.__glass?.view;
 if(color&&view){
  try{
   const copy=document.createElement('canvas');copy.width=view.width;copy.height=view.height;
   copy.getContext('2d').drawImage(view,0,0);embyGlassMaps.set(color,copy);
  }catch(_){}
 }
 return color;
}
function embyGlassStop(page){
 if(!page)return;
 if(page.__glassFade)cancelAnimationFrame(page.__glassFade.frame);
 page.__glassFade=null;page.__glassWaiting=false;
}
// Follow the outgoing JPEG's own CSS transition, including interrupted fades.
function embyPreviewGlass(page,host,preview){
 const rail=host.parentElement;
 if(!rail||rail.children[rail.__focusCurrent??0]!==host)return;
 const from=embyHomeToneCapture(rail);
 if(!from||!embyGlassMaps.has(from))return;
 embyGlassStop(page);
 const auth=embyAuthSeq,epoch=embyImageEpoch,fade=page.__glassFade={from,progress:0};
 function tick(){
  if(page.__glassFade!==fade)return;
  if(auth!==embyAuthSeq||epoch!==embyImageEpoch||!rail.isConnected||!popup.contains(rail)||
     embyHomeBackgroundMode()!=='dynamic'||rail.children[rail.__focusCurrent??0]!==host){embyGlassStop(page);return}
  fade.progress=preview.parentElement===host?1-Number(getComputedStyle(preview).opacity):1;
  fade.paint?.();
  if(fade.progress<1)fade.frame=requestAnimationFrame(tick);
  else page.__glassFade=null;
 }
 // A held preview can resume after the image onload has already run.
 embyHomeTonePaint(rail,host.querySelector('.embyFocusArt'));
 if(page.__glassFade===fade)fade.frame=requestAnimationFrame(tick);
}
// Track the latest rail sample during catch-up. A late callback must never
// replay the mix at which the thumbnail request started.
function embyGlassCatchUp(page,rail){
 const from=embyHomeToneCapture(rail),auth=embyAuthSeq,epoch=embyImageEpoch;
 if(!from||!embyGlassMaps.has(from))return null;
 const fade=page.__glassFade={from,progress:0};
 function tick(now){
  if(page.__glassFade!==fade)return;
  if(auth!==embyAuthSeq||epoch!==embyImageEpoch||!rail.isConnected||!popup.contains(rail)||
     embyHomeBackgroundMode()!=='dynamic'){embyGlassStop(page);return}
  fade.start??=now;
  const t=embyCatalogReduced()?1:Math.min(1,(now-fade.start)/180);
  fade.progress=t*t*(3-2*t);
  fade.paint();
  if(t<1)fade.frame=requestAnimationFrame(tick);
  else page.__glassFade=null;
 }
 fade.frame=requestAnimationFrame(tick);return fade;
}
function embyHomeTonePaint(rail,left,right=left,mix=0,from=null,progress=1){
 if(embyHomeBackgroundMode()!=='dynamic')return;
 const page=rail?.closest('.embyStreamPage');if(!page)return;
 const a=embyHomeTonePalette(left,rail),b=mix?embyHomeTonePalette(right,rail):a;
 if(a===undefined||b===undefined){
  // Keep the visible map still until both sides of this sample are available.
  embyGlassStop(page);page.__glassWaiting=!!page.__glass;return;
 }
 if(!a&&!b||!a&&mix===0||!b&&mix===1){embyHomeToneClear(page);return}
 if(!a||!b){embyGlassStop(page);return}
 let fade=page.__glassFade;
 if(page.__glassWaiting){
  page.__glassWaiting=false;
  if(!embyCatalogReduced())fade=embyGlassCatchUp(page,rail);
 }
 if((mix||fade||from)&&embyHomeTones.has(page))page.classList.add('embyToneTracking');
 const paint=()=>{
  const start=fade?.from??from,t=fade?.progress??progress;
  const color=a.map((v,i)=>{const target=v+(b[i]-v)*mix;return start?start[i]+(target-start[i])*t:target});
  embyHomeToneApply(page,color);
  embyGlassPaint(page,a,b,mix,start,t);
 };
 if(fade)fade.paint=paint;
 paint();
}
function embyFocusStopFade(b){
 if(b.frame)cancelAnimationFrame(b.frame);
 b.frame=0;
 if(b.from){b.from.width=0;b.from=null}
}
function embyFocusImage(rail,i,retain=true){
 const slide=rail.children[i],img=slide.querySelector('.embyFocusArt');
 if(!img||slide.classList.contains('embyImageFailed'))return null;
 if(!slide.classList.contains('hasFocusArt')||!img.complete||!img.naturalWidth||img.hidden)return undefined;
 if(retain)slide.classList.add('embyArtRetained');
 return img;
}
function embyFocusPaint(b){
 const left=embyFocusImage(b.rail,b.left),right=b.mix?embyFocusImage(b.rail,b.right):left;
 if(left===null||right===null){
  if((left===null&&b.mix===0)||(right===null&&b.mix===1))embyHomeToneClear(b.rail.closest('.embyStreamPage'));
  embyFocusUnpin();return
 }
 if(!left||!right){b.waiting=true;return}
 const late=b.waiting;b.waiting=false;
 function draw(){
  const ctx=embyFocusDraw(b.view,left);
  if(b.mix)embyFocusDraw(b.view,right,b.mix);
  return ctx;
 }
 if(!late){draw();embyHomeTonePaint(b.rail,left,right,b.mix);return}
 // A late image may arrive after the swipe has stopped. Blend from the last
 // visible pixels. Any further rail movement immediately takes control again.
 const from=b.from=document.createElement('canvas'),backdrop=embyHomeToneCapture(b.rail);
 from.width=b.view.width;from.height=b.view.height;
 from.getContext('2d',{alpha:false}).drawImage(b.view,0,0);
 let start;
 function tick(now){
  if(embyFocusBlend!==b)return;
  if(!b.live()){embyFocusUnpin();return}
  start??=now;
  const t=Math.min(1,(now-start)/EMBY_FOCUS_LATE_MS);
  try{
   const blend=t*t*(3-2*t),ctx=draw();ctx.globalAlpha=1-blend;ctx.drawImage(from,0,0);ctx.globalAlpha=1;
   embyHomeTonePaint(b.rail,left,right,b.mix,backdrop,blend);
  }catch(_){embyFocusUnpin();return}
  b.frame=t<1?requestAnimationFrame(tick):0;
  if(!b.frame)embyFocusStopFade(b);
 }
 b.frame=requestAnimationFrame(tick);
}
function embyFocusReady(rail,img){
 if(img)embyWarmGlass(rail);
 const b=embyFocusBlend;
 if((!b||b.rail!==rail)&&img===rail.children[rail.__focusCurrent||0]?.querySelector('.embyFocusArt'))embyHomeTonePaint(rail,img);
 if(!b&&img===rail.children[rail.__focusCurrent]?.querySelector('.embyFocusArt'))rail.__focusPrime?.(true);
 rail.__focusIdle?.();
 if(!b||b.rail!==rail||!b.waiting)return;
 if(!b.live()){embyFocusUnpin();return}
 try{embyFocusPaint(b)}catch(_){embyFocusUnpin()}
}
function embyFocusTrack(layer,rail,left,right,mix,initial=false,reveal=false){
 let b=embyFocusBlend;
 if(!rail.clientHeight||!embyCurrent(layer)||!popup.contains?.(rail))return;
 if(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches){
  const img=embyFocusImage(rail,mix>=.5?right:left,false);
  if(img)embyHomeTonePaint(rail,img);else if(img===null)embyHomeToneClear(rail.closest('.embyStreamPage'));
  embyFocusUnpin(layer);return
 }
 const preview=rail.querySelector('.embyPreview');
 // On initial load leave the cached preview and its tap target in charge
 // until their normal fade ends. Only an actual swipe may finish it early.
 if(preview&&!initial){
  if(!mix&&left===rail.__focusCurrent&&(!b||b.rail===rail&&left===b.left&&!b.mix))return;
  // The same-title preview can linger for 280ms after the live art is ready.
  // Finish only that handoff; a different title still owns its tap target.
  const host=preview.parentElement,art=host?.querySelector('.embyFocusArt');
  if(!preview.classList.contains('sameHero')||!host?.classList.contains('hasFocusArt')||
     !art?.complete||!art.naturalWidth||art.hidden||!preview.__drop){embyFocusUnpin(layer);return}
  preview.__drop();
 }
 try{
  if(!b||b.rail!==rail){
   embyFocusUnpin();
   const entering=reveal&&!rail.children[layer.focusIndex].classList.contains('embyArtRetained');
   const img=embyFocusImage(rail,layer.focusIndex,!entering);
   if(!img)return;
   const view=document.createElement('canvas');
   const scale=Math.min(window.devicePixelRatio||1,3,1280/rail.clientWidth,1920/rail.clientHeight);
   view.width=Math.round(rail.clientWidth*scale);
   view.height=Math.round(rail.clientHeight*scale);
   embyFocusDraw(view,img);
   view.className='embyFocusBlend'+(entering?' embyFocusEntering':'');view.setAttribute('aria-hidden','true');
   const auth=embyAuthSeq;
   const live=()=>auth===embyAuthSeq&&embyCurrent(layer)&&rail.isConnected&&popup.contains(rail);
   b=embyFocusBlend={layer,rail,view,live,left:layer.focusIndex,mix:0};
   rail.before(view);rail.classList.add('embyBlending');
  }
  if(left!==b.left||mix!==b.mix||(mix&&right!==b.right)){
   embyFocusStopFade(b);
   b.left=left;b.right=right;b.mix=mix;
   embyFocusPaint(b);
  }
 }catch(_){embyFocusUnpin()} // Canvas allocation failure falls back to native snap.
}
function embyFocusBind(layer,restored=false){
 if(!popup.__embyIntroScrollBound){popup.addEventListener?.('scroll',embyUpdateIntro,{passive:true});popup.__embyIntroScrollBound=true}
 embyUpdateIntro();
 const rail=popup.querySelector?.('.embyFocusRail');
 if(embyFocusAuto&&embyFocusAuto.rail!==rail)embyFocusReset();
 if(!rail?.clientWidth||!rail.children.length)return;
 if(embyHomeBackgroundMode()==='dynamic'){
  const img=embyFocusImage(rail,layer.focusIndex,false);
  if(img)embyHomeTonePaint(rail,img);
 }
 if(rail.__focusBound){
  if(restored||!embyFocusAuto)rail.__focusRestore?.();else rail.__focusIdle?.();
  return;
 }
 rail.__focusBound=true;
 // The DOM keeps its media order (including the first preview and the search
 // handoff). Only flex order changes, and only once the native snap has landed.
 const count=rail.children.length;
 if(count===1){layer.focusIndex=0;return}
 rail.__focusCount=count;
 const dots=popup.querySelectorAll('.embyFocusDots i');
 // With just A/B, the same title must be visible on both sides. Append a
 // second pair, leaving the canonical slides at [0,1] and sharing image jobs.
 if(count===2){
  for(const slide of Array.from(rail.children)){
   const mirror=slide.cloneNode(true);
   mirror.removeAttribute('data-hero-card');mirror.tabIndex=-1;
   mirror.setAttribute('aria-hidden','true');rail.append(mirror);
  }
 }
 const slides=Array.from(rail.children),size=slides.length,mid=Math.floor(size/2);
 let anchor,held=false,timer,width,height;
 // Native scrolling may advance before JS sees the next offset. Move the live
 // title groups off the scroller so they only move when the canvas does.
 function positionCaptions(pos){
  const b=embyFocusBlend;
  if(!b||b.rail!==rail)return;
  if(!b.captions){
   if(rail.querySelector('.embyPreview:not(.sameHero)'))return;
   const labels=slides.map(slide=>[slide,slide.querySelector(':scope > .embyFocusCopy')]);
   if(labels.some(([,copy])=>!copy))return;
   const strip=document.createElement('div');
   strip.className='embyFocusCaptions';strip.setAttribute('aria-hidden','true');
   rail.after(strip);
   b.captions=strip;b.labels=labels;
   for(const [,copy] of labels)strip.append(copy);
  }
  for(const [slide,copy] of b.labels){
   const dx=(Number(slide.style.order)-pos)*width;
   copy.style.transform=`translateX(${dx}px)`;
  }
 }
 function select(index){
  layer.focusIndex=index;
  dots.forEach((dot,i)=>dot.classList.toggle('on',i===index));
  rail.__focusCurrent=index;rail.__warmArt?.(index);embyWarmGlass(rail);
 }
 function center(index){
  anchor=index;width=rail.clientWidth;height=rail.clientHeight;
  rail.style.scrollSnapType='none';
  slides.forEach((slide,i)=>{slide.style.order=String((i-index+mid+size)%size)});
  rail.scrollLeft=mid*width;
  rail.style.scrollSnapType='';
 }
 function sync(landed){
  if(!rail.isConnected||!rail.clientWidth)return;
  if(width!==rail.clientWidth){rail.__focusRestore();return}
  const x=rail.scrollLeft,pos=Math.max(0,Math.min(size-1,x/width));
  const slot=Math.round(pos),base=Math.floor(pos),index=(anchor+slot-mid+size)%count;
  const left=(anchor+base-mid+size)%count,right=(left+1)%count;
  // Correct native rounding only after snap; the poster never changes layers.
  const done=landed&&!held&&Math.abs(x-slot*width)<=2;
  if(done&&(slot!==mid||x!==mid*width))center(index);
  if(done)embyFocusTrack(layer,rail,index,index,0);
  else embyFocusTrack(layer,rail,left,right,pos-base);
  positionCaptions(done?mid:pos);
  if(index!==layer.focusIndex)select(index);
  if(done)arm();
 }
 // Only drive the native offset. The same sample feeds hit targets, artwork,
 // captions, dots and the existing snap/reorder path in both directions.
 const motion=window.matchMedia?.('(prefers-reduced-motion: reduce)'),auth=embyAuthSeq;
 let job=null,away=false,visible=true,interrupted=false,pressedAt;
 const active=()=>embyFocusAuto?.rail===rail&&auth===embyAuthSeq&&embyCurrent(layer)&&
  !popup.hidden&&layer.home!==false&&!layer.searchMode&&rail.isConnected&&popup.contains?.(rail);
 function ready(){
  if(held||away||!visible||document.hidden||document.visibilityState==='hidden'||motion?.matches||!active()||
     !rail.clientHeight||!width||width!==rail.clientWidth||rail.querySelector('.embyPreview'))return false;
  const rect=rail.getBoundingClientRect?.();
  if(rect&&(rect.bottom<=0||rect.top>=window.innerHeight||rect.right<=0||rect.left>=window.innerWidth))return false;
  return embyFocusImage(rail,anchor,false)&&embyFocusImage(rail,(anchor+1)%count,false);
 }
 function stop(){
  if(!job)return;
  clearTimeout(job.id);
  if(job.frame!=null){cancelAnimationFrame(job.frame);rail.style.scrollSnapType=''}
  job=null;
 }
 function arm(){
  if(job||timer||rail.scrollLeft!==mid*width||!ready())return;
  const run=job={x:rail.scrollLeft};
  function step(now){
   if(job!==run)return;
   // A compositor scroll can reach scrollLeft before its scroll event.
   if(rail.scrollLeft!==run.x){scroll();return}
   if(!ready()){refresh();return}
   run.start??=now;
   const t=Math.min(1,(now-run.start)/EMBY_FOCUS_SLIDE_MS);
   rail.style.scrollSnapType='none';
   rail.scrollLeft=(mid+t*t*(3-2*t))*width;
   run.x=rail.scrollLeft;
   if(t===1){job=null;sync(true)}
   else{sync(false);run.frame=requestAnimationFrame(step)}
  }
  run.id=setTimeout(()=>{
   if(job!==run)return;
   if(!ready()||rail.scrollLeft!==run.x){stop();return}
   run.frame=requestAnimationFrame(step);
  },EMBY_FOCUS_IDLE_MS);
 }
 function refresh(e){
  if(e?.type==='pagehide'||e?.type==='pageshow')away=e.type==='pagehide';
  if(job?.frame!=null)interrupted=true;
  stop();
  if(!active())return;
  if(away||document.hidden||document.visibilityState==='hidden'){
   if(held)interrupted=true;
   held=false;clearTimeout(timer);timer=0;
  }
  if(interrupted&&rail.clientWidth){interrupted=false;center(layer.focusIndex);sync(true)}
  if(motion?.matches)embyFocusUnpin(layer);
  else if(!away&&!document.hidden)rail.__focusPrime(false);
  arm();
 }
 function land(){
  clearTimeout(timer);timer=0;
  // A tap can interrupt a frame without starting a native swipe or snap.
  if(!held&&pressedAt===rail.scrollLeft&&rail.clientWidth)center(layer.focusIndex);
  if(!held)pressedAt=undefined;
  sync(true);
 }
 function schedule(){clearTimeout(timer);timer=setTimeout(land,110)}
 function press(){
  if(!held)pressedAt=job?.frame!=null?rail.scrollLeft:undefined;
  held=true;stop();clearTimeout(timer);timer=0;
  sync(false);
 }
 function release(e){
  held=!!e.touches?.length;
  if(!held){sync(false);schedule()}
 }
 function scroll(ended=false){
  if(job&&rail.scrollLeft===job.x&&width===rail.clientWidth)return;
  stop();
  if(ended){land();return}
  sync(false);if(!held)schedule();
 }
 const initial=Math.min(count-1,Math.max(0,layer.focusIndex||0));
 rail.__focusPrime=reveal=>{
  if(embyFocusAuto?.rail===rail&&!embyFocusBlend&&rail.isConnected){
   embyFocusTrack(layer,rail,layer.focusIndex,layer.focusIndex,0,true,reveal);
   // The first decoded poster can arrive partway through a drag.
   if(embyFocusBlend&&rail.scrollLeft!==mid*width)sync(false);
   else positionCaptions(mid);
  }
 };
 // The same DOM rail returns from detail/catalog. Reattach the disposable
 // lifecycle, not the slide mirrors or a second set of gesture callbacks.
 rail.__focusRestore=()=>{
  embyFocusReset(layer);held=away=interrupted=false;pressedAt=undefined;visible=true;
  const remove=[];
  function on(target,type,fn){
   target?.addEventListener?.(type,fn,{passive:true});
   remove.push(()=>target?.removeEventListener?.(type,fn));
  }
  const auto=embyFocusAuto={layer,rail,dispose(){
   stop();clearTimeout(timer);timer=0;rail.__focusIdle=null;
   clearTimeout(rail.__glassWarm);rail.__glassWarm=0;
   embyGlassStop(rail.closest?.('.embyStreamPage'));
   for(const off of remove)off();
  }};
  for(const type of ['touchstart','touchend','touchcancel']){
   const handle=type==='touchstart'?press:release;
   on(rail,type,handle);
   on(popup,type,e=>{if(!rail.contains?.(e.target))handle(e)});
  }
  on(rail,'scroll',()=>scroll());on(rail,'scrollend',()=>scroll(true));
  on(popup,'scroll',refresh);on(motion,'change',refresh);
  on(document,'visibilitychange',refresh);on(window,'pagehide',refresh);on(window,'pageshow',refresh);
  if(typeof IntersectionObserver==='function'){
   const observer=new IntersectionObserver(entries=>{
    if(embyFocusAuto!==auto)return;
    const next=entries.at(-1).isIntersecting;
    if(next!==visible){visible=next;refresh()}
   });
   observer.observe(rail);remove.push(()=>observer.disconnect());
  }
  if(typeof ResizeObserver==='function'){
   const observer=new ResizeObserver(()=>{
    if(embyFocusAuto===auto&&rail.isConnected&&rail.clientWidth&&rail.clientHeight&&
       (rail.clientWidth!==width||rail.clientHeight!==height))rail.__focusRestore();
   });
   observer.observe(rail);remove.push(()=>observer.disconnect());
  }
  rail.__focusIdle=()=>interrupted?refresh():arm();
  center(layer.focusIndex);rail.__focusPrime(false);embyWarmGlass(rail);arm();
 };
 select(initial);rail.__focusRestore();
}
function embyShelfHeading(title,action,total){
 const count=Number.isSafeInteger(total)?`<span>${total.toLocaleString('en-US')}</span>`:'';
 const text=`<strong>${escapeText(title)}</strong>${count}`;
 return action?act(action,text+icon('next',16),'embyShelfTitle'):`<h2 class="embyShelfTitle">${text}</h2>`;
}
function embyHomeShelf(title,items,kind,action='',total=null,scrollKey=kind){
 if(!items.length)return '';
 // Match the first two 52vw cards at 2x. Bucket sizes to reuse server thumbnails.
 const firstWidth=kind==='resume'?Math.min(540,Math.max(352,Math.ceil((window.innerWidth||520)*1.04/32)*32)):0;
 const cards=items.map((row,i)=>embyCard(row,{home:true,kind,resumeWidth:i<2?firstWidth:0})).join('');
 return `<section class="embyShelf" data-shelf="${escapeText(kind)}" data-scroll-key="${escapeText(scrollKey)}">${embyShelfHeading(title,action,total)}<div class="embyShelfScroll" data-scroll-key="${escapeText(scrollKey)}">${cards}</div></section>`;
}
function embyHomeLoadingShelf(title,kind='library',count=4,scrollKey=kind){
 const shape=kind==='views'?'embySkeletonView':'embySkeletonPoster';
 const card=kind==='resume'
  ?'<div class="embyHomeTile"><span class="embySkeleton embySkeletonResume"></span><strong></strong><small></small></div>'
  :`<span class="embySkeleton ${shape}"></span>`;
 const cards=card.repeat(count);
 return `<section class="embyShelf embyLoadingShelf" data-shelf="${escapeText(kind)}" data-scroll-key="${escapeText(scrollKey)}" aria-hidden="true"><h2 class="embyShelfTitle"><strong>${escapeText(title)}</strong></h2><div class="embyShelfScroll" data-scroll-key="${escapeText(scrollKey)}">${cards}</div></section>`;
}
function embyHomeViews(libraries,shelves){
 if(!libraries?.length)return '';
 const cards=libraries.map((view,i)=>{
  const slot=shelves[i]||{},rows=slot.items||[];
  const first=rows.find(item=>embyImage(item,'Backdrop'))||rows.find(item=>embyPoster(item));
  const art=first?embyHomeImage(first,['Backdrop','Primary'],440):slot.loading?'<span class="embyViewCardSkeleton embySkeleton" aria-hidden="true"></span>':'';
  const body=art+`<strong>${escapeText(view.Name||'未命名媒体库')}</strong>`;
  return act('embyLibrary:'+encodeURIComponent(view.Id),body,'embyViewCard');
 }).join('');
 return `<section class="embyShelf" data-shelf="views" data-scroll-key="views">${embyShelfHeading('我的媒体','embyOpenAll',libraries.length)}<div class="embyShelfScroll" data-scroll-key="views">${cards}</div></section>`;
}
function embyHomeHeroSkeleton(){return '<div class="embyHomeHeroSkeleton embySkeleton" aria-hidden="true"><i></i><i></i><i></i></div>'}
function embyHomeSkeleton(layer){
 const resume=layer?.resumeItems?.length?embyHomeShelf('继续观看',layer.resumeItems,'resume'):layer?.resumeConfirmed?'':embyHomeLoadingShelf('继续观看','resume',3,'resume');
 return `<div class="embyHomeSkeleton" role="status" aria-label="正在加载媒体库">${embyHomeHeroSkeleton()}${resume}${embyHomeLoadingShelf('我的媒体','views',3,'views')}${embyHomeLoadingShelf('最近更新','recent',5,'recent')}</div>`;
}
function embyMosaic(genre){
 return (genre.posters||[]).map(item=>embyHomeImage(item,['Primary'],180)).join('')||'<i></i>';
}
function embyGenreGrid(layer){
 if(layer.genreLoading)return '<div class="empty loading" role="status">正在读取类型…</div>';
 if(layer.genreError)return `<div class="empty"><b>${escapeText(layer.genreError)}</b>${act('embyRetry','重试','pill')}</div>`;
 if(!layer.genres?.length)return '<div class="empty"><b>当前媒体库暂无类型</b></div>';
 return `<div class="embyGenreGrid">${layer.genres.map((row,i)=>`<button class="embyGenreTile" data-act="embyGenre:${encodeURIComponent(row.Id)}"><span class="embyGenreMosaic" data-mosaic="${i}">${embyMosaic(row)}</span><strong>${escapeText(row.Name||'未命名类型')}</strong></button>`).join('')}</div>`;
}
function embySortMenu(layer){
 const selected=embySortKey(layer.sortBy);
 const buttons=EMBY_SORTS.map(([key,,label])=>{
  const active=selected===key;
  const arrow=active?(layer.sortOrder==='Descending'?' ↓':' ↑'):'';
  return act('embySort:'+key,`<span aria-hidden="true">${active?'✓':''}</span>${label}${arrow}`,'','','aria-pressed="'+active+'"');
 });
 return `<div data-browse-panel="sort" hidden><button type="button" class="browseDismiss" aria-label="收起排序"></button><div class="browseSort" role="group" aria-label="排序"><small>排序</small>${buttons.join('')}</div></div>`;
}
function embyBrowseHeader(layer){
 const views=[{Id:'',Name:'全部媒体'},...(layer.libraries||[])],current=views.find(v=>v.Id===(layer.libraryId||''));
 const catalog=({movies:'电影',tvshows:'剧集'})[String(current?.CollectionType||'').toLowerCase()]||'全部';
 const folders=layer.browseMode==='folders';
 const toggle=(key,html,label)=>`<button type="button" data-browse-toggle="${key}" aria-expanded="false" aria-label="${label}">${html}</button>`;
 const segment=(mode,text,on)=>act('embyMode:'+mode,text,'','','aria-pressed="'+on+'"');
 const menu='<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.85"><path d="M4 6h16M4 12h16M4 18h16"/></svg>';
 const types=[['','全部'],['Movie','电影'],['Series','剧集'],['Episode','单集'],['Video','其他视频']];
 const filter=types.find(([value])=>value===layer.type)?.[1];
 const genres=layer.browseMode==='genres';
 const title=escapeText(layer.genre||layer.title||current?.Name||'全部媒体');
 const actions=genres?'':toggle('search',icon('search',21),'搜索')+toggle('sort',menu,'排序');
 return `<div class="embyBrowseTools">
  <div class="browseBar">${act(layer.stack?.length?'embyUp':'back',icon('back',21),'','返回')}${toggle('libraries',`<b>${title}</b><span aria-hidden="true"></span>`,'媒体库菜单')}${actions}</div>
  <div class="browseSegments" role="group" aria-label="浏览方式">${segment('catalog',catalog,!genres&&!folders)}${segment('genres','类型',genres)}${segment('folders','文件夹',folders)}</div>
  ${genres?'':embySortMenu(layer)}
  <div data-browse-panel="search" hidden><form id="embySearchForm"><label class="bar">${icon('search',18)}<input id="embySearch" type="search" enterkeyhint="search" autocomplete="off" maxlength="80" placeholder="在当前媒体库搜索" aria-label="搜索 Emby" value="${escapeText(layer.keyword||'')}"><button type="submit">搜索</button>${layer.keyword?act('embyClear','清空','','','type="button"'):''}</label></form></div>
  <div data-browse-panel="libraries" hidden><div class="browseLibraries">${views.map(v=>act('embyLibrary:'+encodeURIComponent(v.Id),escapeText(v.Name||'未命名媒体库'),'','','aria-pressed="'+(current===v)+'"')).join('')}</div><div class="browseAccount">${genres?'':toggle('types',layer.type?'媒体类型 · '+filter:'媒体类型','媒体类型筛选')}<span>${escapeText(embyProfile.serverName||embyProfile.userName||'')}</span>${act('embySignOutPage','退出登录')}</div></div>
  <div data-browse-panel="types" hidden>${types.map(([value,label])=>act('embyType:'+value,label,'','','aria-pressed="'+((layer.type||'')===value)+'"')).join('')}</div>
  ${layer.keyword?`<div class="browseContext">${layer.keyword?act('embyClear','搜索：'+escapeText(layer.keyword)+' ×','','清空搜索'):''}</div>`:''}
 </div>`;
}
function embyBindBrowse(page,layer){
 const bar=page?.querySelector?.('.embyBrowseTools');if(!bar)return;
 const setPanel=key=>{
  bar.querySelectorAll('[data-browse-panel]').forEach(el=>el.hidden=el.dataset.browsePanel!==key);
  bar.querySelectorAll('[data-browse-toggle]').forEach(el=>el.setAttribute('aria-expanded',String(el.dataset.browseToggle===key)));
  if(key==='search')bar.querySelector('#embySearch')?.focus();
 };
 if(layer.focusSearch){layer.focusSearch=false;setPanel('search')}
 bar.onclick=e=>{
  const button=e.target.closest('button');if(!button||button.type==='submit'&&!button.dataset.act)return;
  setPanel(button.getAttribute('aria-expanded')==='false'?button.dataset.browseToggle:null);
 };
}
const embyPagingStops=new WeakMap();
function embyStopPaging(layer){
 embyPagingStops.get(layer)?.();embyPagingStops.delete(layer);
}
function embyPagingContent(layer){
 if(layer.loadingMore)return '<i class="embyPagingBusy" role="status" aria-label="正在加载下一页"></i>';
 if(layer.moreError)return `<span class="hint">加载失败</span>${act('embyMore','重试','pill')}`;
 return '';
}
function embyCatalogCards(rows){return rows.map(item=>embyCard(item,{home:true,kind:'catalog'})).join('')}
// Keep the active scroll surface and existing images alive while the request is in flight.
function embyAppendPage(layer){
 const page=popup.querySelector?.('.embyCatalog');
 if(page?.__browseLayer!==layer)return false;
 const grid=page.querySelector('#embyBody > .grid'),tail=page.querySelector('.embyPaging');
 if(!grid||!tail||grid.childElementCount>layer.items.length)return false;
 const added=layer.items.slice(grid.childElementCount);
 if(added.length){
  const batch=document.createElement('template');batch.innerHTML=embyCatalogCards(added);
  const cards=Array.from(batch.content.children);
  grid.append(batch.content);cards.forEach(card=>embyBindImages(card));
 }
 tail.innerHTML=embyPagingContent(layer);
 embyAutoMore(page,layer);
 return true;
}
function embyAutoMore(page,layer){
 embyStopPaging(layer);
 const marker=page.querySelector('.embyPaging');
 if(!marker||layer.home!==false||!layer.items?.length||!layer.hasMore||layer.loading||layer.loadingMore||layer.moreError||layer.browseMode==='genres')return;
 const seq=layer.seq||0,auth=embyAuthSeq;
 const check=()=>{
  if(!marker.isConnected||!embyValid(layer,seq,auth)||layer.loading||layer.loadingMore||!layer.hasMore||layer.moreError)return;
  if(popup.clientHeight>0&&popup.scrollHeight-popup.scrollTop-popup.clientHeight<=420)void embyMore(layer);
 };
 popup.addEventListener?.('scroll',check,{passive:true});
 // A short page may not scroll. Check after showLayer restores the scroll offset.
 const timer=setTimeout(check,0);
 embyPagingStops.set(layer,()=>{
  clearTimeout(timer);
  popup.removeEventListener?.('scroll',check);
 });
}
function embyHomeLayer(layer,retainedPage){
 if(!embyCurrent(layer))return;
 if(layer.checkingProfile){
  popup.innerHTML=`<div class="page embyPage embyStreamPage" aria-busy="true">${header('Emby')}</div>`;
  return;
 }
 if(!native||!embyProfile?.configured){
  popup.innerHTML=`<div class="page embyLoginPage">${header('Emby')}<div class="about"><p>${!native?'网页预览不能连接 Emby，请在 iPhone 应用里登录自己的 Emby 服务器。':'连接自己的 Emby 服务器，浏览电影、剧集与分季。无需 TMDB 密钥，元数据直接来自 Emby。'}</p></div>
   <div id="embyBox">${embyLoginForm()}</div></div>`;
  embyBindSettings($('#embyBox'),layer);return;
 }
 if(layer.resumePreviewLoad){
  layer.resumePreviewLoad=false;
  if(!layer.homeLoadingComplete){void embyLoadViews(layer,!!layer.homeLoaded);return}
 }
 if(layer.searchMode){embyGlobalSearchLayer(layer);return}
 const isHome=layer.home!==false,items=layer.items||[];
 if(isHome)layer.homeShelves?.forEach((slot,index)=>{
  if(slot.pendingSort&&!slot.fetching)void embyResolveShelf(layer,index,slot);
 });
 let body='';
 if(layer.loading)body=isHome?(layer.homeSkeletonVisible?embyHomeSkeleton(layer):''):'<div class="empty loading" role="status">加载中…</div>';
 else if(layer.error)body=`<div class="empty">${icon('info',32)}<b>${escapeText(layer.error)}</b>${act('embyRetry','重试','pill')}</div>`;
 else if(!isHome&&layer.browseMode==='genres')body=embyGenreGrid(layer);
 else if(!isHome)body=items.length?`<div class="grid">${embyCatalogCards(items)}</div>`:
  `<div class="empty"><b>${layer.keyword||layer.type||layer.genre?'没有符合条件的媒体':'媒体库暂无内容'}</b></div>`;
 else{
  const shelves=layer.homeShelves||[],failed=shelves.filter(s=>s.failed);
  const resume=layer.resumeConfirmed||layer.resumeItems?.length?layer.resumeItems:items.filter(row=>embyResumeSeconds(row)>0).slice(0,10);
  const recent=layer.recentItems||[];
  if(layer.recentFailed)failed.push({view:{Name:'最近更新'}});
  const highlights=[...new Map((shelves.length?shelves.flatMap(s=>s.items||[]):items).map(item=>[item.Id,item])).values()]
   .filter(item=>item.Type==='Series'||embyIsPlayable(item))
   .sort((a,b)=>String(b.DateCreated||'').localeCompare(String(a.DateCreated||'')));
  const pending=layer.recentLoading||shelves.some(s=>s.loading),complete=!!layer.homeLoadingComplete||(!layer.loading&&!pending&&!layer.resumeLoading);
  if(layer.heroBatch!==shelves){layer.heroBatch=shelves;layer.heroMarkup=''}
  if(!layer.heroMarkup&&(highlights.length||!shelves.some(s=>s.loading)))
   layer.heroMarkup=embyHomeHero(highlights.length?highlights:resume,layer);
  const hero=layer.heroMarkup||(!complete&&(pending||layer.resumeLoading)?embyHomeHeroSkeleton():'');
  const views=embyHomeViews(layer.libraries,shelves);
  const resumeShelf=resume.length?embyHomeShelf('继续观看',resume,'resume','',null,'resume'):
   layer.resumeLoading&&!layer.resumeConfirmed?embyHomeLoadingShelf('继续观看','resume',3,'resume'):'';
  const rows=shelves.map(s=>s.items?.length?embyHomeShelf(s.view?.Name||'媒体库',s.items,'library',
   s.view?'embyLibrary:'+encodeURIComponent(s.view.Id):'embyOpenAll',s.total,s.view?.Id||'recent-library'):
   s.loading?embyHomeLoadingShelf(s.view?.Name||'正在读取媒体库','library',4,s.view?.Id||'recent-library'):'').join('');
  const problems=failed.length?`<div class="embyShelfError"><span>${escapeText(failed.map(s=>s.view?.Name||'媒体库').join('、'))} 暂时无法读取</span>${act('embyRetry','重试','pill')}</div>`:'';
  const latest=recent.length?embyHomeShelf('最近更新',recent.slice(0,EMBY_SHELF_SIZE),'recent','embyRecent',null,'recent'):
   layer.recentLoading?embyHomeLoadingShelf('最近更新','recent',5,'recent'):'';
  body=hero+resumeShelf+views+problems+latest+rows;
  if(complete&&!items.length&&!failed.length)body+='<div class="empty"><b>媒体库暂无内容</b></div>';
  if(!layer.homeDidReveal&&(items.length||complete||shelves.some(s=>!s.loading&&!s.failed))){
   layer.homeDidReveal=true;body=`<div class="embyHomeContent embyHomeContentArrive">${body}</div>`;
  }else if(layer.homeDidReveal)body=`<div class="embyHomeContent">${body}</div>`;
 }
 const controls=isHome?'':embyBrowseHeader(layer);
 const more=!isHome&&items.length&&layer.browseMode!=='genres'&&!layer.loading&&!layer.error?
  `<div class="embyPaging">${embyPagingContent(layer)}</div>`:'';
 const shelfScroll=new Map();
 if(isHome)popup.querySelectorAll?.('.embyShelfScroll').forEach(node=>{const key=node.dataset?.scrollKey;if(key)shelfScroll.set(key,node.scrollLeft||0)});
 const markup=`<div class="page extLibrary embyPage ${isHome?'embyStreamPage':'embyCatalog'}">${isHome?embyHomeIntro():''}
  ${controls}<div id="embyBody" aria-live="${isHome?'off':'polite'}">${body}${isHome?'':more}</div>
</div>`;
 const previousPreview=isHome&&embyReadyPreview(layer);
 if(isHome&&popup.replaceChildren&&typeof document!=='undefined'&&document.createElement)embyPatchHome(layer,markup,retainedPage);
 else {
  // 同一工具栏下只替换列表，避免首屏回包打断输入或中文组词。
  const old=popup.querySelector?.('.embyCatalog'),bodyNode=old?.querySelector?.('#embyBody');
  if(!isHome&&old?.__browseLayer===layer&&old.__browseHeader===controls&&bodyNode&&typeof document.createElement==='function'){
   const stage=document.createElement('div');stage.innerHTML=markup;
   bodyNode.replaceWith(stage.querySelector('#embyBody'));
  }else popup.innerHTML=markup;
 }
 const page=popup.querySelector?.('.embyPage');
 if(!isHome&&page){page.__browseLayer=layer;page.__browseHeader=controls;embyBindBrowse(page,layer);embyAutoMore(page,layer)}
 if(page)page.__detailOwner=embyHomeMemoryKey();
 const form=$('#embySearchForm');if(form)form.onsubmit=e=>{e.preventDefault();const field=$('#embySearch');field?.blur?.();embySearch(layer,field?.value||'')};
 if(isHome){
  popup.querySelectorAll?.('.embyShelfScroll').forEach(node=>{const key=node.dataset?.scrollKey;if(key&&shelfScroll.has(key)&&node.scrollLeft!==shelfScroll.get(key))node.scrollLeft=shelfScroll.get(key)});
  const preview=embyRestoreSearchHero(layer)||previousPreview;
  embyFocusBind(layer,!!retainedPage);embyPreviewAttach(layer,preview);
 }
 embyBindImages();
}
// This budget covers retained images, not the WebView's own HTTP or display caches.
const embyImageCache=new Map(),embyImageFlights=new Map();
const EMBY_IMAGE_LIMIT=6,EMBY_IMAGE_BYTES=24*1024*1024,EMBY_IMAGE_COUNT=32;
let embyImageEpoch=0,embyImageBusy=0;
function embyClearImageCaches(){
 embyFocusReset();
 if(typeof embyDetailFrame!=='undefined'&&embyDetailFrame)embyDetailDrop(embyDetailFrame);
 ++embyImageEpoch;embyImageCache.clear();
 for(const job of embyImageFlights.values()){job.cancel?.();job.resolve(null)}
 embyImageFlights.clear();embyImageBusy=0;
}
function embyImageCacheRead(key){
 const hit=embyImageCache.get(key);if(!hit)return null;
 embyImageCache.delete(key);
 if(hit.until<=Date.now())return null;
 embyImageCache.set(key,hit);return hit.image;
}
// A protected LRU inside the existing budget. Large hero frames can use
// unused space, but cannot evict the most recent shelf thumbnails first.
const EMBY_SHELF_BYTES=12*1024*1024,EMBY_SHELF_COUNT=18;
function embyImageCacheWrite(key,image,shelf=false){
 const size=image.naturalWidth*image.naturalHeight*4+image.src.length*2;
 if(!key||!size||size>EMBY_IMAGE_BYTES)return;
 const now=Date.now();
 embyImageCache.delete(key);embyImageCache.set(key,{image,size,shelf,until:now+120000});
 let bytes=0;
 for(const [k,v] of embyImageCache){if(v.until<=now)embyImageCache.delete(k);else bytes+=v.size}
 if(embyImageCache.size<=EMBY_IMAGE_COUNT&&bytes<=EMBY_IMAGE_BYTES)return;
 let reserved=0;
 const keep=new Set();
 for(const [k,v] of [...embyImageCache].reverse()){
  if(v.shelf&&keep.size<EMBY_SHELF_COUNT&&reserved+v.size<=EMBY_SHELF_BYTES){keep.add(k);reserved+=v.size}
 }
 for(const [k,v] of embyImageCache){
  if(embyImageCache.size<=EMBY_IMAGE_COUNT&&bytes<=EMBY_IMAGE_BYTES)break;
  if(!keep.has(k)){embyImageCache.delete(k);bytes-=v.size}
 }
}
// A detached image never holds a removed page. Share its direct request and native fallback.
function embyDecodeImage(job,src){
 return new Promise(resolve=>{
  const image=new Image();image.decoding='async';image.referrerPolicy='no-referrer';
  image.fetchPriority=job.priority<1?'high':job.priority===1?'auto':'low';
  let done=false;
  const finish=ok=>{
   if(done)return;done=true;clearTimeout(timer);job.cancel=null;
   image.onload=image.onerror=null;
   if(!ok)image.removeAttribute('src');resolve(ok?image:null);
  };
  job.cancel=()=>finish(false);
  const timer=setTimeout(job.cancel,15000);
  image.onerror=job.cancel;
  image.onload=async()=>{
   try{await image.decode?.()}catch(_){/* Some WebKit versions reject an already drawable image. */}
   finish(image.complete&&image.naturalWidth>0);
  };
  image.src=src;
 });
}
async function embyRunImage(job){
 const current=()=>embyImageFlights.get(job.key)===job&&job.valid.some(check=>check());
 let image=null;
 try{
  if(!current())return;
  // Dynamic detail tiles must be canvas-readable as soon as they are visible.
  // Use one request in the normal case, keeping the existing queue and fallback.
  if(!job.readable)image=await embyDecodeImage(job,job.src);
  if(!image&&current()){
   const reply=await embyBridge('embyImage',job.request);
   if(current()&&reply?.ok&&reply.data&&/^image\/[a-z0-9.+-]+$/i.test(reply.mime)){
    image=await embyDecodeImage(job,'data:'+reply.mime+';base64,'+reply.data);
   }
  }
  if(!image&&job.readable&&current())image=await embyDecodeImage(job,job.src);
  if(image&&current())embyImageCacheWrite(job.key,image,job.posters.some(({img,valid})=>valid()&&img.closest('.embyHomeTile:nth-child(-n+3)')));
 }finally{
  if(embyImageFlights.get(job.key)===job){
   embyImageFlights.delete(job.key);--embyImageBusy;job.resolve(image);embyPumpImages();
  }
 }
}
// Re-evaluate queued shelf requests at dispatch, including shared posters
// that are visible in a second row after a fast vertical or horizontal swipe.
function embyQueuedPriority(job){
 if(!job.posters.length)return job.priority;
 let best=job.fixedPriority;
 for(const {img,valid} of job.posters){
  if(!valid())continue;
  const r=img.getBoundingClientRect();
  const dx=Math.max(0,-r.right,r.left-innerWidth),dy=Math.max(0,-r.bottom,r.top-innerHeight);
  if(!dx&&!dy&&r.width&&r.height)return Math.min(best,.75);
  best=Math.min(best,2+(dy+dx*3)/Math.max(1,innerHeight));
 }
 return best;
}
function embyPumpImages(){
 if(embyImageBusy>=EMBY_IMAGE_LIMIT)return;
 const pending=[];
 for(const job of embyImageFlights.values())if(!job.started){
  if(!job.valid.some(check=>check())){embyImageFlights.delete(job.key);job.resolve(null);continue}
  job.priority=embyQueuedPriority(job);pending.push(job);
 }
 pending.sort((a,b)=>a.priority-b.priority);
 for(const job of pending){
  if(embyImageBusy>=EMBY_IMAGE_LIMIT)break;
  job.started=true;++embyImageBusy;void embyRunImage(job);
 }
}
function embyImageFlight(key,src,request,priority,valid,readable=false,poster=null){
 let job=embyImageFlights.get(key);
 if(!job){
  job={key,src,request,priority,readable,valid:[],posters:[],fixedPriority:Infinity};
  job.promise=new Promise(resolve=>{job.resolve=resolve});
  embyImageFlights.set(key,job);Promise.resolve().then(embyPumpImages);
 }
 job.valid.push(valid);
 if(poster)job.posters.push({img:poster,valid});
 else job.fixedPriority=Math.min(job.fixedPriority,priority);
 job.priority=Math.min(job.priority,priority);return job.promise;
}
// Watch the shelf vertically, then prefetch one card beyond its clipped horizontal viewport.
function embyWatchPoster(img,start){
 const shelf=img.closest('.embyShelfScroll');
 if(typeof IntersectionObserver!=='function'){start(1);return}
 const target=shelf||img;
 if(shelf){
  img.__posterStart=start;
  if(shelf.__watchPosters)return;
  shelf.__watchPosters=true;
 }
 const posters=shelf?.parentElement?.dataset?.shelf;
 const homeRow=(posters==='recent'||posters==='library')&&popup.contains?.(shelf);
 // #overlay clips its children. A margin on the window alone cannot
 // extend through that clip. Measure two rows at the current tile width.
 const ahead=homeRow?Math.ceil(2*(Math.min(180,Math.max(98,innerWidth*.315))*1.5+108)):480;
 let watching=true;
 const begin=()=>{
  if(!watching)return;
  watching=false;observer.disconnect();
  if(!target.isConnected)return;
  const check=()=>{
   const bounds=shelf?.getBoundingClientRect();
   let remaining=false;
   for(const node of shelf?shelf.querySelectorAll('img[data-emby-image]'):[img]){
    const run=shelf?node.__posterStart:start;if(!run)continue;
    const r=node.getBoundingClientRect();
    if(shelf&&(r.left>bounds.right+180||r.right<bounds.left-180)){remaining=true;continue}
    node.__posterStart=null;
    run(r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth?1:2);
   }
   if(!remaining)shelf?.removeEventListener('scroll',check);
  };
  shelf?.addEventListener('scroll',check,{passive:true});check();
 };
 const observer=new IntersectionObserver(entries=>{
  if(!target.isConnected||entries.some(entry=>entry.isIntersecting))begin();
 },{root:homeRow?popup:null,rootMargin:`320px 0px ${ahead}px`});
 observer.observe(target);
 // Bind all siblings before the initial pass, without waiting for a scroll event.
 if(homeRow)Promise.resolve().then(()=>{
  if(!watching||!shelf.isConnected)return;
  const r=shelf.getBoundingClientRect();
  if(r.bottom>=-320&&r.top<=innerHeight+ahead)begin();
 });
}
function embyWarmRail(rail){
 if(rail.__warmArt)return;
 const arts=Array.from(rail.children,slide=>slide.querySelector('.embyFocusArt'));
 const retained=arts.findIndex(img=>img?.__artDone);
 let current=rail.__focusCurrent??(retained>=0?retained:Math.max(0,arts.findIndex(img=>img?.loading==='eager')));
 const start=(i,priority)=>{
  const img=arts[i];if(!img||img.__artDone)return;
  img.setAttribute('fetchpriority',priority);
  if(img.__artStart){const run=img.__artStart;img.__artStart=null;img.loading='eager';run()}
 };
 const pump=()=>{
  if(!rail.isConnected)return;
  const n=arts.length;
  start(current,'high');
  if(n>1)start((current+1)%n,'auto');
  if(n>2)start((current+n-1)%n,'auto');
  if(arts.some(img=>img&&!img.__artDone&&!img.__artStart))return;
  const i=arts.findIndex(img=>img?.__artStart);if(i>=0)start(i,'low');
 };
 rail.__warmArt=i=>{current=i;pump()};
 for(const img of arts)if(img)img.__artFinish=()=>{if(!img.__artDone){img.__artDone=true;Promise.resolve().then(pump)}};
 pump();
}
// A text-only hero must finish opening with the *same* title. Decode and
// navigation can finish in either order; never let a stale mark win the race.
async function embyDecodeEntryLogo(img,valid){
 const src=img.src,frame=typeof embyDetailFrame==='undefined'?null:embyDetailFrame;
 try{await img.decode?.()}catch(_){return}
 const reveal=()=>{
  if(!valid()||img.src!==src||img.hidden||!img.complete||!img.naturalWidth||!img.naturalHeight)return;
  const layer=popup.firstElementChild?.__detailLayer;
  if(!layer?.entryText||!embyCurrent(layer)||layer.id!==img.dataset.item)return;
  if(frame){
   if(frame.layer!==layer||!embyDetailHere(frame)||frame.phase==='leaving')return;
   if(frame.phase){frame.revealEntryLogo=reveal;return}
  }
  img.classList.add('ready');
 };
 reveal();
}
// Flush only after entry or a cancelled back gesture has reached rest.
function embyFinishEntryLogo(frame){
 if(frame.phase||!embyDetailHere(frame))return;
 frame.revealHomeLogo?.();frame.revealHomeLogo=null;
 frame.revealEntryLogo?.();frame.revealEntryLogo=null;
}
// Home only. Explicit animations survive the move between the native slide
// and the pinned captions without replaying every time the rail recenters.
function embyRevealHomeMark(img,valid){
 const label=img.parentElement,src=img.src;
 const current=()=>valid()&&!img.hidden&&img.parentElement===label&&img.src===src;
 const show=()=>{
  if(!current()||label.classList.contains?.('hasLogo'))return;
  const f=typeof embyDetailFrame!=='undefined'&&embyDetailFrame;
  if(f?.phase&&f.layer.entryText&&f.zoom?.focus&&f.zoom.button.contains(img)){
   f.revealHomeLogo=()=>{if(current())label.classList.add('hasLogo')};return;
  }
  const text=label.querySelector?.('strong');
  label.classList.add('hasLogo');
  if(!text?.animate||!img.animate||!popup.contains?.(label)||window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)return;
  label.classList.add('embyMarkMix');
  let outgoing,incoming;
  const finish=()=>{
   if(img.__homeMark!==finish)return;
   img.__homeMark=null;label.classList.remove('embyMarkMix');
   outgoing?.cancel();incoming?.cancel();
  };
  img.__homeMark=finish;
  try{
   // Fade the fallback text out before the decoded wordmark becomes legible.
   // Keep the overall 360 ms handoff, but shorten the readable overlap.
   const time={duration:360,easing:'linear'};
   outgoing=text.animate([{opacity:1,filter:'none'},{opacity:.72,filter:'blur(.4px)',offset:.15},
    {opacity:.16,filter:'blur(1.6px)',offset:.32},{opacity:0,filter:'blur(2px)',offset:.44},{opacity:0,filter:'blur(2px)'}],time);
   incoming=img.animate([{opacity:0},{opacity:0,offset:.25},{opacity:.34,offset:.4},
    {opacity:.71,offset:.55},{opacity:.94,offset:.78},{opacity:1}],time);
   incoming.onfinish=incoming.oncancel=finish;
  }catch(_){finish()}
 };
 // The shared loader predecodes its source; also wait for the displayed
 // element to be drawable. A stale or failed decode leaves plain text.
 if(img.decode)img.decode().then(()=>{if(img.complete&&img.naturalWidth&&img.naturalHeight)show()},()=>{});
 else show();
}
function embyBindImages(root=popup){
 if(typeof root.querySelectorAll!=='function')return;
 const requests=new Map(),auth=embyAuthSeq,rails=new Set(),owner=embyHomeMemoryKey(),epoch=embyImageEpoch;
 root.querySelectorAll('.embyPage img,.embyDetail img').forEach(img=>{
  if(img.classList.contains('embyPreviewArt'))return;
  const home=img.dataset?.embyImage==='1';
  if(home&&img.__homeBound)return;
  if(home)img.__homeBound=true;
  const rail=home&&img.classList.contains('embyFocusArt')&&img.closest?.('.embyFocusRail');
  const user=rail&&embyHomeMemoryKey();
  const entryLogo=img.classList.contains('embyDetailLogo')&&img.parentElement?.classList.contains('embyTextEntry');
  const failed=()=>{
   img.__artFinish?.();
   if(entryLogo)img.classList.remove('ready');
   img.hidden=true;
   if(rail)img.parentElement?.querySelector?.('.embyPreview')?.__drop?.();
   if(home&&img.classList.contains('embyFocusLogo')){
    img.__homeMark?.();img.parentElement?.classList.remove('hasLogo');
   }
   else img.parentElement?.classList.add('embyImageFailed');
   if(rail)embyFocusReady(rail);
   if(img.classList.contains('embyDetailHD'))embyDetailToneSync(img.closest?.('.embyDetail'));
  };
  if(!home){img.onerror=failed;return}
  const identity=img.dataset.choices;
  const valid=()=>auth===embyAuthSeq&&epoch===embyImageEpoch&&owner===embyHomeMemoryKey()&&img.isConnected&&identity===img.dataset.choices;
  const managed=owner&&typeof Image==='function'&&img.closest?.('.embyStreamPage,.embyCatalog:not(.embyGlobalSearch)');
  let choices;
  try{choices=JSON.parse(img.dataset.choices)}catch(_){failed();return}
  const poster=managed&&img.closest?.('[data-shelf="recent"],[data-shelf="library"]')?img:null;
  const resume=managed&&img.closest?.('[data-shelf="resume"]');
  const first=resume&&img.closest('button.embyTile:nth-child(-n+2)');
  let index=0,generation=0,cached=false,priority=1,preview='';
  img.onload=()=>{
   if(!valid())return;
   if(resume){
    if(preview&&img.src===preview)return;
    if(!cached&&!preview)img.classList.add('embyResumeArrive');
    if(first)embyResumeSaveImage(img);
    preview='';
   }
   let deferLive=false;
   if(user&&img.parentElement&&rail.firstElementChild===img.parentElement&&user===embyHomeMemoryKey()){
    const preview=img.parentElement.querySelector('.embyPreview');
    deferLive=!!preview?.__deferLive?.();
    if(!deferLive)preview?.__finish();
    if(!cached||JSON.stringify(embyPreviewRead()?.card)!==img.parentElement.dataset.heroCard)void embyPreviewSave(img,user,auth);
   }
   img.__artFinish?.();
   img.hidden=false;img.parentElement?.classList.remove('embyImageFailed');
   if(entryLogo)void embyDecodeEntryLogo(img,valid);
   else if(img.classList.contains('embyDetailHD')||img.classList.contains('embyDetailLogo')){
    const src=img.src;
    const reveal=()=>{
     if(!valid()||src!==img.src||!img.naturalWidth)return;
     img.classList.add('ready');
     if(img.classList.contains('embyDetailHD'))embyDetailToneSync(img.closest?.('.embyDetail'));
    };
    if(img.decode)img.decode().then(reveal,reveal);else reveal();
   }
   if(img.classList.contains('embyFocusLogo'))embyRevealHomeMark(img,valid);
   if(!deferLive&&img.classList.contains('embyFocusArt'))img.parentElement?.classList.add('hasFocusArt');
   if(rail&&!deferLive)embyFocusReady(rail,img);
  };
  const next=()=>{
   if(!valid())return;
   const choice=choices[index++];
   if(!choice){failed();return}
   const {src,item,kind,tag}=choice;
   Object.assign(img.dataset,{item,kind,tag});
   if(managed){
    const request={itemId:item,imageKind:kind,tag,width:Number(img.dataset.width)};
    // Read the first dynamic hero once for display, glass and the next launch.
    const firstHero=rail&&rail.firstElementChild===img.parentElement;
    const readable=!!(native&&tag&&(first||embyHomeBackgroundMode()==='dynamic'&&(firstHero||img.closest?.('button.embyTile[data-act^="embyItem:"] .poster'))));
    const key=JSON.stringify([owner,item,kind,tag,request.width,src,readable]);
    const turn=++generation,live=()=>valid()&&turn===generation;
    const hit=embyImageCacheRead(key);cached=!!hit;
    if(first&&!hit&&index===1){
     const slot=embyResumeImageSlot(img,choice);
     preview=slot?.row.images[slot.index]||'';
     if(preview){
      img.loading='eager';img.onerror=()=>{if(live()&&img.src===preview)preview=''};img.src=preview;
     }
    }
    const show=image=>{
     if(!live())return;
     if(!image){if(!preview)next();return}
     img.onerror=()=>{
      if(!live())return;
      if(embyImageCache.get(key)?.image===image)embyImageCache.delete(key);
      if(hit)index--;next();
     };
     img.loading='eager';img.src=image.src;
    };
    if(hit)show(hit);
    else embyImageFlight(key,src,request,rail&&img.getAttribute('fetchpriority')==='high'?0:priority,live,readable,poster).then(show);
    return;
   }
   img.onerror=async()=>{
    img.onerror=null;
    if(!valid())return;
    let job=requests.get(src);
    if(!job){
     job=embyBridge('embyImage',{itemId:item,imageKind:kind,tag,width:Number(img.dataset.width)});
     requests.set(src,job);
    }
    try{
     const reply=await job;
     if(!valid())return;
     if(!reply?.ok||!reply.data||!/^image\/[a-z0-9.+-]+$/i.test(reply.mime)){next();return}
     img.onerror=next;
     img.src=`data:${reply.mime};base64,${reply.data}`;
    }catch(_){next()}finally{if(requests.get(src)===job)requests.delete(src)}
   };
   img.src=src;
  };
  if(rail){img.__artStart=next;rails.add(rail)}
  else if(first&&img.getBoundingClientRect().top<innerHeight&&img.getBoundingClientRect().bottom>0&&img.getBoundingClientRect().right>0&&img.getBoundingClientRect().left<innerWidth){
   priority=.5;next();
  }
  else if(managed&&img.closest('.embyShelfScroll,.grid'))embyWatchPoster(img,p=>{priority=p;next()});
  else next();
 });
 rails.forEach(embyWarmRail);
}
function embyTypeName(item){return ({Movie:'电影',Series:'剧集',Episode:'单集',Season:'季',Video:'视频',MusicVideo:'音乐视频'})[item?.Type]||'文件夹'}
function embyCard(item,opts={}){
 const poster=embyPoster(item),runtime=embyRuntime(item),resume=embyResumeSeconds(item);
 const wide=opts.kind==='resume',rating=Number(item.CommunityRating),episodes=Number(item.RecursiveItemCount);
 const name=wide&&item.SeriesName?item.SeriesName:item.Name;
 const episode=wide&&item.Type==='Episode'&&item.IndexNumber?`${item.ParentIndexNumber!=null?(item.ParentIndexNumber===0?'特别篇':'第 '+item.ParentIndexNumber+' 季')+' · ':''}第 ${item.IndexNumber} 集`:'';
 const left=Number(item.RunTimeTicks)/1e7-resume;
 const meta=opts.home?(wide?[episode||(left>0&&resume>0?`剩余 ${time(Math.ceil(left))}`:resume>0?`已看 ${time(resume)}`:'')]:[embyYear(item)]):
   [embyYear(item),runtime?runtime+' 分钟':'',resume?'继续 '+time(resume):'',embyTypeName(item)];
 const searchCard=opts.kind==='search';
 if(searchCard&&item.Type==='Series'&&Number.isSafeInteger(episodes)&&episodes>0)meta.push(episodes+'集');
 const badges=opts.home&&!wide&&!searchCard?`<span class="embyPosterBadges">${rating>0&&rating<=10?`<i class="embyRating">${opts.kind==='catalog'?'':'★ '}${rating.toFixed(1)}</i>`:''}${item.Type==='Series'&&Number.isSafeInteger(episodes)&&episodes>0?`<i class="embyCountBadge">${episodes} 集</i>`:''}</span>`:'';
 const supported=embyIsPlayable(item)||embyIsFolder(item);
 const image=opts.home?embyHomeImage(item,wide?['Backdrop','Primary']:['Primary','Backdrop'],wide?(opts.resumeWidth||540):300):
  (poster?`<img src="${escapeText(poster)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:'');
 const pct=Number(item.RunTimeTicks)>0?resume*1e9/item.RunTimeTicks:Number(item.UserData?.PlayedPercentage);
 const track=wide&&pct>0?`<span class="embyResumeTrack"><i style="width:${Math.min(100,pct)}%"></i></span>`:'';
 const body=`<div class="poster"><span class="posterFallback">${icon(embyIsPlayable(item)?'play':'library',22)}</span>${image}${badges}${track}</div><strong>${escapeText(name||'未命名')}</strong><small>${escapeText(meta.filter(Boolean).join(' · '))}</small>`;
 return supported?act('embyItem:'+encodeURIComponent(item.Id),body,'tile embyTile'+(opts.home?' embyHomeTile':'')):`<div class="tile embyTile${opts.home?' embyHomeTile':''}" aria-disabled="true">${body}</div>`;
}

/* ---------- 独立详情：只使用 Emby ID 与 Emby 元数据 ---------- */
function embyFindItem(layer,id){
 return [layer?.item,layer?.selectedEpisode,...(layer?.items||[]),...(layer?.recentItems||[]),...(layer?.heroItems||[]),...(layer?.episodes?.items||[])].find(row=>row?.Id===id);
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
function embyRevealRow(wrap,el){
 if(!wrap||!el||typeof wrap.scrollLeft!=='number'||typeof wrap.getBoundingClientRect!=='function')return;
 const box=wrap.getBoundingClientRect(),row=el.getBoundingClientRect();
 if(!box.width)return;
 if(row.left<box.left)wrap.scrollLeft=Math.max(0,wrap.scrollLeft-(box.left-row.left));
 else if(row.right>box.right)wrap.scrollLeft+=row.right-box.right;
}
function embyRevealEpisode(layer){
 const el=popup.querySelector?.('.embyEp.current,.embyEpCard.current');
 if(!el)return false;
 const wrap=el.closest?.('.embyEpCards')||popup.querySelector?.('.embyRangeRow');
 const range=popup.querySelector?.('.embyRangeRow');
 if(wrap)embyRevealRow(wrap,el);
 if(range)embyRevealRow(range,range.querySelector('.embyRange.current'));
 if(layer)layer.scroll=popup.scrollTop;
 return true;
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
function embyOpenItem(layer,id,button){
 if(!embyCurrent(layer)||(layer.searchMode&&!embySearchOwned(layer)))return;
 const cached=layer.home!==false&&layer.previewItem?.Id===id&&layer.previewOwner===embyHomeMemoryKey();
 const item=embyFindItem(layer,id)||(cached?layer.previewItem:null);if(!item)return;
 if((cached||layer.loadingViews&&layer.resumeItems?.some(row=>row.Id===id))&&!layer.homeLoadingComplete)layer.resumePreviewLoad=true;
 if(embyIsPlayable(item)||['Series','Season'].includes(item.Type))return openEmbyDetail(layer,item,button);
 if(embyIsFolder(item)){
  if(layer.home===true){
   const shelf=layer.homeShelves?.find(s=>s.items.some(row=>row.Id===item.Id));
   return embyOpenAll(layer,shelf?.view?.Id||'',item);
  }
  return embyOpenFolder(layer,item);
 }
 toast('暂不支持打开此类内容');
}
// openEmbyDetail has already restored the live caption to its own slide.
// Never borrow a neighbouring mark, even for duplicate titles.
function embyEntryLogo(button,item,owner){
 if(!button?.matches?.('.embyFocusSlide'))return null;
 const img=button.querySelector('.embyFocusCopy.hasLogo>.embyFocusLogo');
 if(!img?.complete||!img.naturalWidth||!img.naturalHeight||img.hidden)return null;
 const {item:id,kind,tag}=img.dataset;
 if(kind!=='Logo'||id!==item.Id||!tag||tag!==item.ImageTags?.Logo)return null;
 // Keep the dominant title when a tap interrupts the home crossfade. Use
 // the existing late-logo path if the wordmark is not yet legible.
 if(img.__homeMark){
  const f=typeof embyDetailFrame!=='undefined'&&embyDetailFrame;
  const copy=img.parentElement,word=copy.querySelector('strong'),src=img.src;
  const early=word&&Number(getComputedStyle(img).opacity)<Number(getComputedStyle(word).opacity);
  img.__homeMark();
  if(early&&f?.zoom?.button===button){
   copy.classList.remove('hasLogo');
   f.revealHomeLogo=()=>{if(img.parentElement===copy&&!img.hidden&&img.src===src)copy.classList.add('hasLogo')};
   return null;
  }
 }
 return {img,id,tag,owner,auth:embyAuthSeq,epoch:embyImageEpoch};
}
function embyPlaceEntryLogo(entry,target,owner){
 if(!entry||!target||!owner||entry.owner!==owner||entry.auth!==embyAuthSeq||entry.epoch!==embyImageEpoch)return;
 const {img,id,tag}=entry;
 if(img.dataset.item!==id||img.dataset.tag!==tag||img.dataset.kind!=='Logo'||img.hidden||!img.complete||!img.naturalWidth||!img.naturalHeight)return;
 try{
  const [choice]=JSON.parse(target.dataset.choices);
  if(choice.kind!=='Logo'||choice.item!==id||choice.tag!==tag)return;
  // A new img.src may still require another async decode. Paint synchronously
  // before attaching the detail page; leave the slide intact for dismissal.
  const mark=document.createElement('canvas'),scale=Math.min(1,600/img.naturalWidth,600/img.naturalHeight);
  mark.width=Math.max(1,Math.round(img.naturalWidth*scale));mark.height=Math.max(1,Math.round(img.naturalHeight*scale));
  const ctx=mark.getContext('2d');if(!ctx)return;
  ctx.drawImage(img,0,0,mark.width,mark.height);
  mark.className=target.className+' ready';mark.dataset.choices=target.dataset.choices;
  mark.setAttribute('aria-hidden','true');target.replaceWith(mark);
 }catch(_){/* Keep the normal loader and accessible text fallback. */}
}
// The visible action can temporarily point to a cached card instead of the live slide.
function embyDetailEntry(parent,item,layer,button){
 const page=popup.querySelector?.('.embyPage'),owner=embyHomeMemoryKey();
 if(!page?.matches?.('.embyStreamPage,.embyCatalog')||!owner||page.__detailOwner!==owner||parent.kind!=='embyHome')return null;
 if(parent.searchMode&&(page.__embySearchLayer!==parent||!embySearchOwned(parent)))return null;
 const dynamic=embyHomeBackgroundMode()==='dynamic',homeTone=dynamic?embyHomeTones.get(page)?.color:null;
 if(homeTone&&(embyImage(item,'Primary')||embyImage(item,'Backdrop')))layer.entryTone=[...homeTone];
 const action='embyItem:'+encodeURIComponent(item.Id);
 let source=null,tapped=null,rank=0;
 for(const card of page.querySelectorAll('.embyFocusSlide,.embyTile,.embyHomeHeroSkeleton .embyPreview')){
  if(card.dataset.act!==action)continue;
  const cached=card.matches('.embyPreview.ready')?card:card.querySelector('.embyPreview.ready');
  // The outgoing preview stays .ready during its fade. Never switch a loaded
  // focused poster back to that dimmed, low-resolution thumbnail on tap.
  const live=card.querySelector('.embyFocusArt,.poster img');
  const hasLive=live?.complete&&live.naturalWidth&&!live.hidden&&card.matches('.embyFocusSlide.hasFocusArt');
  const preview=cached&&parent.previewOwner===owner&&parent.previewItem?.Id===item.Id&&
   (!hasLive||(live.dataset.item&&live.dataset.item!==item.Id));
  const img=preview?cached.querySelector('.embyPreviewArt'):live;
  if(!img||img.hidden||!img.complete||!img.naturalWidth)continue;
  if(!preview&&card.dataset.heroCard){
   try{if(JSON.parse(card.dataset.heroCard).Id!==item.Id)continue}catch(_){continue}
  }
  if(card===button)tapped=img;
  const score=(img.dataset.kind==='Primary'?100000:preview?50000:0)+img.naturalWidth;
  if(score>rank){rank=score;source=img}
 }
 // Prefer the best available portrait for the detail still. The moving poster must
 // always use the artwork and geometry of the exact clicked instance.
 const zoom=typeof embyZoomSource==='function'&&embyZoomSource(page,button,action,tapped);
 if(typeof embyDetailCapture!=='function'||!embyDetailCapture(parent,layer,page,zoom))return false;
 // A focused hero must hand off the same composition; other cards can
 // still use a higher quality portrait from elsewhere on the retained page.
 if(tapped)layer.entryLogo=embyEntryLogo(button,item,owner);
 // Reduced motion skips zoom, but cached previews still need a stable title slot.
 if(!layer.entryLogo&&(zoom?.focus||button?.matches?.('.embyFocusSlide,.embyHomeHeroSkeleton .embyPreview')))layer.entryText=true;
 if(zoom?.focus)source=tapped;
 let still=null;
 if(source&&dynamic){
  const carry=()=>{
   const color=embyHomeToneImages.get(source)?.color;if(color)layer.entryTone=[...color];
   if(!still)return;
   embyDetailCarryTone(source,still);
   const current=popup.firstElementChild;
   if(current?.__detailLayer===layer)embyDetailToneSync(current);
  };
  // A second, larger image may still be cross-origin. Seed it from the
  // tapped tile only when both sizes represent the same artwork.
  if(tapped&&tapped!==source&&embySamePosterVersion(tapped,source)){
   embyPosterTonePalette(tapped);embyDetailCarryTone(tapped,source);
  }
  const color=embyPosterTonePalette(source,carry);if(color)layer.entryTone=[...color];
 }
 if(source){
  still=source.cloneNode();still.className='embyBackdrop embyDetailStill';
  if(zoom?.focus){
   still.src=source.currentSrc||source.src;
   still.className+=' embyFocusStill';
  }
  embyDetailCarryTone(source,still);
  still.loading='eager';still.__homeBound=true;layer.entryArt=still;
 }
 return true;
}
function embyResumeDetailParent({page,parent,revealHomeLogo}){
 // An immediate pop can bypass the forward completion entirely.
 revealHomeLogo?.();
 if(parent.searchMode){embyGlobalSearchLayer(parent);return}
 if(parent.home===false){
  // The old page request was invalidated on push, not the existing cards.
  const tail=page.querySelector('.embyPaging');
  if(tail)tail.innerHTML=embyPagingContent(parent);
  embyAutoMore(page,parent);return;
 }
 if(parent.resumePreviewLoad||parent.detailDirty){
  parent.detailDirty=false;embyHomeLayer(parent,page);
 }else embyFocusBind(parent,true);
}
async function openEmbyDetail(parent,item,button){
 if(!embyCurrent(parent)||!item?.Id)return;
 embyFocusReset(parent);
 parent.scroll=popup.scrollTop;
 if(parent.searchMode){
  embyRememberSearch(parent);
  embyCaptureSearchRails(parent);
  parent.searchComposing=false;
 }
 const layer={kind:'embyDetail',id:item.Id,item,base:item,title:item.Name||'Emby',scroll:0,seq:0,
  loading:false,error:'',seasons:{items:[]},episodes:{items:[]},selectedEpisode:item.Type==='Episode'?item:null};
 const retained=embyDetailEntry(parent,item,layer,button);
 const home=parent.kind==='embyHome'&&parent.home!==false&&!parent.searchMode;
 if(home&&!retained)embyKeepSearchHero(parent);
 if(home&&retained&&!parent.loadingViews){
  // Shelf requests already validate the stack, sequence and session. Let late
  // results finish in memory; only patch changed sections on the way back.
  parent.detailDirty=false;
  if(parent.homeShelves?.length||parent.resumeLoading||parent.recentLoading)parent.resumePreviewLoad=false;
 }else{
  if(home&&retained&&parent.loadingViews)parent.resumePreviewLoad=true;
  embyInvalidate(parent);
 }
 layers.push(layer);embyRender(layer);return embyLoadDetail(layer);
}
async function embyLoadDetail(layer){
 if(!embyCurrent(layer)||!embyProfile?.configured)return;
 embyInvalidate(layer);
 layer.mediaInfo=null;
 const seq=layer.seq,auth=embyAuthSeq;
 layer.loading=true;layer.error='';embyRender(layer);
 const linkTicket=embyLinkRequest();
 try{
  const user=embyUserId();if(!user)throw new Error('尚未登录 Emby，请重新登录');
  const data=await embyGet(`Users/${encodeURIComponent(user)}/Items/${encodeURIComponent(layer.id)}?Fields=${encodeURIComponent(EMBY_FIELDS)}`);
  if(!embyValid(layer,seq,auth))return;
  if(!data||typeof data!=='object'||data.Id&&data.Id!==layer.id)throw new Error('Emby 条目资料不完整');
  // 缺失的字段沿用卡片资料；不转换 ProviderIds，也不请求 TMDB。
  embyLinkResult(layer,linkTicket);
  layer.item={...layer.base,...data,Id:layer.id};
 }catch(error){
  if(!embyValid(layer,seq,auth))return;
  embyLinkResult(layer,linkTicket,error.message||'unknown');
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
 layer.error='';
 if(more&&(state.loading||state.loadingMore||!state.hasMore))return;
 const request=layer.seasonSeq=(layer.seasonSeq||0)+1,seq=layer.seq||0,auth=embyAuthSeq;
 const start=more?(state.nextStart||0):0;
 state.loading=!more;state.loadingMore=more;state.error='';state.moreError='';
 if(!more){state.items=[];state.hasMore=false}
 layer.scroll=popup.scrollTop;embyRender(layer);
 const linkTicket=embyLinkRequest();
 try{
  const body=await embyGet(embySeriesPath(layer,'Seasons',start,EMBY_SEASON_SIZE));
  if(!embyValid(layer,seq,auth)||request!==layer.seasonSeq)return;
  embyLinkResult(layer,linkTicket);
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
  embyLinkResult(layer,linkTicket,error.message||'unknown');
  state.loading=false;state.loadingMore=false;state[more?'moreError':'error']=error.message||'读取季失败';
  layer.scroll=popup.scrollTop;embyRender(layer);
 }
}
function embySelectSeason(layer,id,internal=false){
 if(!embyCurrent(layer)||!internal&&!(layer.seasons?.items||[]).some(row=>row.Id===id))return;
 layer.seasonMenu=false;
 layer.error='';
 // 选季不让同层旧分集 / 旧单集详情 / 待起播响应覆盖新选择。
 layer.episodeSeq=(layer.episodeSeq||0)+1;layer.selectSeq=(layer.selectSeq||0)+1;
 layer.playSeq=(layer.playSeq||0)+1;layer.playingId='';layer.playError=null;
 layer.mediaInfoSeq=(layer.mediaInfoSeq||0)+1;layer.mediaInfo=null;
 const previousSeason=layer.seasonId;
 layer.seasonId=id;layer.episodes={items:[],nextStart:0};layer.cardsScrolled=false;
 if((layer.selectedEpisode&&layer.selectedEpisode.SeasonId!==id&&!(internal&&layer.preferredSeasonId===id))||(!internal&&previousSeason!==id))layer.selectedEpisode=null;
 return embyLoadEpisodes(layer);
}
async function embyLoadEpisodes(layer,more=false){
 if(!embyCurrent(layer)||!layer.seriesId)return;
 const state=layer.episodes??={items:[]};
 layer.error='';
 if(more&&(state.loading||state.loadingMore||!state.hasMore))return;
 if(more&&state.pendingGroup==null&&state.failedGroup!=null)return embyJumpRange(layer,'episodes',state.failedGroup);
 const jumping=more&&state.pendingGroup!=null;
 const request=layer.episodeSeq=(layer.episodeSeq||0)+1,seq=layer.seq||0,auth=embyAuthSeq,season=layer.seasonId;
 const start=more?(state.nextStart||0):0;
 state.loading=!more;state.loadingMore=more;state.error='';state.moreError='';
 if(!more){state.items=[];state.hasMore=false;state.failedGroup=null;state.pendingGroup=null}
 if(!jumping){layer.scroll=popup.scrollTop;embyRender(layer)}
 const linkTicket=embyLinkRequest();
 try{
  const body=await embyGet(embySeriesPath(layer,'Episodes',start,EMBY_EPISODE_SIZE));
  if(!embyValid(layer,seq,auth)||request!==layer.episodeSeq||season!==layer.seasonId)return;
  embyLinkResult(layer,linkTicket);
  embyApplyPage(state,body,start,more,EMBY_EPISODE_SIZE);
  if(jumping)return; // 跨组期间只追加数据，由 embyJumpRange 一次提交视图。
  if(!layer.selectedEpisode)layer.selectedEpisode=state.items.find(row=>embyIsPlayable(row))||null;
  // 定位到上次播放的那一集：当前分页里没有就继续往后翻，翻不到就放弃。
  if(layer.resumeEpisodeId){
   const target=state.items.find(row=>row.Id===layer.resumeEpisodeId);
   if(target){layer.selectedEpisode=target;layer.resumeEpisodeId='';layer.revealEpisode=target.Id;layer.cardsScrolled=false;state.group=Math.floor(state.items.indexOf(target)/EMBY_EPISODE_SIZE)}
   else if(state.hasMore&&(layer.resumeScanned||0)<5){layer.resumeScanned=(layer.resumeScanned||0)+1;return embyLoadEpisodes(layer,true)}
   else layer.resumeEpisodeId='';
  }
  layer.scroll=popup.scrollTop;embyRender(layer);
  if(layer.revealEpisode){layer.revealEpisode='';embyRevealEpisode(layer)}
  if(layer.selectedEpisode)embyLoadMediaInfo(layer,layer.selectedEpisode);
 }catch(error){
  if(!embyValid(layer,seq,auth)||request!==layer.episodeSeq||season!==layer.seasonId)return;
  embyLinkResult(layer,linkTicket,error.message||'unknown');
  state.loading=false;state.loadingMore=false;state[more?'moreError':'error']=error.message||'读取分集失败';
  if(jumping)return;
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
 // 多版本时，条目级轨道不能归到每个媒体源。
 return rows.map(source=>({...source,MediaStreams:Array.isArray(source.MediaStreams)?source.MediaStreams:
  rows.length===1&&Array.isArray(data?.MediaStreams)?data.MediaStreams:[]}));
}
function embyMediaTrackMarkup(stream,type){
 const codec=embyMediaText(stream.Codec)||'未知编码',raw=embyMediaText(stream.DisplayTitle||stream.Title);
 const title=raw.split(/\s+[-·–—/]\s+/).filter(x=>!/^und$/i.test(x)&&!(stream.IsDefault===true&&/^(默认|default)$/i.test(x))).join(' · ').replace(stream.IsDefault===true?/\s*[(（](默认|default)[）)]$/i:/$^/,'');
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
  if(stream.IsExternal===true)properties.push('外挂');
 }
 if(type!=='Video'&&stream.Language&&!properties.includes(embyMediaText(stream.Language)))properties.push(embyMediaText(stream.Language));
 const clean=properties.filter(x=>!/^und$/i.test(x));
 const badges=[stream.IsDefault===true?'默认':'',stream.IsForced===true?'强制':''].filter(Boolean).map(x=>`<i>${escapeText(x)}</i>`).join('');
 return `<div class="embyMediaTrack"><b>${escapeText(type==='Video'?'视频':type==='Audio'?'音频':'字幕')} · ${escapeText(title||codec)}${badges}</b>${clean.length?`<small>${clean.map(escapeText).join(' · ')}</small>`:''}</div>`;
}
function embyMediaInfoMarkup(layer,item){
 if(!item?.Id)return '';
 const state=layer.mediaInfo,heading=item.Type==='Episode'?`第 ${item.IndexNumber??''} 集媒体信息`:'媒体信息';
 if(!state||state.itemId!==item.Id||state.loading)return `<section class="embyMediaInfo" aria-label="${escapeText(heading)}"><p class="hint" role="status">正在读取${item.Type==='Movie'?'':'本集'}媒体信息…</p></section>`;
 if(state.error)return `<section class="embyMediaInfo" aria-label="${escapeText(heading)}"><div class="embyNotice">${escapeText(state.error)}${act('embyMediaRetry','重试','pill')}</div></section>`;
 if(!state.sources?.length)return `<section class="embyMediaInfo" aria-label="${escapeText(heading)}"><p class="hint">Emby 未返回媒体源或轨道信息</p></section>`;
 const cards=state.sources.map((source,index)=>{
  const streams=Array.isArray(source.MediaStreams)?source.MediaStreams:[];
  const videos=streams.filter(x=>x?.Type==='Video'),audios=streams.filter(x=>x?.Type==='Audio'),subs=streams.filter(x=>x?.Type==='Subtitle');
  const video=videos.find(x=>x.IsDefault===true)||videos[0],audio=audios.find(x=>x.IsDefault===true)||audios[0];
  const w=Number(video?.Width),h=Number(video?.Height);
  const resolution=[w,h].every(n=>Number.isInteger(n)&&n>0)?`${w} × ${h}`:'';
  const specs=[embyMediaText(source.Container),resolution,embyMediaText(video?.Codec),embyMediaText(audio?.Codec)].filter(Boolean);
  const metrics=[embyMediaSize(source.Size),embyMediaRate(source.Bitrate||source.BitRate)].filter(Boolean);
  const tracks=[...videos,...audios,...subs].map(x=>embyMediaTrackMarkup(x,x.Type)).join('');
  return `<div class="embyMediaSource"><b>媒体源 ${index+1}</b>${specs.length?`<div class="embyMediaSpecs">${specs.map(x=>`<span>${escapeText(x.toUpperCase())}</span>`).join('')}</div>`:''}${metrics.length?`<small>${metrics.map(escapeText).join(' · ')}</small>`:''}${tracks?`<details class="embyTech"><summary>技术详情</summary>${tracks}</details>`:'<small>未返回轨道信息</small>'}</div>`;
 }).join('');
 return `<section class="embyMediaInfo" aria-label="${escapeText(heading)}">${cards}</section>`;
}
async function embyLoadMediaInfo(layer,item,force=false){
 if(!embyCurrent(layer)||!item?.Id||!embyProfile?.configured)return;
 layer.error='';
 const current=layer.mediaInfo;
 if(!force&&current?.itemId===item.Id&&(current.loading||Array.isArray(current.sources)))return;
 const request=layer.mediaInfoSeq=(layer.mediaInfoSeq||0)+1,seq=layer.seq||0,auth=embyAuthSeq,id=item.Id;
 layer.mediaInfo={itemId:id,loading:true,sources:[],error:''};layer.scroll=popup.scrollTop;embyRender(layer);
 const linkTicket=embyLinkRequest();
 try{
  const user=embyUserId();if(!user)throw new Error('尚未登录 Emby，请重新登录');
  const data=await embyGet(`Users/${encodeURIComponent(user)}/Items/${encodeURIComponent(id)}?Fields=${encodeURIComponent(EMBY_MEDIA_FIELDS)}`);
  if(!embyValid(layer,seq,auth)||request!==layer.mediaInfoSeq||embyMediaActiveItem(layer)?.Id!==id)return;
  embyLinkResult(layer,linkTicket);
  layer.mediaInfo={itemId:id,loading:false,sources:embyMediaSources(data),error:''};
 }catch(error){
  if(!embyValid(layer,seq,auth)||request!==layer.mediaInfoSeq||embyMediaActiveItem(layer)?.Id!==id)return;
  embyLinkResult(layer,linkTicket,error.message||'unknown');
  layer.mediaInfo={itemId:id,loading:false,sources:[],error:error.message||'读取媒体信息失败'};
 }
 layer.scroll=popup.scrollTop;embyRender(layer);
}

function embyRetryMediaInfo(layer){const item=embyMediaActiveItem(layer);if(item)return embyLoadMediaInfo(layer,item,true)}

// 初次读取与加载更多共享展示，保留各自的请求入口。
function embyEpisodesIssueMarkup(error,more=false){
 const reason=embyIssueText(typeof error==='string'&&error.trim()?error:'请稍后重试');
 const retry=act(more?'embyEpisodesMore':'embyEpisodesRetry','重试','embyEpisodesRetryBtn','重试读取分集');
 return `<div class="embyEpisodesIssue" role="alert"><svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v5m0 3h.01"/></svg><div><strong>分集加载失败</strong><span>${escapeText(reason)}</span></div>${retry}</div>`;
}
function embyPageControls(layer,name,size,label){
 const state=layer[name]||{items:[]},items=state.items||[];
 const total=Number.isFinite(Number(state.total))&&Number(state.total)>0?Number(state.total):items.length;
 const groups=Math.max(1,Math.ceil(total/size));
 const group=Math.min(Math.max(0,Math.floor(state.group||0)),groups-1);state.group=group;
 const shown=items.slice(group*size,(group+1)*size);
 const pending=state.pendingGroup;
 const ranges=groups>1?`<div class="embyRangeRow" data-emby-range-row="${escapeText(label)}" role="group" aria-label="${escapeText(label)}范围">${Array.from({length:groups},(_,i)=>{
  const from=i*size,to=Math.min((i+1)*size,total),chunk=items.slice(from,to);
  const complete=chunk.length===Math.min(size,total-from);
  const played=complete&&chunk.length>0&&chunk.every(row=>row&&row.UserData&&row.UserData.Played);
  const cls='embyRange'+(i===group?' current':'')+(i===pending?' pending':'')+(played?' played':'');
  return act('embyRange:'+name+':'+i,`${from+1}–${to}`,cls,'',`data-emby-range="${name}:${i}" aria-pressed="${i===group}"${i===pending?' aria-busy="true"':''}`);
 }).join('')}</div>`:'';
 let more='';
 if(state.moreError&&!state.loadingMore){
  more=name==='episodes'?embyEpisodesIssueMarkup(state.moreError,true):`<div class="embyRangeHint">${escapeText(typeof state.moreError==='string'?state.moreError:'加载失败')}${act('embySeasonsMore','重试','embyRangeRetry')}</div>`;
 }
 return {shown,ranges,more,offset:group*size};
}

async function embyJumpRange(layer,name,group){
 const state=layer[name];
 if(!state||!embyCurrent(layer)||!layer.seriesId||state.loading||state.loadingMore||state.pendingGroup!=null)return;
 const size=name==='seasons'?EMBY_SEASON_SIZE:EMBY_EPISODE_SIZE;
 const total=Number.isFinite(Number(state.total))&&Number(state.total)>0?Number(state.total):(state.items||[]).length;
 const groups=Math.max(1,Math.ceil(total/size));
 group=Math.min(Math.max(0,Math.floor(Number(group)||0)),groups-1);
 const seq=layer.seq||0,auth=embyAuthSeq,end=Math.min(total,(group+1)*size);
 layer.seasonMenu=false;
 state.failedGroup=null;state.moreError='';
 if(state.items.length<end&&state.hasMore){
  state.pendingGroup=group;
  // 只更新目标按钮，保留原列表节点、滚动位置及已解码图片。
  popup.querySelector?.('.embyEpisodesIssue')?.remove();
  const button=popup.querySelector?.(`[data-emby-range="${name}:${group}"]`);
  button?.setAttribute('aria-busy','true');
  const spin=button&&setTimeout(()=>{if(button.isConnected&&state.pendingGroup===group)button.classList.add('pending')},110);
  if(button)embyRevealRow(button.parentElement,button);
  while(state.items.length<end&&state.hasMore&&!state.moreError){
   const before=state.items.length;
   await (name==='seasons'?embyLoadSeasons:embyLoadEpisodes)(layer,true);
   if(!embyValid(layer,seq,auth)||layer[name]!==state||state.pendingGroup!==group)return;
   if(state.items.length===before)break;
  }
  if(spin)clearTimeout(spin);
  state.pendingGroup=null;
  if(!state.moreError&&state.items.length<=group*size){state.moreError='未获取到该组数据';state.hasMore=true}
 }
 if(state.moreError)state.failedGroup=group;
 else if(state.items.length>group*size)state.group=group;
 layer.scroll=popup.scrollTop;embyRender(layer);
}
function embyOverview(item){
 const text=String(item?.Overview||'').replace(/\s+/g,' ').trim();
 return text;
}
function embyEpisodeProgress(item){
 const user=item?.UserData||{};
 const pct=Number(user.PlayedPercentage);
 if(Number.isFinite(pct)&&pct>0)return Math.max(0,Math.min(100,pct));
 const ticks=Number(user.PlaybackPositionTicks),total=Number(item?.RunTimeTicks);
 if(Number.isFinite(ticks)&&ticks>0&&Number.isFinite(total)&&total>0)return Math.max(0,Math.min(100,ticks/total*100));
 return 0;
}
function embyResumeProgress(item){
 if(item?.UserData?.Played)return 0;
 return embyEpisodeProgress(item);
}
function embySeasonNumber(item){
 const season=Number(item?.ParentIndexNumber);
 if(Number.isFinite(season)&&season>0)return season;
 const index=Number(item?.IndexNumber);
 if(item?.Type==='Season'&&Number.isFinite(index))return index;
 return 0;
}
function embyEpisodeNumber(item){
 if(item?.Type!=='Episode')return 0;
 const n=Number(item?.IndexNumber);
 return Number.isFinite(n)?n:0;
}
function embyHeroMarkup(item,layer){
 const backdrop=embyPortraitArt(item,true,'embyBackdrop embyDetailHD');
 const logo=embyHomeImage(item,['Logo'],480,true,'embyLogo embyDetailLogo');
 const season=embySeasonNumber(item),episode=embyEpisodeNumber(item);
 const kicker=[item?.SeriesName||'',season?`第 ${season} 季`:'',episode?`第 ${episode} 集`:''].filter(Boolean).join(' · ');
 const rating=Number(item?.CommunityRating);
 const runtime=embyRuntime(item);
 const meta=[Number.isFinite(rating)&&rating>0?`★ ${rating.toFixed(1)}`:'',embyYear(item),runtime?`${runtime} 分钟`:'',(Array.isArray(item?.Genres)?item.Genres:[]).slice(0,3).join(' / ')].filter(Boolean);
 const badges=embyQualityBadges(layer);
 const quality=`<div class="embyQuality"${badges.length?'':' aria-hidden="true"'}>${badges.map(b=>`<span class="embyQualityBadge" title="${escapeText(b.title||b.text)}">${escapeText(b.text)}</span>`).join('')}</div>`;
 const title=`<div class="embyHeroTitle${layer?.entryText?' embyTextEntry':''}"><h1 class="embyHeroName">${escapeText(item?.Name||'未命名')}</h1>${logo}</div>`;
 return `<header class="embyHero${backdrop?'':' noBackdrop'}"><div class="embyHeroMedia" aria-hidden="true">${backdrop}</div><div class="embyHeroShade" aria-hidden="true"></div><div class="embyHeroTop"><button data-act="back" class="round" aria-label="返回">${icon('back',21)}</button></div><div class="embyHeroCopy">${kicker?`<p class="embyHeroKicker">${escapeText(kicker)}</p>`:''}${title}<div class="embyFacts"><div class="meta embyHeroMeta">${meta.map(x=>`<span${x.startsWith('★')?' class="embyScore"':''}>${escapeText(x)}</span>`).join('')}</div>${quality}</div></div></header>`;
}
function embyCastMarkup(item){
 const people=(Array.isArray(item?.People)?item.People:[]).filter(p=>p&&String(p.Type).toLowerCase()==='actor'&&String(p.Name||'').trim()).slice(0,24);
 if(!people.length)return '';
 const cards=people.map(p=>{
  const name=String(p.Name).trim(),face=p.PrimaryImageTag?embyImage({Id:p.Id,ImageTags:{Primary:p.PrimaryImageTag}},'Primary',160):'';
  return `<div class="embyCastCard">${face?`<img class="embyCastFace" src="${escapeText(face)}" alt="${escapeText(name)}" loading="lazy" decoding="async">`:`<span class="embyCastFace embyCastInitial" aria-hidden="true">${escapeText(name.slice(0,1))}</span>`}<b>${escapeText(name)}</b>${p.Role?`<small>${escapeText(p.Role)}</small>`:''}</div>`;
 }).join('');
 return `<section class="embyCastSection"><div class="section-title"><h2>演员</h2></div><div class="embyCast">${cards}</div></section>`;
}
function embyQualityBadges(layer){
 const info=layer?.mediaInfo,active=embyMediaActiveItem(layer);
 if(!info||!active||info.itemId!==active.Id)return [];
 const source=(info.sources||[])[0];
 const streams=Array.isArray(source?.MediaStreams)?source.MediaStreams:[];
 const video=streams.find(s=>String(s?.Type||'').toLowerCase()==='video');
 if(!video)return [];
 const badges=[],width=Number(video.Width),height=Number(video.Height);
 const size=width>0&&height>0?`${width}×${height}`:'';
 if(width>=3700||height>=2000)badges.push({text:'4K',title:size||'4K'});
 else if(height>=1000)badges.push({text:'1080P',title:size||'1080P'});
 else if(height>=700)badges.push({text:'720P',title:size||'720P'});
 else if(height>0)badges.push({text:height+'P',title:size||height+'P'});
 const range=[video.VideoRangeType,video.VideoRange,video.Profile].filter(Boolean).join(' ');
 if(/dolby|dovi|(^|\W)dv(\W|$)/i.test(range))badges.push({text:'DV',title:range});
 else if(/hdr|hlg/i.test(range))badges.push({text:'HDR',title:range});
 const codec=String(video.Codec||'').toLowerCase();
 const codecName={hevc:'HEVC',h265:'HEVC',av1:'AV1',h264:'H.264',avc:'H.264',vp9:'VP9'}[codec];
 if(codecName)badges.push({text:codecName,title:video.DisplayTitle||video.Codec||''});
 return badges.slice(0,3);
}
function embyMediaSummary(layer){
 const info=layer?.mediaInfo,active=embyMediaActiveItem(layer);
 if(!info||!active||info.itemId!==active.Id)return [];
 if(info.loading)return ['正在读取媒体信息…'];
 if(info.error)return [];
 const source=(info.sources||[])[0];
 if(!source)return [];
 const streams=Array.isArray(source.MediaStreams)?source.MediaStreams:[];
 const video=streams.find(s=>String(s.Type).toLowerCase()==='video');
 const audio=streams.find(s=>String(s.Type).toLowerCase()==='audio');
 const specs=[source.Container, ...embyQualityBadges(layer).map(x=>x.text)];
 if(video?.Codec&&!/^(hevc|h265|av1|h264|avc|vp9)$/i.test(video.Codec))specs.push(video.Codec);
 if(audio?.Codec)specs.push(audio.Codec);
 return [specs.filter(Boolean).map(x=>String(x).toUpperCase()).join(' · '),embyMediaRate(source.Bitrate||source.BitRate),embyMediaSize(source.Size)];
}
// Only accepted detail responses are evidence. A network change invalidates prior evidence.
let embyLinkEpoch=0,embyLinkSerial=0;
const embyLinkLabels={ok:'已连接',busy:'连接中',unknown:'待确认',offline:'网络不可用',timeout:'连接超时',auth:'登录已失效',failed:'连接失败'};
function embyLinkRequest(){return {epoch:embyLinkEpoch,n:++embyLinkSerial}}
function embyLinkResult(layer,ticket,message=''){
 if(layer.kind!=='embyDetail'||ticket.epoch!==embyLinkEpoch||ticket.n<(layer.linkResult?.n||0))return;
 let state='ok';
 if(message){
  if(/登录已失效|尚未登录|请先在模块中心登录/.test(message))state='auth';
  else if(/请求超时/.test(message))state='timeout';
  else if(/网络不可用/.test(message))state='offline';
  else if(/网络请求失败|无法连接 Emby|找不到 Emby 服务器/.test(message))state='failed';
  else return; // permission, content and decoder errors are not connectivity failures
 }
 layer.linkResult={...ticket,state};
}
function embyLinkState(layer){
 if(globalThis.navigator?.onLine===false)return 'offline';
 const state=layer.linkResult?.epoch===embyLinkEpoch?layer.linkResult.state:'unknown';
 if(state!=='ok'&&(layer.loading||layer.playingId||layer.seasons?.loading||layer.episodes?.loading||layer.mediaInfo?.loading))return 'busy';
 return state;
}
function embyNetworkChanged(){
 embyLinkEpoch++;
 if(typeof layers==='undefined')return;
 const layer=layers.at(-1);if(layer?.kind!=='embyDetail')return;
 const pill=popup.querySelector?.('.embyServerPill[data-link]');if(!pill)return;
 const state=embyLinkState(layer);pill.dataset.link=state;pill.textContent=embyLinkLabels[state];
}
for(const event of ['online','offline'])globalThis.addEventListener?.(event,embyNetworkChanged);
function embyIssueText(text){
 if(/登录已失效/.test(text))return '登录已失效，请重新登录';
 if(/请求超时|网络请求失败|网络不可用|无法连接 Emby|找不到 Emby 服务器/.test(text)){
  if(globalThis.navigator?.onLine===false||text.includes('网络不可用'))return '网络不可用，请联网后重试';
  if(text.includes('请求超时'))return '服务器响应超时，请稍后重试';
  return '无法连接服务器，请检查网络或服务器地址';
 }
 return text;
}
function embyServerCard(layer){
 if(typeof embyProfile==='undefined'||!embyProfile?.configured)return '';
 const name=embyProfile.serverName||'Emby';
 const [specs,...media]=embyMediaSummary(layer);
 const mediaHtml=media.filter(Boolean).map((line,i)=>`<span class="embyServerMediaRow${i?' embyServerMediaSub':''}">${escapeText(line)}</span>`).join('');
 const link=embyLinkState(layer);
 return `<section class="embyServerCard"><span class="embyServerMark embyRackMark" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M6.5 7h.1m-.1 10h.1M14 7h3m-3 10h3"/></svg></span><div class="embyServerText"><div class="embyLineTitle"><b>${escapeText(name)}</b><span class="embyServerPill" role="status" data-link="${link}">${embyLinkLabels[link]}</span></div>${specs?`<span class="embySpecs">${escapeText(specs)}</span>`:''}</div>${mediaHtml?`<span class="embyServerMedia">${mediaHtml}</span>`:''}</section>`;
}
function embyPlayRow(layer,playable){
 const progress=playable?embyResumeProgress(playable):0;
 if(!playable)return `<div class="embyPlayRow"><button class="embyPlayBtn" disabled><span class="embyPlayLabel">${icon('play',15)}播放</span></button></div>`;
 const episode=embyEpisodeNumber(playable);
 const resume=progress>0||(layer.resumeEpisodeId===playable.Id&&!playable.UserData?.Played);
 const busy=!!layer.playingId;
 const glyph=busy?'<span class="embyPrepareSpinner" aria-hidden="true"></span>':icon('play',15);
 const text=busy?'正在准备…':(resume?'继续播放':'播放')+(episode?` 第 ${episode} 集`:'');
 return `<div class="embyPlayRow">${act('embyPlay:'+encodeURIComponent(playable.Id),`<span class="embyPlayLabel">${glyph}${escapeText(text)}</span>`,busy?'embyPlayBtn embyPreparing':'embyPlayBtn','',busy?'disabled aria-busy="true"':'')}</div>`;
}
function embyPlayErrorMarkup(layer){
 const error=layer?.playError,text=typeof error==='string'?error:error?.text||'';
 if(!text)return '';
 return `<div class="embyNotice embyPlayError embyIssue" id="embyPlayError" role="alert">${escapeText(embyIssueText(text))}</div>`;
}
function embySynopsisMarkup(layer,item){
 const overview=embyOverview(item),pending=layer.loading&&!overview;
 return `<section class="embySynopsis"><p class="copy embySynopsisText"${pending?' role="status"':''}>${escapeText(overview||(pending?'正在加载详情…':'Emby 暂未提供简介'))}</p></section>`;
}
// Measure the actual text and inline disclosure together, including the ellipsis.
function embyBindCopy(layer){
 for(const p of popup.querySelectorAll('.embySynopsisText,.embyEpisodeCopy')){
  if(p.getAttribute?.('role')==='status')continue;
  const episode=p.classList.contains('embyEpisodeCopy'),id=layer.selectedEpisode?.Id;
  const full=p.textContent.trim();if(!full)continue;
  const text=document.createTextNode(full),button=document.createElement('button');
  button.type='button';button.className='embyReadMore';button.dataset.act='embySummary';
  p.replaceChildren(text,button);
  let short=full,width=0;
  function paint(){
   const open=episode?!!id&&layer.expandedEpisodeCopy===id:!!layer.summaryOpen;
   text.data=open?full:short;button.hidden=short===full;
   button.textContent=open?'收起':'展开';button.setAttribute('aria-expanded',String(open));
  }
  function measure(){
   if(!p.clientWidth||width===p.clientWidth)return;
   width=p.clientWidth;
   const css=getComputedStyle(p),limit=3*parseFloat(css.lineHeight)+parseFloat(css.paddingTop)+parseFloat(css.paddingBottom)+1;
   short=full;text.data=full;button.hidden=true;
   if(p.offsetHeight>limit){
    button.hidden=false;button.textContent='展开';
    const chars=Array.from(full);let lo=0,hi=chars.length;
    const cut=n=>chars.slice(0,n).join('').trimEnd()+'…';
    while(lo<hi){const mid=Math.ceil((lo+hi)/2);text.data=cut(mid);if(p.offsetHeight<=limit)lo=mid;else hi=mid-1}
    short=cut(lo);
   }
   paint();
  }
  button.toggleEmbyCopy=()=>{
   const before=p.offsetHeight;
   if(episode)layer.expandedEpisodeCopy=layer.expandedEpisodeCopy===id?null:id;
   else layer.summaryOpen=!layer.summaryOpen;
   paint();const after=p.offsetHeight;
   if(!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    p.animate?.([{height:before+'px'},{height:after+'px'}],{duration:200,easing:'ease-out'});
   if(after<before&&p.getBoundingClientRect().top<0)p.scrollIntoView({block:'start'});
  };
  measure();
  if(typeof ResizeObserver==='function'){
   const observer=new ResizeObserver(()=>{if(!p.isConnected)observer.disconnect();else measure()});observer.observe(p);
  }
  p.closest('details')?.addEventListener('toggle',measure);
 }
}
function embySetEpisodeView(layer,mode){
 layer.seasonMenu=false;
 if(!embyCurrent(layer))return;
 layer.epViewMode=mode==='grid'?'grid':'card';
 layer.cardsScrolled=false;
 layer.scroll=popup.scrollTop;
 embyRender(layer);
}
function embyFoldArrow(){return `<svg class="embyFoldChevron" aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6l5 5 5-5"/></svg>`}
function embyEpisodeThumb(row,seriesFallback=''){
 const image=row?.ImageTags?.Primary?embyImage(row,'Primary',420):'';
 if(image)return `<img class="embyEpThumb" src="${escapeText(image)}" alt="" loading="lazy" decoding="async">`;
 const fallback=embyImage(row,'Backdrop',420)||seriesFallback||embyPoster(row);
 if(fallback)return `<span class="embyEpThumb embyEpThumbFallback" style="background-image:url('${escapeText(fallback)}')" aria-hidden="true"></span>`;
 return `<span class="embyEpThumb embyEpThumbEmpty" aria-hidden="true">${icon('player',20)}</span>`;
}
function embyEpCardMarkup(row,on,number,seriesFallback=''){
 const progress=embyEpisodeProgress(row),runtime=embyRuntime(row);
 const label=`<span class="embyEpShot">${embyEpisodeThumb(row,seriesFallback)}${on?'<span class="embyEpNow">已选</span>':''}</span>${progress>0?`<span class="embyEpProgress" aria-hidden="true"><b style="width:${progress.toFixed(1)}%"></b></span>`:''}<span class="embyEpCardText"><b>第 ${escapeText(String(number))} 集</b>${runtime?`<small>${runtime} 分钟</small>`:''}${row.Name&&String(row.Name).replace(/\s/g,'')!==`第${number}集`?`<span>${escapeText(row.Name)}</span>`:''}</span>`;
 return act('embyEpisode:'+encodeURIComponent(row.Id),label,'embyEpCard'+(on?' current':''),'',`aria-pressed="${on}" aria-label="${escapeText('第 '+number+' 集 '+(row.Name||''))}"`);
}
function embySeasonLabel(layer,row){
 const n=Number(row.IndexNumber),raw=String(row.Name||'').trim();
 const series=[row.SeriesName,layer.item?.SeriesName,layer.item?.Type==='Series'?layer.item.Name:'',layer.base?.Type==='Series'?layer.base.Name:''].map(v=>String(v||'').trim()).filter(Boolean);
 let text=raw;
 for(const title of series){
  if(text.toLowerCase().startsWith(title.toLowerCase())){
   text=text.slice(title.length).replace(/^[\s:：·•.\-–—_|]+/,'');break;
  }
 }
 // 只折叠完整的季号；带副标题、特别篇和独立命名不能仅凭 IndexNumber 覆盖。
 const match=text.match(/^(?:第\s*([0-9一二三四五六七八九十百零〇两]+)\s*季|(?:season|s)\s*(\d+)|(\d+))$/i);
 if(text&&!match)return raw;
 const number=n>0?n:match?match[1]||match[2]||match[3]:null;
 if(row.IndexNumber!=null&&n===0||number!=null&&Number(number)===0)return '特别篇';
 return number?'第 '+(Number(number)||number)+' 季':raw||'未命名季';
}
function embyPlaceSeasonMenu(menu){
 const rect=menu.parentElement?.getBoundingClientRect();
 if(!rect)return;
 const style=getComputedStyle(menu);
 const above=rect.top-(parseFloat(style.getPropertyValue('--safe'))||0)-16;
 const below=window.innerHeight-rect.bottom-(parseFloat(style.getPropertyValue('--b'))||0)-16;
 const down=above<Math.min(menu.scrollHeight,186)&&below>above;
 menu.classList.toggle('down',down);
 menu.style.maxHeight=Math.max(44,Math.min(186,down?below:above))+'px';
 menu.style.maxWidth=Math.max(0,rect.right-12)+'px';
}
function embySeasonPicker(layer){
 const seasons=layer.seasons||{},items=seasons.items||[];
 if(!items.length)return '';
 const current=items.find(row=>row.Id===layer.seasonId)||items[0];
 const label=embySeasonLabel(layer,current);
 if(items.length===1&&seasons.hasMore===false&&!seasons.loading&&!seasons.loadingMore&&!seasons.error&&!seasons.moreError&&!(seasons.total>1)&&(!layer.seasonId||layer.seasonId===current.Id))return `<span class="embySingleSeason">${escapeText(label)}</span>`;
 const open=!!layer.seasonMenu;
 const options=open?items.map(row=>{
  const text=escapeText(embySeasonLabel(layer,row)),selected=row.Id===layer.seasonId;
  const check=selected?'<svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m4 10 4 4 8-9"/></svg>':'';
  return act('embySeason:'+encodeURIComponent(row.Id),`<span>${text}</span>${check}`,'embySeasonOption'+(selected?' current':''),'',`role="menuitem"${selected?' aria-current="true"':''}`);
 }).join(''):'';
 return `<div class="embySeasonPick${open?' open':''}">${act('embySeasonMenu',`<span>${escapeText(label)}</span><span class="embySeasonCaret" aria-hidden="true">▾</span>`,'embySeasonBtn','选择季',`aria-expanded="${open}" aria-haspopup="menu"`)}${open?`<button class="embySeasonShade" data-act="embySeasonMenu" aria-label="关闭季选择"></button><div class="embySeasonPop" role="menu">${options}${seasons.hasMore?act('embySeasonsMore','加载更多季…','embySeasonOption more','','role="menuitem"'):''}</div>`:''}</div>`;
}

function embyEpisodeSection(layer,selected){
 if(!layer.seriesId||layer.loading)return '';
 const seasons=layer.seasons||{items:[]},episodes=layer.episodes||{items:[]};
 const page=embyPageControls(layer,'episodes',EMBY_EPISODE_SIZE,'集');
 const totalEpisodes=Number(episodes.total)>0?Math.floor(Number(episodes.total)):(episodes.items||[]).length;
 const mode=layer.epViewMode==='grid'?'grid':'card';
 const seasonPick=embySeasonPicker(layer);
 const viewToggle=`<div class="embyViewToggle" role="group" aria-label="选集显示方式">${act('embyEpView:grid',icon('library',16),'embyViewBtn'+(mode==='grid'?' current':''),'',`aria-pressed="${mode==='grid'}" title="网格模式"`)}${act('embyEpView:card',icon('card',16),'embyViewBtn'+(mode==='card'?' current':''),'',`aria-pressed="${mode==='card'}" title="卡片模式"`)}</div>`;
 const seriesBackdrop=embyImage(layer.item,'Backdrop',420)||embyPoster(layer.item);
 const rows=page.shown.map((row,i)=>{
  const number=row.IndexNumber??(page.offset+i+1),on=row.Id===selected?.Id;
  if(mode==='grid')return act('embyEpisode:'+encodeURIComponent(row.Id),escapeText(String(number)),'embyEp'+(on?' current':''),'',`aria-pressed="${on}" aria-label="${escapeText('第 '+number+' 集 '+(row.Name||''))}" title="${escapeText(row.Name||'')}"`);
  return embyEpCardMarkup(row,on,number,seriesBackdrop);
 }).join('');
 return `<section class="embyEpisodeSection"><div class="section-title embyEpsHead"><h2>选集${totalEpisodes>0?`<small class="embyEpsCount">共 ${totalEpisodes} 集</small>`:''}</h2><div class="embyEpsTools">${seasonPick}${rows?viewToggle:''}</div></div>${seasons.loading?'<p class="hint" role="status">正在加载选集…</p>':''}${seasons.error?`<div class="embyNotice embyIssue" role="alert"><span>${escapeText(embyIssueText(seasons.error))}</span>${act('embySeasonsRetry','重试','pill')}</div>`:''}${!seasons.loading&&!seasons.error&&!seasons.items?.length?'<p class="hint">未提供分季信息，尝试显示剧集直属单集。</p>':''}${episodes.loading?'<p class="hint" role="status">正在加载分集…</p>':''}${episodes.error?embyEpisodesIssueMarkup(episodes.error):''}${page.ranges}<div class="${mode==='grid'?'embyEpGrid':'embyEpCards'}" data-emby-cards-key="${escapeText(mode+':'+(page.shown[0]?.Id||'')+':'+(page.shown[page.shown.length-1]?.Id||''))}">${rows}</div>${page.more}${!seasons.loading&&!seasons.error&&!episodes.loading&&!episodes.error&&!episodes.items?.length?'<p class="detailEmpty">暂无可显示的单集，可稍后重试。</p>':''}</section>`;
}
function embyEpisodeFold(layer,selected){
 if(!selected){
  // total is set even for an empty page or a server without a count.
  // Keep the slot between the synchronous detail → seasons → episodes renders.
  const episodes=layer.episodes;
  const pending=layer.loading||layer.seasons?.loading||episodes?.loading||
   (!layer.seasons?.error&&!episodes?.error&&!episodes?.items?.length&&episodes?.total===undefined&&
    (layer.seriesId===undefined||!!layer.seriesId));
  if(pending)return '<div class="embyFold embyEpisodePending" role="status" aria-label="正在加载本集信息"><span aria-hidden="true"></span></div>';
  const status=layer.seasons?.error||episodes?.error?'本集信息读取失败，请在选集区重试':episodes?.items?.length?'请在选集区选择单集':'暂无可播放的单集';
  return `<div class="embyFold embyEpisodeStatus" role="status">${status}</div>`;
 }
 const index=embyMediaText(selected.IndexNumber),episode=index&&Number.isFinite(Number(index))?`第 ${index} 集`:'本集';
 const title=embyMediaText(selected.Name),showTitle=title&&title.replace(/\s/g,'')!==episode.replace(/\s/g,'');
 const runtime=embyRuntime(selected),resume=embyResumeSeconds(selected),copy=embyOverview(selected);
 const picked=`<span class="embyPicked">${showTitle?`<span>${escapeText(title)}</span>`:''}<b>${escapeText(episode)}</b>${runtime?`<small>${runtime} 分钟</small>`:''}${resume>0?`<small>继续 ${time(resume)}</small>`:''}</span>`;
 return `<details class="embyFold embyEpisodeFold"><summary>${picked}<small>本集信息</small>${embyFoldArrow()}</summary>${copy?`<p class="copy embyEpisodeCopy">${escapeText(copy)}</p>`:'<p class="embyEpisodeEmpty">暂无本集简介</p>'}${embyMediaInfoMarkup(layer,selected)}</details>`;
}
// Keep the decoded backdrop attached through metadata, episode and media updates.
// Detail colors are tied to the mounted article, never to the previous list or item.
function embyDetailTonePaint(page,tone){
 const previous=page.__detailTone;
 if(previous===tone)return;
 page.__detailTone=tone;
 // Prime an already sampled entry synchronously. Never fade from the retained
 // hero's transparent sheet: its underlay owns the entire moving frame.
 const fade=page.__toneMounted&&page.getAnimations&&!popup.classList.contains('embyFocusMoving')&&
  !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
 if(fade){
  page.classList.add('embyDetailToneFade');
  if(!previous)page.classList.add('embyDetailToneReveal');
 }
 popup.style.setProperty('--emby-detail-tone',tone);
 page.classList.add('embyDetailToned');
 const reset=()=>{
  page.__toneTransition=null;
  page.classList.remove('embyDetailToneFade','embyDetailToneReveal');
 };
 if(!fade){if(page.__toneTransition)reset();return}
 // On first arrival interpolate transparent → poster over the original gradient.
 // Hand the gutters to the solid surface only once the page is opaque.
 const transition=page.getAnimations().find(a=>a.transitionProperty==='background-color');
 if(!transition){reset();return}
 page.__toneTransition=transition;
 const finish=()=>{if(page.__toneTransition===transition)reset()};
 transition.finished.then(finish,finish);
}
function embyDetailToneSync(page){
 if(!page?.__detailLayer||page!==popup.firstElementChild||!embyCurrent(page.__detailLayer)||page.__detailOwner!==embyHomeMemoryKey())return;
 const clear=()=>{
  embyGlassClear(page);
  page.__detailTone=null;page.__toneTransition=null;
  page.classList.remove('embyDetailToned','embyDetailToneFade','embyDetailToneReveal');
  popup.style.removeProperty('--emby-detail-tone');
 };
 if(embyHomeBackgroundMode()!=='dynamic'){clear();return}
 const hd=page.querySelector('.embyDetailHD'),still=page.querySelector('.embyDetailStill');
 let pending=false;
 for(const img of [hd,still]){
  if(!img||img.hidden)continue;
  if(img===hd){
   if(!img.complete||!img.naturalWidth||!img.classList.contains('ready'))continue;
   if(still)embyDetailCarryTone(still,hd);
  }else if(img.complete&&!img.naturalWidth)continue;
  const color=embyPosterTonePalette(img,()=>embyDetailToneSync(page));
  if(color===undefined){pending=true;continue}
  if(!color)continue;
  embyDetailTonePaint(page,`rgb(${color.map(Math.round).join(', ')})`);
  embyGlassPaint(page,color);return;
 }
 // Borrow a color only while an actual poster is being decoded or sampled.
 // A metadata refresh after a failed image must not bring the home tone back.
 if(pending||(hd&&!hd.hidden&&!hd.classList.contains('ready'))||(still&&!still.hidden&&!still.complete)){
  const layer=page.__detailLayer;
  if(!page.__detailTone&&Array.isArray(layer.entryTone))embyDetailTonePaint(page,`rgb(${layer.entryTone.map(Math.round).join(', ')})`);
  return;
 }
 clear();
}
function embyPatchDetail(layer,markup){
 if(!popup.replaceChildren||!document.createElement){popup.innerHTML=markup;return}
 const frame=document.createElement('template');frame.innerHTML=markup;
 const next=frame.content.firstElementChild;
 const page=popup.firstElementChild;
 const owner=embyHomeMemoryKey();
 if(page?.__detailLayer===layer&&page.__detailOwner===owner){
  const hero=page.querySelector('.embyHero'),fresh=next.querySelector('.embyHero');
  const media=hero.querySelector('.embyHeroMedia');
  const hd=media.querySelector('.embyDetailHD'),newHD=fresh.querySelector('.embyDetailHD');
  if(newHD&&hd?.dataset.choices!==newHD.dataset.choices){
   if(hd?.classList.contains('ready')){
    media.querySelector('.embyDetailStill')?.remove();hd.className='embyBackdrop embyDetailStill';
   }else hd?.remove();
   media.append(newHD);
  }
  hero.className=fresh.className;
  const oldLogo=hero.querySelector('.embyDetailLogo'),logo=fresh.querySelector('.embyDetailLogo');
  const quality=fresh.querySelector('.embyQuality');
  if(quality?.childElementCount&&hero.querySelector('.embyQuality:empty'))quality.classList.add('embyQualityArrive');
  if(layer.entryText||oldLogo?.tagName==='IMG'||(!oldLogo&&logo)){
   // Keep both animated nodes attached. Even reparenting the same image via
   // a detached template restarts its animation when details or episodes update.
   const title=hero.querySelector('.embyHeroTitle'),name=title.querySelector('.embyHeroName');
   const text=fresh.querySelector('.embyHeroName').textContent;
   if(name.textContent!==text)name.textContent=text;
   if(oldLogo?.dataset.choices!==logo?.dataset.choices){oldLogo?.remove();if(logo)title.append(logo)}
   hero.querySelector('.embyHeroKicker')?.remove();
   const kicker=fresh.querySelector('.embyHeroKicker');if(kicker)title.before(kicker);
   hero.querySelector('.embyFacts').replaceWith(fresh.querySelector('.embyFacts'));
  }else{
   if(logo&&oldLogo?.dataset.choices===logo.dataset.choices)logo.replaceWith(oldLogo);
   hero.querySelector('.embyHeroCopy').replaceWith(fresh.querySelector('.embyHeroCopy'));
  }
  const body=page.querySelector('.embyBody'),nextBody=next.querySelector('.embyBody');
  // Media and connection updates replace the body. Continue the same reveal
  // across those renders without replaying it on episode selection.
  const summary=nextBody.querySelector('.embyEpisodeFold>summary');
  if(summary&&body.querySelector('.embyEpisodePending'))page.__episodeArrival=performance.now();
  if(!summary)delete page.__episodeArrival;
  body.replaceWith(nextBody);
  if(summary&&page.__episodeArrival!=null){
   const elapsed=performance.now()-page.__episodeArrival;
   if(elapsed>=180||embyCatalogReduced())delete page.__episodeArrival;
   else summary.animate?.([{opacity:0},{opacity:1}],{duration:180,delay:-elapsed,easing:'ease-out'});
  }
  return;
 }
 next.__detailLayer=layer;next.__detailOwner=owner;
 if(layer.entryLogo){
  embyPlaceEntryLogo(layer.entryLogo,next.querySelector('.embyDetailLogo'),owner);
  layer.entryLogo=null;
 }
 if(layer.entryArt){
  const still=layer.entryArt;layer.entryArt=null;
  still.addEventListener?.('load',()=>embyDetailToneSync(next),{once:true});
  still.addEventListener?.('error',()=>embyDetailToneSync(next),{once:true});
  next.querySelector('.embyHeroMedia').prepend(still);
 }
 popup.replaceChildren(next);
}
function embyDetailLayer(layer){
 if(!embyCurrent(layer))return;
 const item=layer.item||layer.base||{};
 const playable=layer.selectedEpisode||(embyIsPlayable(item)?item:null);
 const isSeries=!!layer.seriesId||item.Type==='Series'||item.Type==='Season'||(item.Type==='Episode'&&!!item.SeriesId);
 const movieMedia=!isSeries?embyMediaInfoMarkup(layer,item):'';
 const foldKey=JSON.stringify([layer.id,layer.seriesId,playable?.Id]);
 const oldFold=popup.querySelector?.(item.Type==='Movie'?'.embyMovieMedia':'.embyEpisodeFold');
 const keepFold=oldFold?.open&&oldFold.dataset.foldKey===foldKey;
 const savedMenuTop=layer.seasonMenu?popup.querySelector?.('.embySeasonPop')?.scrollTop:null;
 const prevRange=popup.querySelector?.('.embyRangeRow'),prevCards=popup.querySelector?.('.embyEpCards');
 const keepRange={key:prevRange?.getAttribute?.('data-emby-range-row')||'',left:Number(prevRange?.scrollLeft)||0};
 const keepCards={key:prevCards?.getAttribute?.('data-emby-cards-key')||'',left:Number(prevCards?.scrollLeft)||0};
 embyPatchDetail(layer,`<article class="page externalPage embyDetail" aria-label="Emby 详情">${embyHeroMarkup(item,layer)}<div class="embyBody"${layer.loading?' aria-busy="true"':''}>${layer.error&&!layer.seasons?.error&&!layer.episodes?.error&&!layer.mediaInfo?.error?`<div class="embyNotice">${escapeText(layer.error)}${act('embyRetry','重试','pill')}</div>`:''}${embyPlayRow(layer,playable)}${embyPlayErrorMarkup(layer)}${embySynopsisMarkup(layer,item)}${embyServerCard(layer)}${embyCastMarkup(item)}${isSeries?embyEpisodeFold(layer,playable):''}${embyEpisodeSection(layer,playable)}${!isSeries?`<details class="embyFold embyMovieMedia"><summary>媒体信息${item.Type==='Movie'?embyFoldArrow():''}</summary>${movieMedia}</details>`:''}</div></article>`);
 embyBindImages();
 const current=popup.firstElementChild;embyDetailToneSync(current);
 if(current?.__detailLayer===layer)current.__toneMounted=true;
 const nextRange=popup.querySelector?.('.embyRangeRow');
 if(nextRange){if(keepRange.key&&nextRange.getAttribute('data-emby-range-row')===keepRange.key)nextRange.scrollLeft=keepRange.left;embyRevealRow(nextRange,nextRange.querySelector('.embyRange.pending')||nextRange.querySelector('.embyRange.current'))}
 const nextCards=popup.querySelector?.('.embyEpCards');
 if(nextCards){if(keepCards.key&&nextCards.getAttribute('data-emby-cards-key')===keepCards.key)nextCards.scrollLeft=keepCards.left;embyRevealRow(nextCards,nextCards.querySelector('.embyEpCard.current'))}
 const fold=popup.querySelector?.(item.Type==='Movie'?'.embyMovieMedia':'.embyEpisodeFold');
 if(fold?.dataset){fold.dataset.foldKey=foldKey;if(keepFold)fold.open=true}
 embyBindCopy(layer);
 if(isSeries&&layer.epViewMode!=='grid'&&!layer.cardsScrolled&&playable)layer.cardsScrolled=embyRevealEpisode(layer);
 const menu=layer.seasonMenu?popup.querySelector?.('.embySeasonPop'):null;
 if(menu){
  if(savedMenuTop!=null)menu.style.animation='none';
  const saved=savedMenuTop;
  // showLayer 还需恢复外层 scrollTop，下一帧绘制前再测量。
  requestAnimationFrame(()=>{
   if(!menu.isConnected)return;
   embyPlaceSeasonMenu(menu);
   const chosen=menu.querySelector('.current');
   menu.scrollTop=saved??(chosen?Math.max(0,chosen.offsetTop-(menu.clientHeight-chosen.offsetHeight)/2):0);
  });
 }
 popup.onscroll=()=>{
  embyGlassScroll(popup.firstElementChild);
  if(menu)embyPlaceSeasonMenu(menu);
  const art=popup.querySelector?.('.embyHeroMedia');
  if(!art){popup.onscroll=null;return}
  const y=Math.max(0,Math.min(Number(popup.scrollTop)||0,520));
  art.__embyParallax=Number(Math.min(y*.2,44).toFixed(1));
  art.style.transform=`translate3d(0,${art.__embyParallax}px,0)`;
 };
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
 const inlinePreparation=layer.kind==='embyDetail'&&aether&&!forceTranscode&&options.resume===undefined;
 if(!inlinePreparation)toast(aether?'正在准备 Aether 内核播放…':forceTranscode?'正在准备 Emby 兼容播放…':'正在准备 Emby 播放…');
 const linkTicket=embyLinkRequest();
 try{
  const reply=await embyBridge('embyPlay',{itemId,forceTranscode:!!forceTranscode,aether:!!aether});
  if(!embyValid(layer,seq,auth)||layer.playSeq!==playSeq||layer.signingOut)return;
  if(!reply?.ok)throw new Error(embyText(reply?.error));
  if(reply.reopened===true)return;
  embyLinkResult(layer,linkTicket);
  if(typeof reply.playbackId!=='string'||!reply.playbackId.trim())throw new Error('Emby 没有返回有效的播放句柄');
  const resume=Number(reply.resume),start=Number.isFinite(resume)&&resume>0?resume:0;
  // 内核切换时前端知道更精确的位置，随播放消息带给原生侧。
  const exact=Number(options.resume),resumeAt=Number.isFinite(exact)&&exact>0?exact:undefined;
  const method=['Transcode','LocalRemux','LocalProxy','Aether'].includes(reply.method)?reply.method:'DirectStream';
  if(!inlinePreparation)toast(method==='Aether'?(aether?'Emby 已响应，正在打开 Aether 内核…':'系统播放器不支持该片源，正在打开 Aether 内核…'):method==='LocalRemux'?'Emby 已响应，正在准备本机兼容播放窗口…':method==='LocalProxy'?'Emby 已响应，正在修正视频编码标记…':'Emby 已响应，正在打开系统播放器…');
  openSource({kind:'stream',origin:'emby',playbackId:reply.playbackId,start,session:`emby:${itemId}`,
   itemId,forceTranscode:!!forceTranscode,method,resume:resumeAt,title:typeof reply.title==='string'&&reply.title?reply.title:item.Name||'Emby',aether:method==='Aether'});
 }catch(error){
  if(embyValid(layer,seq,auth)&&layer.playSeq===playSeq){const message=error.message||'无法播放 Emby 内容';embyLinkResult(layer,linkTicket,message);layer.playError={id:itemId,text:message};if(!inlinePreparation)toast(message)}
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
