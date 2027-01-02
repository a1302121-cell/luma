'use strict';
const $=s=>document.querySelector(s), main=$('#main'), popup=$('#overlay'), watch=$('#watch');
let v=$('#v');
const native=window.webkit?.messageHandlers?.luma;
const key='luma-demo-01';let state={saved:[],hist:{}};
try{const j=JSON.parse(localStorage.getItem(key));if(j&&Array.isArray(j.saved)&&j.hist){state.saved=j.saved.filter(x=>byId[x]);for(let f of films){let a=j.hist[f.id];if(a&&a.t>=0&&a.d>0&&a.t<=a.d&&Number.isFinite(a.when))state.hist[f.id]=a}}}catch(e){}
function save(){try{localStorage.setItem(key,JSON.stringify(state))}catch(e){}}
let toastTimer,tab='home',filter='全部',slide=0,layers=[],playing=null,query='',layerDepth=0,suppressLayerAnim=false,layerAnimTimer=0;
const time=t=>Math.floor(t/60).toString().padStart(2,'0')+':'+Math.floor(t%60).toString().padStart(2,'0');
const act=(a,b,c='',label='',extra='')=>`<button data-act="${a}" class="${c}" ${label?'aria-label="'+label+'"':''} ${extra}>${b}</button>`;
const circle=(a,i,label)=>act(a,icon(i,21),'round',label);
const saved=id=>state.saved.includes(id), recent=()=>Object.keys(state.hist).sort((a,b)=>state.hist[b].when-state.hist[a].when);
function toast(text){clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').hidden=false;const ms=Math.min(9000,Math.max(1900,1300+String(text||'').length*70));toastTimer=setTimeout(()=>$('#toast').hidden=true,ms)}
function poster(id,p,alt=''){return `<img src="media/${id}.jpg" alt="${alt}" style="--p:${p}%" draggable="false">`}
function tile(id){const f=byId[id];return act('info:'+id,`<div class="poster"><img src="media/${id}-p.jpg" alt="" draggable="false">${saved(id)?'<b>已收藏</b>':''}</div><strong>${f.title}</strong><small>${f.year} · ${f.types[0]}</small>`,'tile')}
function screenPage(body,cls=''){return `<div class="page td${cls?' '+cls:''}">${body}</div>`}
function pageHead(kicker,title,sub,action=''){return `<header class="page-top"><div class="kicker">${kicker}</div><h1>${title}</h1><p>${sub}</p>${action}</header>`}
function filmCard(id){const f=byId[id];return act('info:'+id,`<div class="art"><img src="media/${id}-p.jpg" alt="" draggable="false"><span class="badge">${saved(id)?'已收藏':'短片'}</span><span class="score">${f.duration}</span></div><div class="cap"><b>${f.title}</b><span>${f.types[0]} · ${f.year}</span></div>`,'film-card')}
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
function shelf(title,items,more='',label='全部'){return `<section class="shelf"><div class="section-title"><h2>${title}</h2>${more?act(more,label+icon('next',14)):''}</div><div class="scroll">${items}</div></section>`}
const foot='<div class="foot">映屿 0.11.170 · 测试版<br>开放电影片段由 Blender Studio 出品</div>';
function home(){
 const cont=recent().filter(id=>progress(id)>0);
 const hour=new Date().getHours(),greet=hour<6?'夜深了':hour<12?'早上好':hour<18?'下午好':'晚上好';
 const d=new Date(),when=`${greet} · ${d.getMonth()+1} 月 ${d.getDate()} 日 · 周${'日一二三四五六'[d.getDay()]}`;
 
 const h0=state.hist[cont[0]],pct=h0&&h0.d?Math.min(100,Math.round(h0.t/h0.d*100)):0;
 const svc=typeof embyEntryLink==='function'?`<button class="svc glass" data-act="emby"><span class="svc-icon">${icon('link',18)}</span><span class="svc-info"><b>Emby 媒体库</b><span><i class="live-dot"></i>连接你的媒体服务器</span></span>${icon('next',16)}</button>`:'';
 return `<header class="home-top"><div class="greet"><small>${when}</small><h1>小帅，<em>今晚看点什么</em></h1></div><div class="top-tools">${circle('notice','bell','通知')}<button class="avatar" data-act="tab:me">帅</button></div></header>
 <div class="hero-carousel" id="heroCarousel"><div class="hero-track">${featured.slice(0,4).map((hid,i)=>{const hf=byId[hid];return `<article class="hero-card hero-slide" data-hero="${i}"><img src="media/${hid}-p.jpg" alt="${hf.title}" draggable="false"><div class="scrim"></div><div class="hero-badges"><span class="pill-tag hot">今日精选</span><span class="pill-tag">${hf.types.join(' · ')}</span></div><div class="hero-copy"><div class="kicker">${hf.en}</div><h2>${hf.title}</h2><div class="sub">${hf.types.join(' · ')}</div><div class="hero-meta"><span>${hf.year}</span><span class="dot"></span><span>${hf.types[0]}</span><span class="dot"></span><span>${hf.duration}</span></div><div class="hero-actions">${act('play:'+hid,'立即播放','btn-main')}${act('save:'+hid,icon(saved(hid)?'yes':'like',17),'btn-glass glass',saved(hid)?'取消收藏':'喜欢')}${act('save:'+hid,icon('plus',17),'btn-glass glass',saved(hid)?'已在片单':'加入片单')}</div></div></article>`}).join('')}</div><div class="hero-dots">${featured.slice(0,4).map((_,i)=>`<button class="hero-dot${i===slide?' on':''}" data-hero-dot="${i}" aria-label="第 ${i+1} 张"></button>`).join('')}</div></div>
 ${cont.length?`<section class="sec"><div class="sec-head"><h3>继续观看</h3>${act('resume','全部')}</div><button class="cw-card glass" data-act="play:${cont[0]}"><div class="cw-thumb"><img src="media/${cont[0]}-p.jpg" alt="" draggable="false"><span class="mini-play"></span></div><div class="cw-info"><h4>${byId[cont[0]].title}</h4><p>${progressLabel(cont[0])} · 已看 ${pct}%</p><div class="cw-progress"><i style="width:${pct}%"></i></div></div><span class="cw-more">${icon('next',18)}</span></button></section>`:''}
 <section class="sec"><div class="sec-head"><h3>为你精选</h3>${act('tab:library','更多')}</div><div class="grid2">${order.slice(0,4).map(filmCard).join('')}</div></section>
 ${svc}
 <button class="svc glass" data-act="modules"><span class="svc-icon">${icon('info',18)}</span><span class="svc-info"><b>模块中心</b><span>片源模块 · TMDB · 自检</span></span>${icon('next',16)}</button>`;
}
function moduleLink(){
 const modules=(typeof moduleCache==='undefined'?[]:moduleCache||[]).filter(m=>m.enabled!==false);
 const sub=modules.length?modules.map(m=>m.title).slice(0,2).join(' · ')+(modules.length>2?' 等 '+modules.length+' 个':''):'导入单文件模块';
 return act('modules',`<span class="showImages">${['sing','sprite','cosmos'].map(id=>`<img src="media/${id}-p.jpg" alt="">`).join('')}</span><span class="fill"><small>外部模块</small><strong>模块中心</strong></span><span class="moreMix"><span class="clip">${escapeText(sub)}</span>${icon('next',15)}</span>`,'showLink');
}
function tmdbLink(){
 return act('tmdb',`<span class="showImages">${['coffee','hero','wing'].map(id=>`<img src="media/${id}-p.jpg" alt="">`).join('')}</span><span class="fill"><small>元数据</small><strong>TMDB 发现</strong></span><span class="moreMix">海报与简介${icon('next',15)}</span>`,'showLink');
}
function rowLink(a,i,t,sub){return act(a,icon(i,26)+`<span class="fill"><b>${t}</b><small>${sub}</small></span>`+icon('next',16),'actionRow')}
function page(t,body,action=''){return `<div class="page td"><div class="head"><h1>${t}</h1>${action}</div>${body}</div>`}
function lib(){let types=['全部',...new Set(films.flatMap(f=>f.types))];const list=order.filter(id=>filter==='全部'||byId[id].types.includes(filter));return screenPage(pageHead('Library','片库','按类型筛选，找到下一部要看的')+`<div class="chips">${types.map(t=>act('type:'+t,t,'chip '+(filter===t?'on':''))).join('')}</div><div class="lib-grid">${list.map(filmCard).join('')}</div>${list.length?'':`<div class="empty libEmpty">${icon('library',24)}<b>该类型暂无影片</b><span>换个类型，或回到「全部」看看</span></div>`}`,'libPage')}
function explore(){const hot=order.slice(0,5);return screenPage(pageHead('Discover','探索','搜索片名、演员，或看看大家在追什么')+`<div class="search-box glass">${icon('search',18)}<input id="query" type="search" enterkeyhint="search" placeholder="搜索片名、演员、类型" autocomplete="off" value="${query.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;')}"><button class="clearBtn" data-act="clear" hidden>清空</button></div><section class="sec"><div class="sec-head"><h3>热门搜索</h3><span>实时榜单</span></div><div class="idx-list">${hot.map((id,i)=>{const f=byId[id];return act('info:'+id,`<span class="idx-rank">${i+1}</span><span class="idx-thumb"><img src="media/${id}-p.jpg" alt="" draggable="false"></span><span class="idx-info"><b>${f.title}</b><span>${f.types[0]} · ${f.year}</span></span>${icon('next',16)}`,'idx-row')}).join('')}</div></section><section class="sec"><div class="sec-head"><h3>全部影片</h3><span>${films.length} 部</span></div><div class="search-grid" id="results">${films.map(f=>filmCard(f.id)).join('')}</div></section>`,'explorePage')}
function playerPage(){return screenPage(pageHead('Player','播放','本地文件、网络直链与离线试播')+`<div class="group glass"><div class="group-title">本地</div>${rowLink('file','file','打开本地视频','从「文件」中选择视频')}</div><div class="group glass"><div class="group-title">网络播放</div><form id="urlform" class="inline"><label class="bar">${icon('link',19)}<input id="address" type="url" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="粘贴 HTTPS 视频直链" aria-label="视频地址" required></label><button class="btn gold">播放</button></form><small class="hint">使用自己的 MP4 或 HLS（m3u8）地址。地址不会加入历史记录。</small></div><div class="sec-head"><h2>离线试播</h2><span>${order.length} 部</span></div><div class="grid grid2">${order.map(filmCard).join('')}</div>`,'playerPage')}
function resumePage(l){
 const seg=(l&&l.seg)||'resume';
 const title={resume:'继续观看',history:'历史',fav:'收藏'}[seg];
 const kicker={resume:'Continue',history:'History',fav:'Saved'}[seg];
 const ids=(seg==='fav'?state.saved.slice():recent().filter(id=>seg==='history'||(progress(id)>0&&!state.hist[id].done)));
 const grid=seg==='fav'&&ids.length?`<div class="resume-grid">${ids.map(filmCard).join('')}</div>`:'';
 const rows=seg==='fav'?'':ids.map(id=>{
  const h=state.hist[id]||{},p=h.d?Math.min(100,Math.round((h.done?h.d:h.t)/h.d*100)):0;
  return act('play:'+id,`<div class="rw-thumb"><img src="media/${id}-p.jpg" alt="" draggable="false"></div><div class="rw-info"><strong>${byId[id].title}</strong><small>${h.done?'已看完':progressLabel(id)}${h.done||!p?'':' · 已看 '+p+'%'}</small><i class="rw-bar"><b style="width:${p}%"></b></i></div>${icon('play',17)}`,'rw glass');
 }).join('');
 const empty={resume:'没有未看完的内容',history:'还没有观看记录',fav:'还没有收藏'}[seg];
 return `<div class="page td resume-page">
 <div class="resume-top">${circle('back','back','返回')}<div class="page-top"><div class="kicker">${kicker}</div><h1>${title}</h1></div></div>
 <div class="resume-filters"><div class="chips seg-row">${[['resume','继续'],['history','历史'],['fav','收藏']].map(([k,t])=>`<button class="chip ${k===seg?'on':''}" data-act="seg:${k}">${t}</button>`).join('')}</div><span class="resume-count">${ids.length} 部</span></div>
 ${grid||`<div class="resume-list">${rows||`<div class="empty">${icon('clock',35)}${empty}</div>`}</div>`}
 </div>`;
}
function account(){const watched=recent().length,going=recent().filter(id=>progress(id)>0).length;
 const rows=(list,empty)=>list.length?list.slice(0,3).map(id=>act('info:'+id,`<span class="row-icon">${icon('clock',18)}</span><span class="row-info"><b>${byId[id].title}</b><span>${progressLabel(id)}</span></span>`+(progress(id)>0?'<span class="state">继续</span>':''),'row')).join(''):`<div class="row"><span class="row-info"><b>${empty}</b><span>去片库挑一部吧</span></span></div>`;
 return screenPage(pageHead('Profile','我的','播放记录、片单与连接的服务')
 +`<div class="profile-card"><div class="profile-top"><div class="big-avatar">帅</div><div><h2>小帅</h2><p>已看 ${watched} 部短片</p></div><span class="pro">LUMA</span></div><div class="stats"><div class="stat"><b>${going}</b><span>正在观看</span></div><div class="stat"><b>${watched}</b><span>已看影片</span></div><div class="stat"><b>${state.saved.length}</b><span>片单收藏</span></div></div></div>`
 +`<div class="group glass"><div class="group-title">最近观看</div>${rows(recent().slice(0,2),'还没有观看记录')}</div>`
 +`<div class="group glass"><div class="group-title">服务与设置</div>${typeof embyEntryLink==='function'?act('emby',`<span class="row-icon">${icon('link',18)}</span><span class="row-info"><b>Emby 媒体库</b><span>连接你的媒体服务器</span></span>`+icon('next',17),'row'):''}${act('modules',`<span class="row-icon">${icon('library',18)}</span><span class="row-info"><b>模块中心</b><span>导入和管理模块</span></span>`+icon('next',17),'row')}${act('about',`<span class="row-icon">${icon('info',18)}</span><span class="row-info"><b>关于映屿</b><span>试播说明与片源版权</span></span>`+icon('next',17),'row')}</div>`,'mePage');}

let heroTimer=null;
function mountHero(){const el=$('#heroCarousel');if(!el||!el.querySelector)return;const track=el.querySelector('.hero-track'),dots=[...el.querySelectorAll('.hero-dot')];if(!track||!track.scrollTo||!dots.length)return;const width=()=>track.clientWidth||1;let i=Math.min(Math.max(slide,0),dots.length-1);const mark=n=>dots.forEach((d,k)=>d.classList.toggle('on',k===n));const go=n=>{i=(n+dots.length)%dots.length;slide=i;track.scrollLeft=i*width();mark(i)};track.scrollTo({left:i*width(),behavior:'auto'});const start=()=>{clearInterval(heroTimer);heroTimer=setInterval(()=>go(i+1),5200)};dots.forEach((d,k)=>d.addEventListener('click',()=>{go(k);start()}));track.addEventListener('scroll',()=>{const n=Math.round(track.scrollLeft/width());if(n!==i){i=n;slide=n;mark(n)}},{passive:true});track.addEventListener('touchstart',()=>clearInterval(heroTimer),{passive:true});track.addEventListener('touchend',start,{passive:true});start()}
function paint(keep=false){clearInterval(heroTimer);let pos=[...main.querySelectorAll('.scroll')].map(e=>e.scrollLeft),sy=scrollY;main.innerHTML=({home,library:lib,explore,player:playerPage,me:account})[tab]();$('#nav').innerHTML=[['home','首页'],['library','片库'],['explore','探索'],['me','我的']].map(([k,t])=>act('tab:'+k,icon(k==='explore'?'search':k,23)+t,tab===k?'tab on':'tab')).join('');if(keep)main.querySelectorAll('.scroll').forEach((e,i)=>e.scrollLeft=pos[i]||0);window.scrollTo(0,keep?sy:0);mountHero()}
function list(ids,group='',active=''){return `<div class="list">${ids.map((id,i)=>act(`play:${id}:${group}`,`<span class="num">0${i+1}</span>${preview(id)}<span class="fill"><strong class="clip">${byId[id].title}</strong><small>${id===active?'当前播放':progressLabel(id)}</small></span>`+icon(id===active?'player':'next',18),id===active?'on':'')).join('')}</div>`}
function groupIdx(id){return collections.findIndex(c=>c.ids.includes(id))}
function details(id,moduleItem){let f=byId[id],i=groupIdx(id),c=collections[i];
 const eps=c.ids.map((x,n)=>act('play:'+x+':'+i,String(n+1).padStart(2,'0'),x===id?'ep on':'ep',byId[x].title)).join('');
 return `<article class="detail td">
 <div class="d-cover"><div class="bg" style="background-image:url('media/${id}.jpg')"></div></div>
 ${act('back',icon('back',20),'back-fab','返回')}
 <div class="d-sheet">
  <div class="d-head"><img class="d-poster" src="media/${id}-p.jpg" alt="${f.title}"><div class="d-title"><div class="latin">${f.en}</div><h1>${f.title}</h1><div class="d-meta"><span>${f.year}</span><span>${f.types.join(' · ')}</span><span>${f.duration}</span></div></div></div>
  <div class="d-actions">${act('play:'+id+':'+i,icon('play',17)+playLabel(id),'btn-main')}${act('save:'+id,icon(saved(id)?'yes':'plus',20),'icon-act glass',saved(id)?'取消收藏':'加入收藏')}${act('about',icon('info',20),'icon-act glass','关于映屿')}</div>
  <div class="sec-line"><h3>选集</h3><span class="epmeta">${c.name} · ${c.ids.length} 部</span></div>
  <div class="ep-grid">${eps}</div>
  <div class="d-desc"><div class="lbl">Story</div><p>${moduleItem?escapeText(moduleItem.description):f.intro}</p><div class="d-tags">${f.types.map(t=>'<span>'+t+'</span>').join('')}</div></div>
  <div class="src"><span class="dot"></span><div class="src-info"><b>内置片源</b><span>${c.name} · 本地离线片段</span></div><em>离线</em></div>
  ${moduleItem?`<div class="src"><span class="dot"></span><div class="src-info"><b>外部模块</b><span>${escapeText(moduleItem.subtitle||'')}</span></div><em>在线</em></div>`:''}
  ${act('about','Blender Studio · 片源与许可'+icon('next',12),'credit')}
 </div></article>`}

const header=t=>`<div class="head">${circle('back','back','返回')}<b>${t}</b>${circle('tab:home','home','回到首页')}</div>`;
function results(){const q=query.trim(),r=films.filter(f=>[f.title,f.en,f.year,...f.types].join(' ').toLowerCase().includes(q.toLowerCase()));const g=$('#results');if(g)g.innerHTML=r.length?r.map(f=>filmCard(f.id)).join(''):`<div class="empty">${icon('search',30)}没有匹配的影片</div>`;const h=g&&g.closest('.sec')&&g.closest('.sec').querySelector('.sec-head');if(h)h.innerHTML=`<h3>${q?'搜索结果':'全部影片'}</h3><span>${r.length} 部</span>`;const c=document.querySelector('.clearBtn');if(c)c.hidden=!q}
function about(){return screenPage(pageHead('About','关于映屿','版本、片源与许可')+`<div class="about">${discover()}<p>v${escapeText(window.LumaAppVersion||'未知') } · 个人试用版</p><p>内置 8 部开放电影的节选。片单中的每一集是独立短片。仅在此设备保存样片的收藏和播放记录。本地文件和网络直链不会加入历史。</p><p>${native?'iOS 系统播放器':'WebKit 网页预览'} · 播放格式取决于设备。内置离线片单可直接播放；导入模块后可在模块中心启用，模块在独立沙箱中运行，仅能访问 HTTPS 公网地址。模块提供的外挂字幕与弹幕会在系统播放器上叠加显示。</p></div><div class="about license"><h3>影片与美术署名</h3><p>© Blender Foundation / Blender Studio，Spring 导演 Andy Goralczyk。视频选段通过 Wikimedia Commons 获取，封面和字标来自各影片项目页。为试播截取转码，配图有裁切、调色与排版。</p><p>《宇宙洗衣店》相关素材及改编采用 CC BY-SA 3.0，其他 7 部采用 CC BY 4.0。</p><p>https://creativecommons.org/licenses/by/4.0/<br>https://creativecommons.org/licenses/by-sa/3.0/</p>${films.map(f=>`<p>${f.en}<br><small>https://studio.blender.org/projects/${f.slug}/</small></p>`).join('')}</div>`,'aboutPage')}
function lock(){document.body.classList.toggle('lock',!watch.hidden||!popup.hidden)}
// 首帧就隔离「我的」，无需等待接口或图片。Emby 的转场与侧滑只移动内容。
function isEmbySurface(layer){return layer?.kind==='embyHome'||layer?.kind==='embyDetail'}
// A two-page transition only for direct Emby home → catalog navigation.
let embyCatalogFrame=null;
function embyCatalogRoute(layer,home){
 return layer?.kind==='embyHome'&&layer.home===false&&!layer.searchMode&&layer.browseMode==='catalog'&&home?.kind==='embyHome'&&home.home===true;
}
function embyCatalogOwned(frame){return frame&&frame.auth===embyAuthSeq&&frame.owner===embyHomeMemoryKey()}
function embyCatalogHere(frame=embyCatalogFrame){return embyCatalogOwned(frame)&&layers.at(-1)===frame.layer&&layers.at(-2)===frame.home}
function embyCatalogReduced(){return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches}
function embyCatalogStop(frame){
 clearTimeout(frame.timer);frame.timer=0;frame.phase='';
 popup.classList.remove('embyCatalogMoving');
 frame.shell.classList.remove('embyCatalogVisible');
 for(const node of [popup,frame.surface]){
  node.style.removeProperty('--emby-catalog-duration');node.style.removeProperty('--emby-catalog-shift');
 }
}
function embyCatalogDrop(frame){
 embyCatalogStop(frame);popup.classList.remove('embyCatalogPilot');frame.shell.remove();
 if(embyCatalogFrame===frame)embyCatalogFrame=null;
}
function embyCatalogCapture(layer,home){
 const page=popup.querySelector?.(':scope > .embyStreamPage');
 if(!page||!popup.before||!embyHomeMemoryKey()||embyCatalogReduced())return null;
 const shell=document.createElement('div'),surface=document.createElement('div');
 shell.className='embyCatalogUnderlay';shell.setAttribute('aria-hidden','true');
 surface.className='embyCatalogHomeSurface';surface.inert=true;
 const scroll=popup.scrollTop;
 const rails=Array.from(page.querySelectorAll('.embyFocusRail,.embyShelfScroll'),node=>[node,node.scrollLeft]);
 const body=page.querySelector('#embyBody');if(body)body.removeAttribute('id');
 shell.append(surface);popup.before(shell);surface.append(page);surface.scrollTop=scroll;
 for(const [node,x] of rails)node.scrollLeft=x;
 return embyCatalogFrame={layer,home,page,body,scroll,rails,shell,surface,auth:embyAuthSeq,owner:embyHomeMemoryKey(),phase:'',timer:0};
}
function embyCatalogPlace(frame,x,duration=0){
 popup.style.transition='';
 popup.classList.remove('embyIn','embyBack','embySearchHomeBack');
 const width=popup.clientWidth||window.innerWidth;
 x=Math.min(width,Math.max(0,x));
 popup.classList.add('embyCatalogMoving');frame.shell.classList.add('embyCatalogVisible');
 popup.style.setProperty('--emby-catalog-shift',x+'px');
 frame.surface.style.setProperty('--emby-catalog-shift',((x-width)*.33)+'px');
 for(const node of [popup,frame.surface])node.style.setProperty('--emby-catalog-duration',duration+'ms');
}
function embyCatalogSettle(frame,phase,x,duration){
 clearTimeout(frame.timer);frame.phase=phase;
 embyCatalogPlace(frame,x,duration);
 frame.timer=setTimeout(()=>{
  if(embyCatalogFrame!==frame)return;
  if(frame?.phase==='leaving'&&embyCatalogHere(frame))popLayer(true);
  else {
   const rerender=frame.pending&&embyCatalogHere(frame);
   embyCatalogStop(frame);
   if(rerender){frame.pending=false;frame.layer.scroll=popup.scrollTop;showLayer()}
  }
 },duration+25);
}
function embyCatalogReturn(frame){
 if(!embyCatalogHere(frame)||frame.phase==='leaving')return;
 if(embyCatalogReduced()){popLayer(true);return}
 const width=popup.clientWidth||window.innerWidth;
 const x=Math.max(0,popup.getBoundingClientRect().left);
 embyCatalogPlace(frame,x);void popup.offsetWidth;
 embyCatalogSettle(frame,'leaving',width,Math.max(145,Math.round(300*(1-x/width))));
}
// One retained Emby route, owned by the adjacent detail only. The original
// scroll surface stays connected; only the front sheet moves above it.
let embyDetailFrame=null;
function embyDetailOwned(f){
 return f&&f.auth===embyAuthSeq&&f.owner===embyHomeMemoryKey()&&
  (!f.parent.searchMode||embySearchOwned(f.parent));
}
function embyDetailHere(f=embyDetailFrame){
 return !!f&&f===embyDetailFrame&&layers.at(-1)===f.layer&&layers.at(-2)===f.parent&&embyDetailOwned(f);
}
// Capture the actual tapped node, not another instance with the same item id.
// x is the existing back-gesture progress: 1 = card, 0 = full detail.
function embyZoomRect(anchor,width,height){
 const r=anchor?.getBoundingClientRect?.();
 if(!r||!(width>0&&height>0&&r.width>1&&r.height>1)||r.left>=width||r.top>=height||r.left+r.width<=0||r.top+r.height<=0)return null;
 return {left:r.left,top:r.top,w:r.width,h:r.height,width,height};
}
function embyZoomSource(page,button,action,image){
 if(!button||!image||embyCatalogReduced()||!page.contains(button)||button.dataset.act!==action)return null;
 const anchor=button.querySelector('.poster')||button;
 const rect=embyZoomRect(anchor,popup.clientWidth,popup.clientHeight);
 if(!rect)return null;
 const focus=button.matches('.embyFocusSlide')||button.matches('.embyHomeHeroSkeleton .embyPreview');
 if(focus){
  const art=button.closest('.embyHomeHero,.embyHomeHeroSkeleton');
  if(!art)return null;
  return {anchor,button,action,rect,art,poster:image,focus};
 }
 const radius=parseFloat(getComputedStyle(anchor).borderTopLeftRadius)||0;
 const art=document.createElement('div');art.className='embyZoomArt';art.setAttribute('aria-hidden','true');
 const poster=document.createElement('img');poster.alt='';poster.referrerPolicy='no-referrer';
 const imageStyle=getComputedStyle(image);
 poster.style.objectPosition=imageStyle.objectPosition;
 poster.src=image.currentSrc||image.src;
 const mist=poster.cloneNode();art.append(poster,mist);
 return {anchor,button,action,rect,radius,art,poster,mist,focus:false};
}
function embyZoomMeasure(f){
 const z=f.zoom;
 if(!z||!f.page.contains(z.anchor)||z.button.dataset.act!==z.action)return;
 // The underlay is not scaled. Re-read after rail settling, rotation or resize.
 const rect=embyZoomRect(z.anchor,popup.clientWidth,popup.clientHeight);
 if(rect)z.rect=rect;
}
function embyZoomGeometry(rect,radius,x){
 const p=1-x;
 const ramp=(a,b)=>{const t=Math.max(0,Math.min(1,(p-a)/(b-a)));return t*t*(3-2*t)};
 const w=rect.w*x+rect.width*p,h=rect.h*x+rect.height*p;
 const r=(radius+(25-radius)*ramp(0,.68))*(1-ramp(.72,1));
 return {w,h,r,sx:w/rect.width,sy:h/rect.height,move:`translate3d(${rect.left*x}px,${rect.top*x}px,0)`,
  blur:ramp(.13,.59),surface:ramp(.34,.89),copy:ramp(.47,.95),shade:.23*ramp(.05,.81)};
}
// V5: one reversible clock. x is the same finger progress as the other cards.
// No recorded frames or fixed phone coordinates; the two live titles set the baseline.
function embyFocusPose(x){
 const t=480*(1-x),phase=(lo,hi)=>{
  const p=Math.max(0,Math.min(1,(t-lo)/(hi-lo)));return p*p*(3-2*p);
 };
 const q=Math.min(1,t/330),u=1-(1-q)**3*(1+3*q);
 const lift=phase(0,95)*(1-phase(95,330));
 return {u,lift,scale:1+.2*u,unfold:phase(30,330),home:1-phase(5,145),tags:1-phase(0,112),
  primary:phase(112,249),handoff:phase(105,302),title:t>=330?1:0,intro:phase(148,300),
  extra:phase(210,480),back:phase(208,330)};
}
function embyFocusPlace(f){
 const z=f.zoom,r=z.rect,m=embyFocusPose(f.x),u=m.u;
 const page=popup.firstElementChild,hero=page?.querySelector('.embyHero');
 const title=hero?.querySelector('.embyHeroTitle');
 const name=title?.querySelector('.embyDetailLogo.ready:not([hidden])')||title?.querySelector('h1');
 const label=z.button.querySelector('.embyPreview:not(.sameHero) .embyFocusCopy')||z.button.querySelector('.embyFocusCopy');
 const word=label?.querySelector('.hasLogo>.embyFocusLogo:not([hidden])')||label?.querySelector('strong');
 // Offset coordinates are unaffected by the transforms set on the previous frame.
 const bottom=(node,root)=>{
  let y=node.offsetHeight;
  for(let n=node;n&&n!==root;n=n.offsetParent)y+=n.offsetTop;
  return y;
 };
 const from=label&&word?bottom(label,z.button)-label.offsetHeight+word.offsetHeight:r.h-64;
 const dest=title?bottom(title,page):r.h-48;
 const scroll=popup.scrollTop||0,top=r.top*(1-u)-scroll*u;
 const delta=(dest-from)*u,base=top+from+delta;
 const left=label?.offsetLeft||16,anchor=hero?.querySelector('.embyHeroCopy')?.offsetLeft||0;
 const end=title?title.offsetLeft+anchor:16;
 const gain=word?.offsetHeight&&name?.offsetHeight?Math.min(name.offsetHeight/word.offsetHeight,
  (r.width-end-12)/Math.max(1,word.offsetWidth)):1;
 const inset=12*m.lift,y=5*m.lift,radius=27*m.lift;
 const first=r.top+r.h,edge=first+(r.height-first)*m.unfold;
 const clip=`inset(${y}px ${inset}px ${Math.max(0,r.height-edge)}px round ${radius}px)`;
 const a=f.under.style,b=popup.style,write=(style,key,value)=>style.setProperty('--fm-'+key,value);
 f.under.classList.add('embyFocusMoving');popup.classList.add('embyFocusMoving');
 write(a,'clip',`inset(${y}px ${inset}px 0 round ${radius}px)`);
 write(a,'shift',`${top-r.top}px`);write(a,'scale',m.scale);
 // Keep the poster's actual scroll translation, not the title's baseline.
 // A scroll event can be one frame late, so use the last painted offset.
 const parallax=hero?.querySelector('.embyHeroMedia')?.__embyParallax||0;
 write(a,'parallax',`${parallax*u}px`);
 write(a,'mask',`${100/m.scale}%`);write(a,'home',m.home);write(a,'tags',m.tags);
 write(a,'shelf',1-m.handoff);write(a,'row',`${Math.max(0,edge-first-52)+18*m.handoff}px`);
 write(a,'word',1-m.title);write(a,'line',`${word?.offsetHeight||0}px`);
 write(a,'label',`translate3d(${(end-left)*u}px,${delta}px,0) scale(${1+(gain-1)*u})`);
 write(b,'clip',clip);write(b,'title',m.title);write(b,'primary',m.primary);
 write(b,'intro',m.intro);write(b,'extra',m.extra);write(b,'back',m.back);
 write(b,'origin',`${end}px ${dest}px`);
 write(b,'copy',`translate3d(${(left-end)*(1-u)}px,${base-dest+scroll}px,0) scale(${m.scale/1.2})`);
}
function embyFocusRest(f){
 for(const node of [f.under,popup]){
  node.classList.remove('embyFocusMoving');
  for(const key of Array.from(node.style))if(key.startsWith('--fm-'))node.style.removeProperty(key);
 }
}
function embyZoomPlace(f){
 if(f.zoom.focus){embyFocusPlace(f);return}
 const z=f.zoom,g=embyZoomGeometry(z.rect,z.radius,f.x);
 const s=z.art.style;
 // Only the small art proxy changes layout. The live detail stays at its final
 // width throughout, including while seasons, metadata and the hero arrive.
 s.width=g.w+'px';s.height=g.h+'px';s.borderRadius=g.r+'px';s.transform=g.move;
 z.mist.style.opacity=g.blur;z.poster.style.opacity=1-g.blur;
 // Keep the card opaque behind the live sheet so the library never bleeds through.
 s.boxShadow=`0 12px 38px rgba(0,0,0,${.37*Math.sin(Math.PI*f.x)})`;
 f.under.style.filter=`brightness(${1-g.shade})`;
 popup.classList.add('embyZoomMoving');
 popup.style.setProperty('--zoom-transform',`${g.move} scale(${g.sx},${g.sy})`);
 popup.style.setProperty('--zoom-round',`${g.r/g.sx}px / ${g.r/g.sy}px`);
 popup.style.setProperty('--zoom-alpha',g.surface);
 popup.style.setProperty('--zoom-copy',g.copy);
}
function embyZoomRest(f){
 if(f.zoom.focus){embyFocusRest(f);return}
 popup.classList.remove('embyZoomMoving');
 for(const prop of ['--zoom-transform','--zoom-round','--zoom-alpha','--zoom-copy'])popup.style.removeProperty(prop);
 f.zoom.art.hidden=true;
}
function embyZoomRun(f,from,to,duration,finish){
 const token=f.token;
 let start;
 const tick=now=>{
  if(token!==f.token||f!==embyDetailFrame)return;
  if(!embyDetailHere(f)){embyDetailDrop(f);return}
  start??=now;
  const u=Math.min(1,(now-start)/duration);
  if(u>=1){finish();return}
  const eased=f.zoom.focus?u:1-(1-u)**3*(1+1.85*u);
  embyDetailPlace(f,from+(to-from)*eased);
  f.raf=requestAnimationFrame(tick);
 };
 f.raf=requestAnimationFrame(tick);
 f.timer=setTimeout(finish,duration+450);
}
function embyDetailCapture(parent,layer,page,zoom){
 if(embyDetailFrame||!popup.before||page.parentNode!==popup||!popup.animate)return false;
 const under=document.createElement('div');under.className='embyDetailUnderlay';
 under.inert=true;under.setAttribute('aria-hidden','true');
 const rails=Array.from(page.querySelectorAll('.embyFocusRail,.embyShelfScroll,.embySearchRail'),node=>[node,node.scrollLeft]);
 const f=embyDetailFrame={parent,layer,page,under,rails,zoom,scroll:parent.scroll,phase:'prepare',
  owner:embyHomeMemoryKey(),auth:embyAuthSeq,animations:[],token:0};
 if(zoom?.focus){
  // Moving a loaded slide to another scroll surface restarts its CSS reveal in WebKit.
  // Retain the decoded image at full opacity for both reparent operations.
  zoom.button.classList.add('embyArtRetained');
  // A cached card and the first live slide may be different titles.
  // Retain the tapped preview until its page is back in the foreground.
  const preview=zoom.poster?.closest?.('.embyPreview.ready');
  if(preview?.__hold)f.releasePreview=preview.__hold();
  zoom.art.closest('.embyHomeContentArrive')?.classList.remove('embyHomeContentArrive');
 }
 popup.before(under);under.append(page);under.scrollTop=f.scroll;
 for(const [node,x] of rails)node.scrollLeft=x;
 if(zoom){
  if(zoom.focus)popup.classList.add('embyFocusDetail');
  else popup.before(zoom.art);
  f.resize=()=>{
   if(!embyDetailHere(f))return;
   embyZoomMeasure(f);
   if(f.phase)embyDetailPlace(f,f.x);
  };
  window.addEventListener('resize',f.resize);
 }
 popup.classList.add('embyDetailSheet');
 embyDetailPlace(f,embyCatalogReduced()?0:1);
 return true;
}
function embyDetailStop(f){
 ++f.token;clearTimeout(f.timer);
 if(f.raf)cancelAnimationFrame(f.raf);
 for(const a of f.animations){a.onfinish=null;a.cancel()}
 f.animations=[];f.raf=0;
}
function embyDetailDrop(f,restore=false,keepZoom=false){
 embyDetailStop(f);
 let retainedArt=null;
 if(f.zoom){
  window.removeEventListener('resize',f.resize);
  if(f.zoom.focus){
   embyFocusRest(f);popup.classList.remove('embyFocusDetail');
  }else if(keepZoom){
   retainedArt=f.zoom.art;
   popup.classList.remove('embyZoomMoving');
   for(const prop of ['--zoom-transform','--zoom-round','--zoom-alpha','--zoom-copy'])popup.style.removeProperty(prop);
   retainedArt.hidden=false;
  }else{
   embyZoomRest(f);f.zoom.art.remove();
  }
 }
 popup.classList.remove('embyDetailSheet');popup.style.removeProperty('--emby-sheet-x');
 if(restore){
  popup.replaceChildren(f.page);popup.scrollTop=f.scroll;
  for(const [node,x] of f.rails)node.scrollLeft=x;
  if(retainedArt)popup.append(retainedArt);
 }
 f.under.remove();embyDetailFrame=null;
 f.releasePreview?.(restore);
 return retainedArt;
}
function embyDetailFilter(x){return `blur(${(1-x)*5}px) brightness(${.76+x*.24})`}
function embyDetailPlace(f,x){
 f.x=Math.min(1,Math.max(0,x));
 if(f.zoom){if(!f.zoom.focus)f.zoom.art.hidden=false;embyZoomPlace(f);return}
 popup.style.setProperty('--emby-sheet-x',f.x*100+'%');
 f.under.style.filter=embyDetailFilter(f.x);
}
function embyDetailSettle(f,phase,to,duration){
 if(!embyDetailHere(f))return;
 const from=f.x;
 if(f.zoom?.focus&&phase==='canceling')duration=Math.max(74,480*from);
 embyDetailStop(f);f.phase=phase;
 const token=f.token;
 const finish=()=>{
  if(f!==embyDetailFrame||token!==f.token)return;
  if(!embyDetailHere(f)){embyDetailDrop(f);return}
  embyDetailPlace(f,to);embyDetailStop(f);
  if(phase==='leaving'){popLayer(true);return}
  if(f.zoom)embyZoomRest(f);
  f.phase='';f.under.style.filter='none';
  if(f.pending){f.pending=false;showLayer()}
  if(f.layer.entryText)embyFinishEntryLogo(f);
 };
 if(embyCatalogReduced()||Math.abs(from-to)<.001){finish();return}
 if(f.zoom){embyZoomRun(f,from,to,duration,finish);return}
 // Both animations are created in the same frame, with identical timing.
 const options={duration,easing:phase==='entering'?'cubic-bezier(.38,.08,.24,1)':'cubic-bezier(.25,.55,.25,1)',fill:'both'};
 const sheet=popup.animate([from,to].map(x=>({transform:`translate3d(${x*100}%,0,0)`})),options);
 const library=f.under.animate([from,to].map(x=>({filter:embyDetailFilter(x)})),options);
 f.animations=[sheet,library];sheet.onfinish=finish;
 f.timer=setTimeout(finish,duration+180);
}
function embyDetailEnter(f){
 if(embyCatalogReduced()){
  if(f.zoom)embyZoomRest(f);
  f.phase='';f.under.style.filter='none';
  if(f.layer.entryText)embyFinishEntryLogo(f);
  return
 }
 const start=()=>{
  if(embyDetailHere(f)&&f.phase==='prepare')embyDetailSettle(f,'entering',0,f.zoom?.focus?480:f.zoom?515:560);
 };
 // Don't charge synchronous layout, first artwork and bridge work to the slide.
 f.raf=requestAnimationFrame(()=>{f.raf=requestAnimationFrame(start)});
 f.timer=setTimeout(start,180);
}
function embyDetailReturn(f){
 if(!embyDetailHere(f)||f.phase==='leaving')return;
 if(f.zoom){
  const dragging=f.phase==='dragging';
  if(!f.phase)embyZoomMeasure(f);
  embyDetailSettle(f,'leaving',1,f.zoom.focus?Math.max(74,400*(1-f.x)):Math.max(145,(dragging?390:450)*(1-f.x)));
  return;
 }
 if(f.phase!=='dragging')f.x=Math.max(0,Math.min(1,popup.getBoundingClientRect().left/(popup.clientWidth||window.innerWidth)));
 embyDetailSettle(f,'leaving',1,Math.max(145,Math.round(355*(1-f.x))));
}
function showLayer(focus=false,previous=null){
 const l=layers.at(-1),emby=isEmbySurface(l),depth=layers.length;
 const detail=embyDetailFrame;
 let returned=null,retainedArt=null;
 if(detail&&!embyDetailHere(detail)){
  if(l===detail.parent&&previous===detail.layer&&embyDetailOwned(detail))returned=detail;
  retainedArt=embyDetailDrop(detail,!!returned,!!returned);
 }else if(detail&&(detail.phase==='dragging'||detail.phase==='leaving')){
  detail.pending=true;return;
 }
 let frame=embyCatalogFrame,restored=null,entering=false;
 if(embyCatalogHere(frame)&&frame.phase==='dragging'){
  frame.pending=true;return; // Keep the original touch target attached through the gesture.
 }
 if(frame){
  if(!embyCatalogOwned(frame)||!layers.includes(frame.home)||!layers.includes(frame.layer)){
   if(embyCatalogOwned(frame)&&l===frame.home&&previous===frame.layer){
    restored=frame;
    if(frame.body)frame.body.id='embyBody';
    popup.replaceChildren(frame.page);popup.scrollTop=frame.scroll;
    for(const [node,x] of frame.rails)node.scrollLeft=x;
   }
   embyCatalogDrop(frame);frame=null;
  }else if(l!==frame.layer){embyCatalogStop(frame)}
 }
 if(!frame&&depth===layerDepth+1&&embyCatalogRoute(l,layers.at(-2))){
  frame=embyCatalogCapture(l,layers.at(-2));entering=!!frame;
 }
 const preserveScroll=frame&&frame.layer===l&&frame.phase&&depth===layerDepth?popup.scrollTop:null;
 popup.classList.toggle('embyCatalogPilot',embyCatalogHere(frame)&&!embyCatalogReduced());
 popup.classList.toggle('embySurface',emby);
 document.body.classList.toggle('embyDetailOpen',['embyDetail','jellyfinDetail'].includes(l?.kind));stopDiscovery();popup.hidden=!l;lock();if(!l){clearTimeout(layerAnimTimer);popup.classList.remove('embyIn','embyBack','embySearchHomeBack','layerIn','layerBack');popup.innerHTML='';layerDepth=0;cancelExternal();popup.style.transition='none';popup.style.transform='';popup.style.opacity='';requestAnimationFrame(()=>{popup.style.transition=''});return}
 // 打开新层前清掉上一次手势可能留下的位移，避免弹层停在半屏。
 if(!popup.dataset.sliding&&(popup.style.transform||popup.style.opacity)){popup.style.transition='none';popup.style.transform='';popup.style.opacity='';requestAnimationFrame(()=>{if(!popup.dataset.sliding)popup.style.transition=''})}
 // 层级变化时给一层轻量过渡：进入从右侧浮入，返回从左侧浮回，
 // 不再靠手势也显得连贯（手势滑出时由 app.js 末尾的动画负责，跳过这里）。
 if(entering||restored||detail){
  clearTimeout(layerAnimTimer);
  popup.classList.remove('layerIn','layerBack','embyIn','embyBack','embySearchHomeBack');
 }
 if(depth!==layerDepth&&!suppressLayerAnim&&!entering&&!restored&&!detail){
  const forward=depth>layerDepth;
  popup.classList.remove('layerIn','layerBack','embyIn','embyBack','embySearchHomeBack');
  void popup.offsetWidth;
  const searchReturn=!forward&&previous?.kind==='embyHome'&&previous.searchMode&&l.kind==='embyHome'&&l.home===true;
  const back=searchReturn?'embySearchHomeBack':'embyBack';
  popup.classList.add(emby?(forward?'embyIn':back):(forward?'layerIn':'layerBack'));
  // 动画结束后摘掉类（fill:both 的 transform 会常驻，盖住后续手势位移）；
  // 后台或被系统降级时 animationend 不触发，所以再加一个定时兜底。
  clearTimeout(layerAnimTimer);
  layerAnimTimer=setTimeout(()=>popup.classList.remove('layerIn','layerBack','embyIn','embyBack','embySearchHomeBack'),300);
 }
 suppressLayerAnim=false;
 layerDepth=depth; let {kind,id}=l;
 if(returned){
  embyResumeDetailParent(returned);
  if(retainedArt?.isConnected)retainedArt.remove();
 }
 else if(kind==='embyHome')embyHomeLayer(l,restored?.page);
 if(kind==='embyDetail')embyDetailLayer(l);
 if(kind==='jellyfinHome')jellyfinHomeLayer(l);
 if(kind==='jellyfinDetail')jellyfinDetailLayer(l);
 if(kind==='modules')moduleCenter(l);
 if(kind==='moduleLogs')renderModuleLogs(l);
 if(kind==='tmdbHome')tmdbHomeLayer(l);
 if(kind==='tmdbDetail')renderTmdb(l);
 if(kind==='external')externalBrowse(l);
 if(kind==='externalDetail')renderExternalDetail(l,l.item);
 if(kind==='extStreams')renderStreams(l);
 if(kind==='showcase')showDiscovery(l);
 if(kind==='info')popup.innerHTML=details(id,l.moduleItem);
 if(kind==='group'){let c=collections[id];popup.innerHTML=`<div class="page group td">${header('主题片单')}${montage(c)}${list(c.ids,id)}</div>`}
 if(kind==='about')popup.innerHTML=about();
 if(kind==='resume')popup.innerHTML=resumePage(layers.at(-1));
 popup.scrollTop=preserveScroll??(l.scroll||0);
 if(detail?.zoom?.focus&&detail.phase&&!returned&&embyDetailHere(detail))embyFocusPlace(detail);
 if(detail?.phase==='prepare'&&!returned&&!detail.raf&&embyDetailHere(detail))embyDetailEnter(detail);
 if(entering){
  popup.style.transition='';
  embyCatalogPlace(frame,popup.clientWidth||window.innerWidth);void popup.offsetWidth;
  embyCatalogSettle(frame,'entering',0,325);
 }
}
function refresh(){
 let l=layers.at(-1);if(l)l.scroll=popup.scrollTop;
 const address=$('#address')?.value;
 paint(true);showLayer();
 if(address && $('#address'))$('#address').value=address;
}
function track(id,t,d,done=false){if(!byId[id]||!Number.isFinite(d)||d<=0||!Number.isFinite(t)||t<.4)return;done=done||t>=d-.4;state.hist[id]={t:done?d:t,d,done,when:Date.now()};save()}
// Session control and media event handlers are in playback.js.
$('#leave').innerHTML=icon('down');$('#leave').onclick=()=>leave();$('#full').innerHTML=icon('full');$('#full').onclick=()=>{try{if(v.webkitEnterFullscreen)v.webkitEnterFullscreen();else v.requestFullscreen().catch(()=>toast('请使用视频自带的全屏按钮'))}catch(e){toast('请使用视频自带的全屏按钮')}};
$('#local').onchange=e=>{let f=e.target.files[0];if(f)openSource({kind:'file',file:f});e.target.value=''};
document.addEventListener('submit',e=>{
 if(e.target.id!=='urlform')return;
 e.preventDefault();
 try{let u=new URL($('#address').value.trim());if(u.protocol!=='https:'||!u.hostname||u.username||u.password)throw Error();openSource({kind:'url',url:u.href})}
 catch(_){toast('请使用有效的 HTTPS 直链')}
});
document.addEventListener('input',e=>{if(e.target.id==='query'){query=e.target.value;results();const cb=document.querySelector('.clearBtn');if(cb)cb.hidden=!query.trim()}});
// 手势滑出时，popLayer 内部的进入动画要跳过，否则会叠加两次。
function popLayer(quiet=false){
 if(!quiet&&embyDetailHere()){embyDetailReturn(embyDetailFrame);return}
 if(!quiet&&embyCatalogHere()){embyCatalogReturn(embyCatalogFrame);return}
 const previous=layers.pop();
 if(previous?.kind==='external'||previous?.kind==='externalDetail')cancelExternal();
 if(['jellyfinHome','jellyfinDetail'].includes(previous?.kind)&&typeof jellyfinInvalidate==='function')jellyfinInvalidate(previous);
 if(['embyHome','embyDetail'].includes(previous?.kind)&&typeof embyInvalidate==='function')embyInvalidate(previous);
 if(quiet)suppressLayerAnim=true;
 showLayer(false,previous);
}
// 动画结束就摘掉类，避免 fill:both 的 transform 常驻、盖住之后的内联手势位移。
popup.addEventListener('animationend',e=>{
 if(e.target===popup&&(popup.classList.contains('layerIn')||popup.classList.contains('layerBack'))){
  popup.classList.remove('layerIn','layerBack');
 }
});
function go(t){for(const l of layers)if(['embyHome','embyDetail'].includes(l.kind)&&typeof embyInvalidate==='function')embyInvalidate(l);tab=t;layers=[];showLayer();if(t==='library')filter='全部';paint()}
document.addEventListener('click',e=>{let b=e.target.closest('[data-act]');if(!b)return;let [a,x,y]=b.dataset.act.split(':');
 switch(a){case 'tab':go(x);break;
 case 'resume':if(layers.length)layers.at(-1).scroll=popup.scrollTop;layers.push({kind:'resume'});showLayer(true);break
 case 'seg':if(layers.length){layers.at(-1).seg=x;showLayer();}break;
 case 'notice':toast('暂无新通知');break;case 'info':case 'about':case 'group':case 'showcase':if(layers.length)layers.at(-1).scroll=popup.scrollTop;layers.push({kind:a,id:x});showLayer(true);break;
 case 'modules':if(layers.length)layers.at(-1).scroll=popup.scrollTop;layers.push({kind:'modules'});showLayer(true);loadModules().catch(()=>{});break;
 case 'moduleImport':moduleImport();break;
 case 'moduleDemo':moduleDemo();break;
 case 'moduleToggle':moduleToggle(x);break;
 case 'moduleRemove':moduleRemove(x);b.disabled=true;break;
 case 'moduleOpen':openExternalModule(x);break;
 case 'moduleLogs':moduleLogs(x);break;
 case 'tmdb':openTmdbHome();break;
 case 'jellyfin':openJellyfinHome();break;
 case 'jellyfinItem':{const l=layers.at(-1);if(l?.kind==='jellyfinHome')jellyfinOpenFolder(l,l.items.find(r=>r.Id===x));break}
 case 'jellyfinPlay':{const l=layers.at(-1);if(l?.kind==='jellyfinHome')jellyfinPlay(l,x);break}
 case 'jellyfinUp':{const l=layers.at(-1);if(l?.kind==='jellyfinHome')jellyfinBack(l);break}
 case 'jellyfinRetry':{const l=layers.at(-1);if(l?.kind==='jellyfinHome')jellyfinRetry(l);break}
 case 'jellyfinMore':{const l=layers.at(-1);if(l?.kind==='jellyfinHome')jellyfinMore(l);break}
 case 'jellyfinSignOutPage':{const l=layers.at(-1);if(l?.kind==='jellyfinHome')jellyfinSignOut(l);break}
 case 'jellyfinDetail':{const l=layers.at(-1);if(l?.kind==='jellyfinHome')jellyfinOpenDetail(l,x);break}
 case 'jellyfinRetryDetail':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinDetailRetry(l);break}
 case 'jellyfinSeason':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinSelectSeason(l,x);break}
 case 'jellyfinEpisode':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinSelectEpisode(l,x);break}
 case 'jellyfinRange':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinJumpRange(l,x);break}
 case 'jellyfinEpView':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinSetEpisodeView(l,x);break}
 case 'jellyfinDetailPlay':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinPlay(l,x);break}
 case 'jellyfinEpisodesMore':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinEpisodesMore(l);break}
 case 'jellyfinEpisodesRetry':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinEpisodesRetry(l);break}
 case 'jellyfinSeasonsRetry':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinSeasonsRetry(l);break}
 case 'jellyfinSummary':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinToggleSummary(l);break}
 case 'jellyfinMediaRetry':{const l=layers.at(-1);if(l?.kind==='jellyfinDetail')jellyfinMediaRetry(l);break}
 case 'emby':openEmbyHome();break;
 case 'embyItem':{const l=layers.at(-1);if(l?.kind==='embyHome')embyOpenItem(l,embyActionValue(x),b);break}
 case 'embyPlay':{const l=layers.at(-1);if(['embyHome','embyDetail'].includes(l?.kind))embyPlay(l,embyActionValue(x));break}
 case 'embyLibrary':{const l=layers.at(-1);if(l?.kind==='embyHome')embyChooseLibrary(l,embyActionValue(x));break}
 case 'embyOpenSearch':{const l=layers.at(-1);if(l?.kind==='embyHome')embyOpenGlobalSearch(l);break}
 case 'embySearchLayout':
 case 'embyGlobalCancel':case 'embyGlobalClear':case 'embySearchFilter':case 'embySearchMore':case 'embySearchRetry':
 case 'embySearchEdit':case 'embySearchDelete':case 'embySearchHistoryClear':case 'embySearchRecent':
  embyGlobalSearchAction(layers.at(-1),a,x);break;
 case 'embyOpenAll':{const l=layers.at(-1);if(l?.kind==='embyHome')embyOpenAll(l);break}
 case 'embyRecent':{const l=layers.at(-1);if(l?.kind==='embyHome')embyRecent(l);break}
 case 'embySort':{const l=layers.at(-1);if(l?.kind==='embyHome')embySort(l,embyActionValue(x));break}
 case 'embyMode':{const l=layers.at(-1);if(l?.kind==='embyHome')embySetMode(l,x);break}
 case 'embyGenre':{const l=layers.at(-1);if(l?.kind==='embyHome'){const id=embyActionValue(x),row=l.genres?.find(item=>String(item.Id)===String(id));if(row)embyChooseGenre(l,row.Id,row.Name)}break}
 case 'embyType':{const l=layers.at(-1);if(l?.kind==='embyHome')embySetType(l,x||'');break}
 case 'embyClear':{const l=layers.at(-1);if(l?.kind==='embyHome')embySearch(l,'');break}
 case 'embyMore':{const l=layers.at(-1);if(l?.kind==='embyHome')embyMore(l);break}
 case 'embyUp':{const l=layers.at(-1);if(l?.kind==='embyHome')embyBack(l);break}
 case 'embyRetry':{const l=layers.at(-1);if(['embyHome','embyDetail'].includes(l?.kind))embyRetry(l);break}
 case 'embySeasonMenu':{const l=layers.at(-1);if(l?.kind==='embyDetail'){l.seasonMenu=!l.seasonMenu;l.scroll=popup.scrollTop;embyRender(l)}break}
 case 'embyRange':{const l=layers.at(-1);if(l?.kind==='embyDetail')embyJumpRange(l,embyActionValue(x),Number(y));break}
 case 'embySeason':{const l=layers.at(-1);if(l?.kind==='embyDetail')embySelectSeason(l,embyActionValue(x));break}
 case 'embyEpisode':{const l=layers.at(-1);if(l?.kind==='embyDetail')embySelectEpisode(l,embyActionValue(x));break}
 case 'embyEpView':{const l=layers.at(-1);if(l?.kind==='embyDetail')embySetEpisodeView(l,x);break}
 case 'embySummary':b.toggleEmbyCopy?.();break
 case 'embyMediaRetry':{const l=layers.at(-1);if(l?.kind==='embyDetail')embyRetryMediaInfo(l);break}
 case 'embySeasonsMore':case 'embySeasonsRetry':{const l=layers.at(-1);if(l?.kind==='embyDetail')embyLoadSeasons(l,a==='embySeasonsMore');break}
 case 'embyEpisodesMore':case 'embyEpisodesRetry':{const l=layers.at(-1);if(l?.kind==='embyDetail')embyLoadEpisodes(l,a==='embyEpisodesMore');break}
 case 'embySignOutPage':{const l=layers.at(-1);if(l?.kind==='embyHome')embySignOut(l);break}
 case 'tmdbType':{const l=layers.at(-1);if(l?.kind==='tmdbHome'&&l.type!==x){l.type=x;l.page=1;l.keyword='';l.items=[];loadTmdbHome(l)}break}
 case 'tmdbPrev':{const l=layers.at(-1);if(l?.kind==='tmdbHome'&&l.page>1){l.page--;loadTmdbHome(l)}break}
 case 'tmdbNext':{const l=layers.at(-1);if(l?.kind==='tmdbHome'&&l.hasNext){l.page++;loadTmdbHome(l)}break}
 case 'tmdbItem':tmdbHomeItem(x);break;
 case 'tmdbPlay':playTmdb(layers.at(-1));break;
 case 'tmdbLine':tmdbPlayLine(x,y);break;
  case 'tmdbSeason':tmdbSeason(x);break;
 case 'tmdbEp':tmdbEpisode(x);break;
  case 'tmdbRetry':tmdbRetry();break;
 case 'extEntry':extEntry(x);break;
 case 'extPrev':case 'extNext':extPage(a==='extPrev'?-1:1);break;
 case 'extInfo':extInfo(x);break;
 case 'extEp':extEpisode(x);break;
 case 'extPlay':externalPlay(layers.at(-1));break;
 case 'extStream':chooseStream(layers.at(-1),Number(x));break;
 case 'extDetailRetry':loadExternalDetail(layers.at(-1));break;
 case 'extBack':case 'back':popLayer();break;
 case 'extRetry':{const l=layers.at(-1);if(l?.kind==='external'){if(l.inspect)loadExternal(l);else inspectExternal(l)}break}
 case 'clear':{query='';const qi=$('#query');if(qi)qi.value='';const cb=document.querySelector('.clearBtn');if(cb)cb.hidden=true;results();if(qi)qi.focus();break}
 case 'save':if(saved(x))state.saved=state.saved.filter(id=>id!==x);else state.saved.unshift(x);save();refresh();toast(saved(x)?'已加入收藏':'已取消收藏');break;
 break;
 case 'type':filter=x;paint(true);break;
 
 case 'play':openClip(x,y);break;
 case 'file':openSource({kind:'file'});break;
 case 'rate':if(playing){v.playbackRate=+x;document.querySelectorAll('#tools button').forEach(btn=>btn.classList.toggle('on',btn===b))}break;
 case 'restart':if(playing){v.currentTime=0;attemptPlay(playing)}break;
 }});
