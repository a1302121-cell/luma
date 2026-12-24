'use strict';
// Only the active request is kept in memory. Persistent history is limited to byId clips.
let nativeSource=null, recovery=null;
const issueBox=$('#playIssue');
const playbackIssues={
 startTimeout:['等了 18 秒，仍未开始播放','检查网络或视频地址后重试。'],
 stall:['缓冲时间过长','画面已停住 25 秒，请检查网络后重试。'],
 timeout:['连接超时','视频服务器没有及时响应，请稍后再试。'],
 offline:['网络未连接','联网后再试，或返回播放页选择离线短片。'],
 network:['连接已中断','请检查网络和链接有效期，确认地址直接指向视频。'],
 address:['地址无效','请使用不含账号和密码的 HTTPS 视频直链。'],
 format:['无法识别视频格式','建议使用 MP4（H.264 视频、AAC 音频）或兼容设备的 HLS 直链。'],
 decode:['设备无法解码','请确认文件完整，或换用 H.264 视频和 AAC 音频的 MP4 文件。'],
 file:['无法读取视频文件','确认文件已下载到本机且仍可访问，再从「文件」中选择。'],
 missing:['未找到试播片段','请返回片库试试其他短片。'],
 access:['无法访问这段视频','内容可能受到保护或链接已失效，请选择其他可用的视频。'],
 source:['视频无法打开','确认链接有效并直接指向 MP4 或 HLS 视频，或换用兼容的文件。'],
 clip:['试播片段无法打开','请重新加载，或返回片库选择其他短片。'],
 remux:['本机兼容播放失败','这段视频未能完成 MKV 重封装。请检查网络或尝试其他版本；DTS、TrueHD、HDR／杜比视界和图形字幕暂不保证兼容。'],
 bridge:['播放器暂时不可用','请关闭当前页面后重新打开。']
};
function showIssue(source,code,detail){
 if(!source){toast('视频无法播放，请重新选择');return}
 recovery=source;
 let [title,body]=playbackIssues[code]||playbackIssues.source;
 if(source.origin==='emby'&&['format','decode','source','access'].includes(code)) {
  body='Emby 可能返回了系统不支持的编码或封装。点「兼容重试」会重新协商 HLS，或对兼容编码的 MKV 在本机无损重封装；不需要服务器转码权限。';
 }
 // 原生侧已经知道具体原因（网络、编码标记等）时直接显示，比笼统提示有用。
 if(typeof detail==='string'&&detail.trim())body=detail.trim();
 $('#issueTitle').textContent=title;
 $('#issueText').textContent=source.kind==='stream' ? body+' 也可以返回后切换线路或重新获取。' : source.kind!=='url' && ['startTimeout','stall','source'].includes(code)
   ? (source.kind==='clip'?playbackIssues.clip[1]:playbackIssues.file[1]) : body;
 $('.issue-icon').innerHTML=icon(source.kind==='file'?'file':source.kind==='url'?'link':'player',24);
 $('#issueBack').textContent=source.kind==='url'?'修改地址':'返回';
 $('#issueRetry').textContent=source.origin==='emby'?'兼容重试':source.kind==='file'?'重新选择':'重试';
 if(!issueBox.open)issueBox.showModal();
}
function closeIssue(retry){
 const source=recovery;recovery=null;
 if(issueBox.open)issueBox.close();
 if(!source)return;
 if(retry){
  if(source.origin==='emby'){
   const layer=layers.at(-1);
   if(['embyHome','embyDetail'].includes(layer?.kind)&&typeof embyPlay==='function')embyPlay(layer,source.itemId,true,false);
   else toast('请返回 Emby 详情页重新选择视频');
   return;
  }
  if(source.origin==='jellyfin'){
   const layer=layers.at(-1);
   if(layer?.kind==='jellyfinHome'&&typeof jellyfinPlay==='function')jellyfinPlay(layer,source.itemId,true);
   else toast('请返回 Jellyfin 媒体库重新选择视频');
   return;
  }
  openSource(source.kind==='file'?{kind:'file'}:source);return;
 }
 if(source.kind==='url'){
  if(!$('#address'))go('player');
  const field=$('#address');field.value=source.url;field.focus();field.select();
 }
}
$('#issueBack').onclick=()=>closeIssue(false);
$('#issueRetry').onclick=()=>closeIssue(true);
issueBox.oncancel=()=>{recovery=null};
function openClip(id,group){if(Object.hasOwn(byId,id))openSource({kind:'clip',id,group:group||String(groupIdx(id))})}
function openSource(source){
 if(native){
  if(nativeSource)return;
  nativeSource=source;
  // 播放消息按需携带会话令牌、外挂字幕与弹幕，未声明的来源保持原样。
  const msg=source.kind==='clip'?{kind:'clip',id:source.id,start:progress(source.id)}:
   ['jellyfin','emby'].includes(source.origin)?{kind:'stream',origin:source.origin,playbackId:source.playbackId,aether:source.aether,resume:source.resume}:
   source.kind==='stream'?{kind:'stream',url:source.url,headers:source.headers||{},start:source.start||0,
    session:source.session,subtitles:source.subtitles,danmu:source.danmu,
    // origin 让原生侧知道这是网络线路（Emby 等可以续播到任意位置）。
    origin:source.origin}:source;
  // undefined 在桥接里没有明确语义，发出前剔除，避免原生侧收到空值。
  for(const key of Object.keys(msg))if(msg[key]===undefined)delete msg[key];
  try{native.postMessage(msg)}catch(_){nativeSource=null;showIssue(source,'bridge')}
  return;
 }
 if(source.kind==='file'&&!source.file){$('#local').click();return}
 if(source.kind==='file'&&!source.file.size){showIssue(source,'file');return}
 if(source.kind==='url'&&navigator.onLine===false){showIssue(source,'offline');return}
 playWeb(source);
}
window.lumaUpdate=({id,t,d,done,close,error,reason,detail,switch:swap,parked,parkedEnd})=>{
 if(parked){nativeSource=null;return}
 const source=nativeSource;
 if(id)track(id,t,d,done);
 if(parkedEnd||(!close&&!error))return;
 nativeSource=null;
 if(id)refresh();
 // 用户在内置内核里点了「系统内核」：同一部片换回系统播放器，从回报的位置继续。
 if(swap&&!error&&source?.origin==='emby'&&source.playbackId&&typeof embyPlay==='function'){
  const layer=layers.at(-1);
  if(layer&&['embyHome','embyDetail'].includes(layer.kind)){
   toast('已切回系统内核…');
   embyPlay(layer,source.itemId,false,!source.aether,{resume:Number(t)||0});
   return;
  }
 }
 if(source?.kind==='url'&&!error&&$('#address'))$('#address').value='';
 if(error && source?.origin==='emby' && !source.forceTranscode && source.method!=='LocalRemux' && ['format','decode','source'].includes(reason)) {
  const layer=layers.at(-1);
  if(['embyHome','embyDetail'].includes(layer?.kind)&&typeof embyPlay==='function') {
   toast('正在自动切换 Emby 兼容播放…');embyPlay(layer,source.itemId,true,false);return;
  }
 }
 if(error)showIssue(source,source?.kind==='clip'&&reason==='file'?'clip':reason,detail);
};
function releaseWeb(){
 const s=playing;if(!s)return;
 playing=null;clearInterval(s.timer);
 const media=s.media;
 track(s.id,media.currentTime,media.duration,media.ended);
 media.pause();media.removeAttribute('src');media.load();
 if(s.blob)URL.revokeObjectURL(s.blob);
}
function leave(){
 const s=playing;if(!s)return;
 releaseWeb();watch.hidden=true;lock();
 if(s.id)refresh();
 else if(s.source.kind==='url'&&$('#address'))$('#address').value='';
}
function failWeb(s,code){
 if(!s||s!==playing)return;
 releaseWeb();watch.hidden=true;lock();
 if(s.id)refresh();
 showIssue(s.source,code);
}
function mediaIssue(s){
 const code=s.media.error?.code;
 if(code===3)return 'decode';
 if(s.source.kind==='file')return code===4?'format':'file';
 if(s.id)return 'clip';
 if(navigator.onLine===false)return 'offline';
 return code===2?'network':'source';
}
function attemptPlay(s){
 if(!s||s!==playing)return;
 s.wantsPlay=true;s.previous=performance.now();s.wait=0;
 $('#note').textContent='';
 const rejected=e=>{
  if(s!==playing)return;
  if(e.name==='NotAllowedError'||(e.name==='AbortError'&&s.media.paused)){
   s.wantsPlay=false;$('#loading').hidden=true;$('#note').textContent='轻点视频上的播放键开始播放';return;
  }
  failWeb(s,mediaIssue(s));
 };
 try{s.media.play()?.catch(rejected)}catch(e){rejected(e)}
}
function checkWeb(s,now){
 if(!s||s!==playing)return;
 const media=s.media,elapsed=now-s.previous;s.previous=now;
 if(!s.wantsPlay||media.ended||document.hidden||elapsed<0||elapsed>3000){s.wait=0;return}
 if(!media.paused&&Math.abs(media.currentTime-s.position)>.01){
  s.started=true;s.wait=0;s.position=media.currentTime;$('#loading').hidden=true;return;
 }
 s.wait+=elapsed;
 if(s.wait>1400){$('#loading').textContent=s.started?'正在缓冲…':'准备播放…';$('#loading').hidden=false}
 if(s.wait>=(s.started?25000:18000))failWeb(s,s.started?'stall':'startTimeout');
}
document.addEventListener('visibilitychange',()=>{if(playing){playing.previous=performance.now();playing.wait=0}});
function playWeb(source){
 releaseWeb();
 const {id='',group=''}=source;
 let url,title,blob;
 try{
  if(source.kind==='clip'){title=byId[id].title;url='media/'+id+'.mp4'}
  else if(source.kind==='file'){title=source.file.name;url=blob=URL.createObjectURL(source.file)}
  else{title=new URL(source.url).hostname;url=source.url}
 }catch(_){showIssue(source,source.kind==='file'?'file':'address');return}
 // A fresh element keeps late events from the previous source out of this session.
 const media=document.createElement('video');
 media.id='v';media.controls=true;media.playsInline=true;media.preload='metadata';
 media.setAttribute('webkit-playsinline','');v.replaceWith(media);v=media;
 const s=playing={id,source,media,blob,started:false,position:0,wait:0,previous:performance.now()};
 const seek=id?progress(id):0;
 watch.hidden=false;watch.scrollTop=0;lock();$('#playing').textContent=title;
 $('#note').textContent='';$('#loading').textContent='准备播放…';$('#loading').hidden=false;
 if(id)media.poster='media/'+id+'.jpg';
 media.onloadedmetadata=()=>{
  if(playing===s&&seek>0&&seek<media.duration-.4)media.currentTime=seek;
 };
 media.onplay=()=>{if(playing===s){s.wantsPlay=true;s.wait=0;s.previous=performance.now()}};
 media.onplaying=()=>{if(playing===s){s.started=true;s.wait=0;$('#loading').hidden=true;$('#note').textContent=''}};
 media.onpause=()=>{if(playing===s){s.wantsPlay=false;s.wait=0;$('#loading').hidden=true}};
 media.onerror=()=>failWeb(s,mediaIssue(s));
 media.onended=()=>{
  if(playing!==s)return;
  s.wantsPlay=false;track(id,media.duration,media.duration,true);
  $('#loading').hidden=true;$('#note').textContent=id?'片段已结束，可以重播或切换选集。':'播放结束';
 };
 media.ontimeupdate=()=>{
  if(playing===s && (!s.last||Date.now()-s.last>1000)){
   track(id,media.currentTime,media.duration,media.ended);s.last=Date.now();
  }
 };
 $('#tools').innerHTML=`<div class="scroll chips" style="margin:0">${act('restart',icon('replay',16)+'&nbsp;重播','pill')}${[.75,1,1.25,1.5,2].map(r=>act('rate:'+r,r+'×','pill '+(r===1?'on':''))).join('')}</div>`;
 $('#episodes').innerHTML=id?`<h2>${collections[group].name} · 选集</h2>${list(collections[group].ids,group,id)}`:'';
 s.timer=setInterval(()=>checkWeb(s,performance.now()),1000);
 media.src=url;media.load();attemptPlay(s);
}
