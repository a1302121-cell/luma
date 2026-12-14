'use strict';
const $=s=>document.querySelector(s), main=$('#main'), popup=$('#overlay'), watch=$('#watch'), v=$('#v');
const native=window.webkit?.messageHandlers?.luma;
const key='luma-demo-01';let state={saved:[],hist:{}};
try{const j=JSON.parse(localStorage.getItem(key));if(j&&Array.isArray(j.saved)&&j.hist){state.saved=j.saved.filter(x=>byId[x]);for(let f of films){let a=j.hist[f.id];if(a&&a.t>=0&&a.d>0&&a.t<=a.d&&Number.isFinite(a.when))state.hist[f.id]=a}}}catch(e){}
function save(){try{localStorage.setItem(key,JSON.stringify(state))}catch(e){}}
let toastTimer,tab='home',filter='全部',slide=0,layers=[],playing=null,me='收藏',query='';
const time=t=>Math.floor(t/60).toString().padStart(2,'0')+':'+Math.floor(t%60).toString().padStart(2,'0');
const act=(a,b,c='',label='',extra='')=>`<button data-act="${a}" class="${c}" ${label?'aria-label="'+label+'"':''} ${extra}>${b}</button>`;
const circle=(a,i,label)=>act(a,icon(i,21),'round',label);
const saved=id=>state.saved.includes(id), recent=()=>Object.keys(state.hist).sort((a,b)=>state.hist[b].when-state.hist[a].when);
function toast(text){clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').hidden=false;toastTimer=setTimeout(()=>$('#toast').hidden=true,1900)}
function poster(id,p,alt=''){return `<img src="media/${id}.jpg" alt="${alt}" style="--p:${p}%" draggable="false">`}
function tile(id){const f=byId[id];return act('info:'+id,`<div class="poster"><img src="media/${id}-p.jpg" alt="" draggable="false">${saved(id)?'<b>已收藏</b>':''}</div><strong>${f.title}</strong><small>${f.year} · ${f.types[0]}</small>`,'tile')}
function progress(id){const h=state.hist[id];return h&&!h.done?h.t:0}
function progressLabel(id){const h=state.hist[id];return h?(h.done?'已看完':'上次看到 '+time(h.t)):'播放片段'}
const playLabel=id=>progress(id)>0?'继续观看':state.hist[id]?.done?'重新播放':'播放片段';
function preview(id){const f=byId[id],h=state.hist[id];return `<div class="widepic">${poster(id,f.thumb)}<span class="round">${icon('play',14)}</span>${h?`<i style="width:${Math.min(h.t*100/h.d,100)}%"></i>`:''}</div>`}
function historyCard(id){return act('play:'+id,`${preview(id)}<strong>${byId[id].title}</strong><small>${progressLabel(id)}</small>`,'wide')}
function montage(c){let f=byId[c.ids[0]];return `<div class="montage">${poster(f.id,f.thumb)}<h3>${c.name}</h3><small>${c.ids.length} 部</small></div>`}
const addBtn=id=>act('save:'+id,icon(saved(id)?'yes':'plus'),`btn add ${saved(id)?'added':''}`,saved(id)?'取消收藏':'加入收藏');
const playBtn=(id,wide=false,group='')=>act('play:'+id+':'+group,icon('play',17)+playLabel(id),'btn gold'+(wide?' fill':''));
function info(f){return `<div class="meta"><span>${f.year}</span><span>${f.types.join(' · ')}</span><span>${f.duration}</span></div>`}
const discover=()=>`<div class="brand">${brand}映屿</div>`;
const searchButton=()=>circle('search','search','搜索影片');
const heroBody=()=>{const id=featured[slide],f=byId[id];return `${act('info:'+id,poster(id,f.pos),'hero-art',f.title+'详情')}<div class="intro"><div class="tag">今日精选</div>${act('info:'+id,'<h1>'+f.title+'</h1>')}${info(f)}<div class="actions">${playBtn(id)}${addBtn(id)}<div class="dots">${featured.map((x,i)=>act('slide:'+i,'',i===slide?'on':'',byId[x].title)).join('')}</div></div></div>`};
function shelf(title,items,more='',label='全部'){return `<section class="shelf"><div class="section-title"><h2>${title}</h2>${more?act(more,label+icon('next',14)):''}</div><div class="scroll">${items}</div></section>`}
const foot='<div class="foot">映屿 0.1.0 · 测试版<br>开放电影片段由 Blender Studio 出品</div>';
function home(){const cont=recent().filter(id=>progress(id)>0);return `<section class="hero" id="featured"><header class="top">${discover()}<div class="row">${searchButton()}${circle('tab:player','plus','打开视频')}</div></header><div id="heroBody">${heroBody()}</div></section>`+(cont.length?shelf('继续观看',cont.map(historyCard).join(''),'history','历史'):'')+shelf('精选短片',order.map(tile).join(''),'tab:library')+shelf('主题片单',collections.map((c,i)=>act('group:'+i,montage(c),'wide')).join(''))+foot}
function rowLink(a,i,t,sub){return act(a,icon(i,26)+`<span class="fill"><b>${t}</b><small>${sub}</small></span>`+icon('next',16),'actionRow')}
function page(t,body,action=''){return `<div class="page"><div class="head"><h1>${t}</h1>${action}</div>${body}</div>`}
function lib(){let types=['全部',...new Set(films.flatMap(f=>f.types))];return page('片库',`<div class="scroll chips">${types.map(t=>act('type:'+t,t,'pill '+(filter===t?'on':''))).join('')}</div><div class="grid">${order.filter(id=>filter==='全部'||byId[id].types.includes(filter)).map(tile).join('')}</div>`,searchButton())}
function playerPage(){return page('播放',rowLink('file','file','打开本地视频','从「文件」中选择视频')+`<h2>网络播放</h2><form id="urlform" class="inline"><label class="bar">${icon('link',19)}<input id="address" type="url" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="粘贴 HTTPS 视频直链" aria-label="视频地址" required></label><button class="btn gold">播放</button></form><small class="hint">使用自己的 MP4 或 HLS（m3u8）地址。地址不会加入历史记录。</small><h2>离线试播</h2><div class="grid">${order.map(tile).join('')}</div>`)}
function account(){const ids=me==='收藏'?state.saved:recent();return page('我的',`<div class="inline">${['收藏','历史'].map(t=>act('me:'+t,t+' '+(t==='收藏'?state.saved:recent()).length,'pill '+(me===t?'on':''))).join('')}</div><div class="space"></div>`+(ids.length?(me==='收藏'?`<div class="grid">${ids.map(tile).join('')}</div>`:`<div class="list">${ids.map(id=>act('info:'+id,preview(id)+`<span class="fill"><strong class="clip">${byId[id].title}</strong><small>${progressLabel(id)}</small></span>`+icon('next',17))).join('')}</div>`):`<div class="empty">${icon(me==='收藏'?'saved':'clock',35)}还没有${me==='收藏'?'收藏的影片':'观看记录'}${act('tab:library','去片库看看','btn')}</div>`)+`<div class="space"></div>`+rowLink('about','info','关于映屿','0.1.0 · 试播说明与片源版权'))}
function paint(keep=false){let pos=[...main.querySelectorAll('.scroll')].map(e=>e.scrollLeft),sy=scrollY;main.innerHTML=({home,library:lib,player:playerPage,me:account})[tab]();$('#nav').innerHTML=[['home','首页'],['library','片库'],['player','播放'],['me','我的']].map(([k,t])=>act('tab:'+k,icon(k,23)+t,tab===k?'on':'')).join('');if(keep)main.querySelectorAll('.scroll').forEach((e,i)=>e.scrollLeft=pos[i]||0);window.scrollTo(0,keep?sy:0)}
function list(ids,group='',active=''){return `<div class="list">${ids.map((id,i)=>act(`play:${id}:${group}`,`<span class="num">0${i+1}</span>${preview(id)}<span class="fill"><strong class="clip">${byId[id].title}</strong><small>${id===active?'当前播放':progressLabel(id)}</small></span>`+icon(id===active?'player':'next',18),id===active?'on':'')).join('')}</div>`}
function groupIdx(id){return collections.findIndex(c=>c.ids.includes(id))}
function details(id){let f=byId[id],i=groupIdx(id),c=collections[i];return `<article class="detail"><section class="hero"><header class="top">${circle('back','back','返回')}${circle('tab:home','home','回到首页')}</header><div class="hero-art">${poster(id,f.pos,f.title)}</div><div class="intro"><em>${f.en}</em><h1>${f.title}</h1>${info(f)}</div></section><div class="wrap"><div class="actions">${playBtn(id,true,i)}${addBtn(id)}</div><p class="copy">${f.intro}</p><small class="source">原片 ${f.duration} · 内置约 20 秒离线片段</small><h2>${c.name} · 选集</h2>${list(c.ids,i)}${act('about','Blender Studio · 片源与许可'+icon('next',12),'credit')}</div></article>`}
const header=t=>`<div class="head">${circle('back','back','返回')}<b>${t}</b>${circle('tab:home','home','回到首页')}</div>`;
function results(){let q=query.toLowerCase().trim(),r=films.filter(f=>[f.title,f.en,f.year,...f.types].join(' ').toLowerCase().includes(q));$('#results').innerHTML=`<span class="count">${q?'找到 '+r.length+' 部影片':'全部影片'}</span>`+(r.length?`<div class="grid">${r.map(f=>tile(f.id)).join('')}</div>`:`<div class="empty">${icon('search',30)}没有匹配的影片</div>`)}
function about(){return `<div class="page">${header('关于映屿')}<div class="about">${discover()}<p>v0.1.0 · 个人试用版</p><p>内置 8 部开放电影的节选。片单中的每一集是独立短片。仅在此设备保存样片的收藏和播放记录。本地文件和网络直链不会加入历史。</p><p>${native?'iOS 系统播放器':'WebKit 网页预览'} · 播放格式取决于设备。当前版本未接入 Rex 插件或影视服务。</p></div><div class="about license"><h3>影片与美术署名</h3><p>© Blender Foundation / Blender Studio，Spring 导演 Andy Goralczyk。视频选段通过 Wikimedia Commons 获取，封面和字标来自各影片项目页。为试播截取转码，配图有裁切、调色与排版。</p><p>《宇宙洗衣店》相关素材及改编采用 CC BY-SA 3.0，其他 7 部采用 CC BY 4.0。</p><p>https://creativecommons.org/licenses/by/4.0/<br>https://creativecommons.org/licenses/by-sa/3.0/</p>${films.map(f=>`<p>${f.en}<br><small>https://studio.blender.org/projects/${f.slug}/</small></p>`).join('')}</div></div>`}
function lock(){document.body.classList.toggle('lock',!watch.hidden||!popup.hidden)}
function showLayer(focus=false){let l=layers.at(-1);popup.hidden=!l;lock();if(!l){popup.innerHTML='';return}let {kind,id}=l;
 if(kind==='info')popup.innerHTML=details(id);
 if(kind==='group'){let c=collections[id];popup.innerHTML=`<div class="page group">${header('主题片单')}${montage(c)}${list(c.ids,id)}</div>`}
 if(kind==='about')popup.innerHTML=about();
 if(kind==='search'){popup.innerHTML=`<div class="page"><div class="search-line"><label class="bar">${icon('search',18)}<input id="query" type="search" enterkeyhint="search" placeholder="片名、类型或年份">${act('clear',icon('x',19),'','清空')}</label>${act('back','取消')}</div><div id="results"></div></div>`;$('#query').value=query;results();if(focus)$('#query').focus()}
 popup.scrollTop=l.scroll||0;
}
function refresh(){let l=layers.at(-1);if(l)l.scroll=popup.scrollTop;paint(true);showLayer()}
function track(id,t,d,done=false){if(!byId[id]||!Number.isFinite(d)||d<=0||!Number.isFinite(t)||t<.4)return;done=done||t>=d-.4;state.hist[id]={t:done?d:t,d,done,when:Date.now()};save()}
function leave(){if(playing){track(playing.id,v.currentTime,v.duration,v.ended);if(playing.blob)URL.revokeObjectURL(playing.blob)}playing=null;v.pause();v.removeAttribute('src');v.load();watch.hidden=true;refresh()}
window.lumaUpdate=({id,t,d,done,close,error})=>{track(id,t,d,done);if(close||error)refresh();if(error)toast('无法播放，请检查视频格式或网络')};
function openClip(id,g){let f=byId[id];if(!f)return;if(native){native.postMessage({kind:'clip',id,start:progress(id)});return}playWeb('media/'+id+'.mp4',f.title,id,g||String(groupIdx(id)))}
function playWeb(url,title,id='',group=''){
 if(playing){track(playing.id,v.currentTime,v.duration,v.ended);if(playing.blob)URL.revokeObjectURL(playing.blob)}v.pause();
 playing={id,group,blob:url.startsWith('blob:')?url:null,seek:id?progress(id):0};watch.hidden=false;watch.scrollTop=0;lock();$('#playing').textContent=title;$('#note').textContent='';$('#loading').hidden=false;
 v.poster=id?'media/'+id+'.jpg':'';v.src=url;v.playbackRate=1;v.load();let same=playing;v.play().catch(e=>{if(same===playing&&e.name==='NotAllowedError'){$('#loading').hidden=true;$('#note').textContent='轻点画面中的播放键开始播放'}});
 $('#tools').innerHTML=`<div class="scroll chips" style="margin:0">${act('restart',icon('replay',16)+'&nbsp;重播','pill')}${[.75,1,1.25,1.5,2].map(r=>act('rate:'+r,r+'×','pill '+(r===1?'on':''))).join('')}</div>`;
 $('#episodes').innerHTML=id?`<h2>${collections[group].name} · 选集</h2>${list(collections[group].ids,group,id)}`:'';
}
v.onloadedmetadata=()=>{if(playing?.seek>0&&playing.seek<v.duration-.4)v.currentTime=playing.seek;$('#loading').hidden=true};
v.onplaying=()=>{$('#loading').hidden=true;$('#note').textContent=''};v.onerror=()=>{if(!playing)return;$('#loading').hidden=true;$('#note').textContent='无法播放，请检查视频编码或地址是否可用。'};
v.onended=()=>{if(!playing)return;track(playing.id,v.duration,v.duration,true);$('#note').textContent=playing.id?'片段已结束，可以重播或切换选集。':'播放结束'};
v.ontimeupdate=()=>{if(playing&&(!playing.last||Date.now()-playing.last>1000)){track(playing.id,v.currentTime,v.duration,v.ended);playing.last=Date.now()}};
$('#leave').innerHTML=icon('down');$('#leave').onclick=leave;$('#full').innerHTML=icon('full');$('#full').onclick=()=>{try{if(v.webkitEnterFullscreen)v.webkitEnterFullscreen();else v.requestFullscreen().catch(()=>toast('请使用视频自带的全屏按钮'))}catch(e){toast('请使用视频自带的全屏按钮')}};
$('#local').onchange=e=>{let f=e.target.files[0];if(f)playWeb(URL.createObjectURL(f),f.name);e.target.value=''};
document.addEventListener('submit',e=>{e.preventDefault();try{let u=new URL($('#address').value.trim());if(u.protocol!=='https:'||u.username||u.password)throw Error();if(native)native.postMessage({kind:'url',url:u.href});else playWeb(u.href,u.hostname)}catch(e){toast('请使用有效的 HTTPS 直链')}});
document.addEventListener('input',e=>{if(e.target.id==='query'){query=e.target.value;results()}});
function go(t){tab=t;layers=[];showLayer();if(t==='library')filter='全部';paint()}
function slideTo(i){slide=(i+featured.length)%featured.length;$('#heroBody').innerHTML=heroBody()}
document.addEventListener('click',e=>{let b=e.target.closest('[data-act]');if(!b)return;let [a,x,y]=b.dataset.act.split(':');
 switch(a){case 'tab':go(x);break;
 case 'history':me='历史';go('me');break;
 case 'search':case 'info':case 'about':case 'group':if(a==='search')query='';if(layers.length)layers.at(-1).scroll=popup.scrollTop;layers.push({kind:a,id:x});showLayer(true);break;
 case 'clear':query=$('#query').value='';results();$('#query').focus();break;
 case 'save':if(saved(x))state.saved=state.saved.filter(id=>id!==x);else state.saved.unshift(x);save();refresh();toast(saved(x)?'已加入收藏':'已取消收藏');break;
 case 'slide':slideTo(+x);break;
 case 'back':layers.pop();showLayer();break;
 case 'type':filter=x;paint(true);break;
 case 'me':me=x;paint();break;
 case 'play':openClip(x,y);break;
 case 'file':if(native)native.postMessage({kind:'file'});else $('#local').click();break;
 case 'rate':v.playbackRate=+x;document.querySelectorAll('#tools button').forEach(btn=>btn.classList.toggle('on',btn===b));break;
 case 'restart':v.currentTime=0;v.play().catch(()=>{});break;
 }});
let start;main.addEventListener('touchstart',e=>{start=e.target.closest('#featured')&&e.touches.length===1?e.touches[0]:null},{passive:true});main.addEventListener('touchend',e=>{if(!start)return;let t=e.changedTouches[0],dx=t.clientX-start.clientX,dy=t.clientY-start.clientY;start=null;if(Math.abs(dx)>42&&Math.abs(dx)>Math.abs(dy)*1.4){if(e.cancelable)e.preventDefault();slideTo(slide-Math.sign(dx))}},{passive:false});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(playing)leave();else if(layers.length){layers.pop();showLayer()}}else if(e.key==='Enter'&&e.target.id==='query')e.target.blur()});
paint();