document.addEventListener('keydown',e=>{if($('#playIssue').open)return;if(e.key==='Escape'){if(layers.at(-1)?.searchMode&&(e.isComposing||e.keyCode===229||layers.at(-1).searchComposing))return;if(playing)leave();else if(layers.length)popLayer();}else if(e.key==='Enter'&&e.target.id==='query')e.target.blur()});
// discovery.js renders once all page helpers are ready.

// 左滑返回：iOS 习惯是从屏幕左缘往右滑。只在弹层上生效，
// 垂直滚动与横向滚动的列表（.scroll、分集网格）都不抢手势。
(()=>{
 const host=document.querySelector('#overlay');
 if(!host)return;
 const EDGE=44;       // 必须从左缘 EDGE 像素内开始
 const TRIGGER=76;    // 横向位移超过这个值才返回
 const MAX_DRAG=60;   // 跟手位移上限，超出部分打折，避免整页飞出
 let sx=0,sy=0,dx=0,dy=0,tracking=false,armed=false,dragging=false,sliding=false,slideTimer=0,lastTouchAt=0;
 const blocked=t=>!!(t.closest&&t.closest('.scroll,.tmdbEpGrid,.embyFocusRail,.embyShelfScroll,.embySearchRail,.embyEpGrid,.embyEpCards,.embySeasons,.extRanges,select,input,textarea,.dots'));
 const ease='transform .24s cubic-bezier(.32,.72,0,1),opacity .24s ease';
 let contentDrag=null,gestureLayer=null,gestureCatalog=null,gestureDetail=null,moveX=0,moveAt=0,speed=0;
 function reset(withEase){
  if(sliding)return;
  host.classList.remove('layerIn','layerBack');
  const target=contentDrag||host;
  contentDrag=null;gestureLayer=null;
  target.style.transition=withEase?ease:'none';
  target.style.transform='';
  target.style.opacity='';
  if(withEase)setTimeout(()=>{if(!dragging&&!sliding)target.style.transition=''},260);
 }
 // 手势被打断（多指、来电、下拉通知、触摸丢失等）时兜底复位，绝不让弹层停在半屏。
 function abortGesture(){
  if(gestureDetail){
   const f=gestureDetail;gestureDetail=null;gestureLayer=null;
   tracking=armed=dragging=false;
   if(embyDetailHere(f)&&f.phase==='dragging')embyDetailSettle(f,'canceling',0,220);
   return;
  }
  const frame=gestureCatalog||(embyCatalogHere()&&embyCatalogFrame.phase==='dragging'?embyCatalogFrame:null);gestureCatalog=null;
  tracking=false;armed=false;dragging=false;
  if(frame){if(embyCatalogHere(frame)&&frame.phase==='dragging')embyCatalogSettle(frame,'canceling',0,220);gestureLayer=null;return}
  reset(true);
 }
 host.addEventListener('touchstart',e=>{
  lastTouchAt=Date.now();
  if(e.touches.length!==1){
   // 多指：若上一次是拖动中被打断，必须复位，否则弹层停在半屏。
   if(dragging||host.style.transform)abortGesture();
   tracking=false;return;
  }
  if(gestureDetail?.phase==='dragging'||embyCatalogHere()&&embyCatalogFrame.phase==='dragging'){abortGesture();return}
  gestureDetail=null;
  if(embyDetailHere()){
   if(embyDetailFrame.phase){tracking=false;return}
   gestureDetail=embyDetailFrame;
  }
  const t=e.touches[0];
  gestureCatalog=null;
  const frame=embyCatalogHere()&&!embyCatalogReduced()?embyCatalogFrame:null;
  if(frame?.phase){tracking=false;return}
  gestureCatalog=frame;moveX=t.clientX;moveAt=lastTouchAt;speed=0;
  tracking=layers.length>0&&!sliding&&!blocked(e.target);
  if(!tracking)return;
  // 进场动画带 fill:both，会盖住内联 transform，先摘掉再跟手。
  host.classList.remove('layerIn','layerBack');
  gestureLayer=layers.at(-1);
  sx=t.clientX;sy=t.clientY;dx=0;dy=0;
  // 只有从左缘开始才算返回手势，避免和系统侧滑冲突。
  armed=sx<=EDGE;dragging=false;
 },{passive:true});
 host.addEventListener('touchmove',e=>{
  lastTouchAt=Date.now();
  if(!tracking||!armed)return;
  if(e.touches.length!==1){abortGesture();return}
  const t=e.touches[0];
  dx=t.clientX-sx;dy=t.clientY-sy;
  // 先判方向：竖向意图明确就让给滚动。
  if(!dragging){
   if(Math.abs(dy)>Math.abs(dx)&&Math.abs(dy)>12){tracking=false;return}
   if(dx<=0)return;
   if(Math.abs(dx)>6){
    if(gestureLayer!==layers.at(-1)){tracking=false;return}
    if(gestureDetail){
     if(!embyDetailHere(gestureDetail)||gestureDetail.phase){tracking=false;return}
     if(gestureDetail.zoom)embyZoomMeasure(gestureDetail);
     gestureDetail.phase='dragging';dragging=true;
    }else if(gestureCatalog){
     if(!embyCatalogHere(gestureCatalog)||gestureCatalog.phase){tracking=false;return}
     host.classList.remove('embyIn','embyBack','embySearchHomeBack');
     gestureCatalog.phase='dragging';dragging=true;
    }else if(isEmbySurface(gestureLayer)){
     host.classList.remove('embyIn','embyBack','embySearchHomeBack');
     contentDrag=host.querySelector(':scope > .page');
     if(!contentDrag){tracking=false;return}
    }
    if(!gestureCatalog&&!gestureDetail){dragging=true;(contentDrag||host).style.transition='none'}
   }
   else return;
  }
  if(gestureDetail){
   if(!embyDetailHere(gestureDetail)||gestureDetail.phase!=='dragging'){abortGesture();return}
   if(lastTouchAt>moveAt){speed=(t.clientX-moveX)/(lastTouchAt-moveAt);moveX=t.clientX;moveAt=lastTouchAt}
   if(!embyCatalogReduced())embyDetailPlace(gestureDetail,dx/(host.clientWidth||window.innerWidth)/(gestureDetail.zoom ? .94 :1));
   return;
  }
  if(gestureCatalog){
   if(!embyCatalogHere(gestureCatalog)||gestureCatalog.phase!=='dragging'){tracking=false;dragging=false;gestureCatalog=null;return}
   if(lastTouchAt>moveAt){speed=(t.clientX-moveX)/(lastTouchAt-moveAt);moveX=t.clientX;moveAt=lastTouchAt}
   embyCatalogPlace(gestureCatalog,dx);return;
  }
  // 跟手：前半段 1:1，超过 MAX_DRAG 后减速，手感更接近系统返回。
  const shift=dx<=MAX_DRAG?dx:MAX_DRAG+(dx-MAX_DRAG)*.28;
  const target=contentDrag||host;
  target.style.transform='translate3d('+shift.toFixed(1)+'px,0,0)';
  target.style.opacity=String(Math.max(.55,1-dx/460));
 },{passive:true});
 const finish=e=>{
  if(!tracking||!armed){
   // 未处于返回手势，但若曾拖动留下位移，也要复位。
   if(dragging||host.style.transform)abortGesture();
   tracking=false;return;
  }
  const t=e.changedTouches[0];
  if(!t){abortGesture();return}
  const fx=t.clientX-sx,fy=t.clientY-sy;
  const wasDragging=dragging;
  tracking=false;armed=false;dragging=false;
  if(gestureDetail){
   const f=gestureDetail;gestureDetail=null;gestureLayer=null;
   if(!wasDragging||!embyDetailHere(f)||f.phase!=='dragging')return;
   const far=fx>=Math.max(TRIGGER,(host.clientWidth||window.innerWidth)*.25);
   const flick=fx>=24&&speed>.55&&Date.now()-moveAt<90;
   const reverse=f.zoom&&speed<-.42&&Date.now()-moveAt<85;
   if(!reverse&&Math.abs(fx)>Math.abs(fy)*1.2&&(far||flick))embyDetailReturn(f);
   else embyDetailSettle(f,'canceling',0,220);
   return;
  }
  if(gestureCatalog){
   const frame=gestureCatalog;gestureCatalog=null;gestureLayer=null;
   if(!wasDragging||!embyCatalogHere(frame)||frame.phase!=='dragging')return;
   const width=host.clientWidth||window.innerWidth;
   const far=fx>=Math.max(TRIGGER,width*.25),flick=fx>=24&&speed>.55&&Date.now()-moveAt<90;
   if(Math.abs(fx)>Math.abs(fy)*1.2&&(far||flick))embyCatalogReturn(frame);
   else embyCatalogSettle(frame,'canceling',0,220);
   return;
  }
  if(!wasDragging){reset(false);return}
  if(fx>TRIGGER&&Math.abs(fx)>Math.abs(fy)*1.2){
   // 详情、分类或首页直接退一层，不把外壳滑出；过期触摸不能误退新页面。
   if(contentDrag){
    const current=gestureLayer===layers.at(-1)&&contentDrag.parentNode===host;
    reset(false);
    if(current)popLayer();
    return;
   }
   // 越过阈值：顺势滑出屏幕，先把下层渲染好再复位，避免内容闪一下。
   sliding=true;host.dataset.sliding='1';
   host.style.transition='transform .22s cubic-bezier(.4,0,.9,.4),opacity .2s ease';
   host.style.transform='translate3d(100%,0,0)';
   host.style.opacity='0';
   clearTimeout(slideTimer);
   const settle=()=>{
    clearTimeout(slideTimer);slideTimer=0;
    if(!sliding)return;
    host.style.transition='none';
    try{popLayer(true)}finally{        // 下层内容已在屏幕外渲染完成，跳过进入动画
     sliding=false;delete host.dataset.sliding;
     host.style.transform='';host.style.opacity='';
     requestAnimationFrame(()=>{if(!dragging)host.style.transition=''});
    }
   };
   slideTimer=setTimeout(settle,215);
   // 被系统冻结后定时器可能延迟，后台恢复时立即结算。
   document.addEventListener('visibilitychange',()=>{if(sliding&&document.visibilityState==='visible')settle()},{once:true});
  }else{
   reset(true);
  }
 };
 host.addEventListener('touchend',finish,{passive:true});
 host.addEventListener('touchcancel',abortGesture,{passive:true});
 // 看门狗：不是手势进行中却残留位移/透明度（半屏、点不动），一律清掉。
 // 超过 1.2 秒没有新的触摸事件，说明手势已经中断（touchend 丢失），直接复位。
 const heal=()=>{
  if((gestureDetail?.phase==='dragging'||embyCatalogHere()&&embyCatalogFrame.phase==='dragging')&&Date.now()-lastTouchAt>2400){abortGesture();return}
  if(sliding&&host.hidden){sliding=false;delete host.dataset.sliding;clearTimeout(slideTimer);host.style.transform='';host.style.opacity='';return}
  if(!sliding&&(!dragging||Date.now()-lastTouchAt>1200)&&(contentDrag||host.style.transform||host.style.opacity)){abortGesture()}
 };
 const healTimer=setInterval(heal,600);
 // 单元测试在 Node 里跑，定时器不能阻止进程退出。
 if(healTimer&&healTimer.unref)healTimer.unref();
 const interruptCatalog=()=>{if(gestureDetail?.phase==='dragging'||gestureCatalog?.phase==='dragging')abortGesture()};
 window.addEventListener('pageshow',interruptCatalog);
 window.addEventListener('resize',interruptCatalog);
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')interruptCatalog()});
 window.addEventListener('pageshow',heal);
 window.addEventListener('resize',heal);
 window.addEventListener('orientationchange',()=>setTimeout(heal,120));
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')heal()});
})();
