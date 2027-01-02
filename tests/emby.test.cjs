const test = require('node:test');
const strict = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
let assertions = 0;
const assert = new Proxy(strict, { get(target, key) {
  if (typeof target[key] !== 'function') return target[key];
  return (...args) => { assertions++; return target[key](...args); };
}});
const read = name => readFileSync(join(__dirname, '../Luma/Web', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(resolve => setImmediate(resolve));
const settle = async (n=5) => { for (let i=0;i<n;i++) await flush(); };

// 最小 DOM + 原生消息 fixture：不连接真实服务器，也不假冒真机播放器。
function page(native = true, app = false) {
  const nodes = new Map(), messages = [], listeners = {};
  const el = key => {
    if (!nodes.has(key)) nodes.set(key, {
      key,innerHTML:'',outerHTML:'',value:'',hidden:true,scrollTop:0,scrollLeft:0,disabled:false,textContent:'',
      dataset:{},style:{},offsetWidth:1,classList:{add(){},remove(){},toggle(){},contains(){return false}},
      insertAdjacentHTML(pos,html){this.innerHTML+=html},querySelector:sel=>el(sel),querySelectorAll:()=>[],
      events:{},addEventListener(type,fn){this.events[type]=fn},remove(){},blur(){},focus(){},select(){},setAttribute(){},getBoundingClientRect(){return {width:390}}
    });
    return nodes.get(key);
  };
  const context=vm.createContext({
    webkit:native?{messageHandlers:{luma:{postMessage:m=>messages.push(plain(m))}}}:undefined,
    document:{querySelector:el,querySelectorAll:()=>[],body:el('body'),addEventListener:(type,fn)=>(listeners[type]??=[]).push(fn)},
    localStorage:{getItem:()=>null,setItem(){}},navigator:{onLine:true},performance:{now:()=>0},URL,
    addEventListener(){},scrollY:0,scrollTo(){},requestAnimationFrame:fn=>fn(),
    clearTimeout,clearInterval,setInterval,console,
    // 模块 bridge 不启动永不结束的测试定时器；原生回复仍通过真实 modulePending 匹配。
    setTimeout(fn,ms){return ms>=6000?0:setTimeout(fn,ms)}
  });
  // Model search form lifetime without pretending an innerHTML redraw preserves focus.
  const host=el('#overlay'),document=context.document;
  let overlayHTML='',searchNodes=null;
  document.querySelector=sel=>searchNodes?.get(sel)||el(sel);
  Object.defineProperty(host,'innerHTML',{get:()=>overlayHTML,set(value){
    overlayHTML=value;searchNodes=null;host.firstElementChild=null;
    if(document.activeElement?.searchInput)document.activeElement=null;
    if(!value.includes('id="embyGlobalSearch"'))return;
    searchNodes=new Map();
    for(const sel of ['#embyGlobalSearch','#embyGlobalSearchForm','.embyGlobalClear','.embyGlobalFilters','#embyGlobalBody','.embySearchFooter']){
      searchNodes.set(sel,{innerHTML:'',value:'',querySelectorAll:()=>[]});
    }
    const choices=[{},{}];
    searchNodes.set('.embySearchConfirm',{open:false,querySelectorAll:()=>choices,showModal(){this.open=true},close(){this.open=false}});
    const input=searchNodes.get('#embyGlobalSearch'),events=new Map();input.searchInput=true;
    input.value=value.match(/id="embyGlobalSearch"[^>]+value="([^"]*)"/)[1];
    input.addEventListener=(name,fn)=>events.set(name,fn);
    input.emit=name=>events.get(name)?.();
    input.focus=()=>{document.activeElement=input;input.focusCount=(input.focusCount||0)+1};
    input.blur=()=>{if(document.activeElement===input)document.activeElement=null};
    const buttons=['all','Movie','Series'].map(type=>({dataset:{act:'embySearchFilter:'+type},setAttribute(name,value){this[name]=value}}));
    host.firstElementChild={querySelector:sel=>searchNodes.get(sel),querySelectorAll:sel=>sel==='.embyGlobalFilters button'?buttons:[]};
  }});
  context.window=context;
  vm.runInContext(`
    function escapeText(t){return String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])}
    var toasts=[],sent=[];
    function cancelExternal(){} function stopDiscovery(){}
    function openSource(source){sent.push(JSON.parse(JSON.stringify(source)))}
    function toast(m){toasts.push(m)}
  `,context);
  if(!app) vm.runInContext(`
    function $(sel){return document.querySelector(sel)}
    var native=webkit?webkit.messageHandlers.luma:null,layers=[],popup=document.querySelector('#overlay');
    function icon(){return '<svg></svg>'} function header(t){return '<h1>'+escapeText(t)+'</h1>'}
    function act(a,b,c='',label='',extra=''){return '<button data-act="'+a+'" class="'+c+'" '+extra+'>'+b+'</button>'}
    function showLayer(){var l=layers.at(-1);if(l)popup.scrollTop=l.scroll||0}
    function popLayer(){var l=layers.pop();if(l)embyInvalidate(l);showLayer()}
    function paint(){} function time(s){return Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')}
  `,context);
  for(const name of ['catalog','icons','modules','emby'])new vm.Script(read(name+'.js'),{filename:name+'.js'}).runInContext(context);
  if(app)new vm.Script(read('app.js'),{filename:'app.js'}).runInContext(context);
  const run=code=>vm.runInContext(code,context);
  const click=action=>{
    const button={dataset:{act:action}};
    for(const fn of listeners.click||[])fn({target:{closest:()=>button}});
  };
  return {context,messages,el,run,click,sent:context.sent};
}
function profile(p,extra={}) {
  p.context.__profile={configured:true,base:'https://nas.test/emby',userId:'u1',userName:'小帅',serverName:'家里',...extra};
  p.run('embyProfile=__profile;embyProfileLoaded=true');
}
test('首页分类：大图压力下保留缩略图，过期与身份变更清除，总预算不变',()=>{
 const p=page(),c=p.context;profile(p);
 const put=(key,w,h,shelf)=>c.embyImageCacheWrite(key,{src:key,naturalWidth:w,naturalHeight:h},shelf);
 for(let i=0;i<18;i++)put('t'+i,300,450,true);
 for(let i=0;i<10;i++)put('h'+i,1280,1920,false);
 for(let i=0;i<18;i++)assert.ok(c.embyImageCacheRead('t'+i));
 assert.ok(c.embyImageCacheRead('h9'));
 assert.ok(p.run('[...embyImageCache.values()].reduce((a,x)=>a+x.size,0)<=EMBY_IMAGE_BYTES'));
 p.run('embyImageCache.get("t0").until=0');assert.equal(c.embyImageCacheRead('t0'),null);
 for(let i=0;i<40;i++)put('s'+i,90,135,true);
 assert.equal(p.run('embyImageCache.size'),32);
 c.embySetProfile({...c.__profile,userId:'other'});assert.equal(p.run('embyImageCache.size'),0);
});
test('首页分类：下滑后新可见项在下个空位优先，复用请求和缩略图',async()=>{
 const {p,loads,bind,tick}=posterHarness(),c=p.context;
 c.innerHeight=844;c.innerWidth=390;
 for(let i=0;i<6;i++)bind('full'+i);
 await tick();assert.equal(loads.length,6);
 const card=top=>({top,closest:()=>true,getBoundingClientRect(){return {width:120,height:180,left:10,right:130,top:this.top,bottom:this.top+180}}});
 const a=card(300),b=card(1100);
 const send=(key,node)=>c.embyImageFlight(key,key,{},2,()=>true,false,node);
 send('a',a);send('b',b);send('b',card(1300));await tick();assert.equal(loads.length,6);
 a.top=-500;b.top=250;await loads[0].finish();await tick();assert.equal(loads[6].src,'b');
 await loads[6].finish();await tick();assert.equal(loads[7].src,'a');assert.ok(p.run('embyImageCache.get("b").shelf'));
 c.embyClearImageCaches();await tick();assert.equal(p.run('embyImageFlights.size'),0);
});
test('首页分类：滚动容器提前约两行，续播和网格沿用原观察范围',()=>{
 const p=page(),c=p.context,root=p.el('#overlay'),opts=[];root.contains=()=>true;c.innerWidth=440;
 c.IntersectionObserver=class{constructor(cb,o){opts.push(o)}observe(){}};
 for(const shelf of ['recent','library','resume',null])c.embyWatchPoster({closest:()=>shelf?{parentElement:{dataset:{shelf}}}:null},()=>{});
 for(const o of opts.slice(0,2)){assert.equal(o.root,root);assert.equal(o.rootMargin,'320px 0px 632px')}
 for(const o of opts.slice(2)){assert.equal(o.root,null);assert.equal(o.rootMargin,'320px 0px 480px')}
});
test('首页和详情：异片交接分段，迟到标志不覆盖文字，共享画布免动画',()=>{
 const home=read('look.css'),detail=read('tidal.css');
 assert.match(home,/embyPreviewWordsOut.*34%,100%\{opacity:0/);
 assert.match(home,/embyPreviewWordsIn\{0%,34%\{opacity:0/);
 assert.match(detail,/embyTextOut.*40%,100%\{opacity:0/);
 assert.match(detail,/embyMarkIn\{0%,40%\{opacity:0/);
 assert.match(detail,/\.embyHeroTitle>img\.embyDetailLogo\.ready\{animation:embyMarkIn/);
});
function posterHarness(){
 const p=page(),loads=[],el=p.el('#overlay');profile(p);
 p.context.Image=class {
  constructor(){loads.push(this)}
  removeAttribute(){this.src=''}
  async decode(){this.decoded=true}
  finish(){Object.assign(this,{naturalWidth:300,naturalHeight:450,complete:true});return this.onload()}
 };
 const bind=(id='m',width=300)=>{
  const img={dataset:{embyImage:'1',choices:JSON.stringify([{src:'https://nas.test/'+id,item:id,kind:'Primary',tag:'v1'}]),width:String(width)},
   isConnected:true,classList:el.classList,parentElement:el,closest:s=>s.includes('.embyCatalog')?el:null};
  p.context.embyBindImages({querySelectorAll:()=>[img]});return img;
 };
 return {p,loads,bind,tick:()=>new Promise(resolve=>setImmediate(resolve))};
}

test('海报队列：跨批次复用直连和解码，尺寸隔离，过期身份不回填',async()=>{
 const {p,loads,bind,tick}=posterHarness();
 const a=bind(),b=bind(),c=bind('m',540);await tick();assert.equal(loads.length,2);
 a.dataset.choices='[]';await loads[0].finish();await tick();assert.equal(a.src,undefined);
 assert.equal(b.src,loads[0].src);assert.ok(loads[0].decoded);assert.equal(c.src,undefined);
 const d=bind();assert.equal(d.src,b.src);await tick();assert.equal(loads.length,2);
 p.context.embyClearImageCaches();
});
test('海报队列：直连失败合并原生兜底，切换账号或服务器丢弃旧回包',async()=>{
 const {p,loads,bind,tick}=posterHarness();
 const a=bind(),b=bind();await tick();loads[0].onerror();await tick();
 const msg=last(p,'embyImage');assert.equal(p.messages.length,1);
 p.context.lumaExternalReply(msg.token,{ok:true,mime:'image/jpeg',data:'TEST'});await tick();
 await loads[1].finish();await tick();assert.equal(a.src,'data:image/jpeg;base64,TEST');assert.equal(a.src,b.src);
 const old=bind('other');await tick();loads[2].onerror();await tick();const late=last(p,'embyImage');
 p.context.embySetProfile({...p.context.__profile,userId:'u2'});
 assert.equal(p.run('embyImageCache.size+embyImageFlights.size+embyImageBusy'),0);
 const fresh=bind('other');p.context.lumaExternalReply(late.token,{ok:true,mime:'image/jpeg',data:'OLD'});await tick();
 assert.equal(loads.length,4);assert.equal(old.src,undefined);assert.equal(fresh.src,undefined);
 await loads[3].finish();await tick();assert.ok(fresh.src.endsWith('/other'));
 p.context.embySetProfile({...p.context.__profile,userId:'u2',base:'https://second.test'});
 assert.equal(p.run('embyImageCache.size'),0);
});
test('海报队列：长列表并发上限、离屏剔除、失败释放和空闲清理',async()=>{
 const {p,loads,bind,tick}=posterHarness();const nodes=Array.from({length:80},(_,i)=>bind(String(i)));
 nodes[7].isConnected=false;await tick();assert.equal(loads.length,6);
 loads[0].onerror();await tick();p.context.lumaExternalReply(last(p,'embyImage').token,{ok:false});await tick();
 assert.equal(nodes[0].hidden,true);assert.equal(loads.length,7);
 for(let i=1;i<loads.length;i++){await loads[i].finish();await tick();assert.ok(p.run('embyImageBusy')<=6)}
 assert.equal(loads.length,79);assert.equal(nodes[7].src,undefined);assert.equal(p.run('embyImageBusy+embyImageFlights.size'),0);
 assert.equal(p.run('embyImageCache.size'),32);assert.ok(nodes[79].src.endsWith('/79'));
});
test('海报队列：命中续热、按数量和像素预算淘汰最旧项、过期不复用',()=>{
 const p=page();const write=(i,w=20)=>p.context.embyImageCacheWrite(i,{src:'a',naturalWidth:w,naturalHeight:w});
 for(let i=1;i<=32;i++)write(i);
 assert.ok(p.context.embyImageCacheRead(1));write(33);
 assert.equal(p.context.embyImageCacheRead(2),null);assert.ok(p.context.embyImageCacheRead(33));
 write(34,2000);write(35,2000);assert.equal(p.run('embyImageCache.size'),1);
 write(36,3000);assert.equal(p.context.embyImageCacheRead(36),null);
 p.run('embyImageCache.get(35).until=0');assert.equal(p.context.embyImageCacheRead(35),null);
});
test('海报队列：当前和相邻开始后继续加载所有轮播，失败也释放队列',async()=>{
 const p=page(),order=[];
 const images=Array.from({length:5},(_,i)=>({loading:i?'lazy':'eager',setAttribute(){},__artStart(){order.push(i)}}));
 const rail={isConnected:true,children:images.map(img=>({querySelector:()=>img}))};
 p.context.embyWarmRail(rail);assert.deepEqual(order,[0,1,4]);
 for(const i of [0,1,4,2,3]){images[i].__artFinish();await Promise.resolve()}
 assert.deepEqual(order,[0,1,4,2,3]);assert.ok(images.every(x=>x.__artDone));
});
function home(p,extra={}) {
  const layer={kind:'embyHome',title:'Emby 媒体库',view:{kind:'items'},parent:'lib1',libraryId:'lib1',
    libraries:[{Id:'lib1',Name:'电影库',Type:'CollectionFolder'},{Id:'lib2',Name:'剧集库',Type:'CollectionFolder'}],
    libraryStates:new Map(),items:[],stack:[],scroll:0,seq:0,browseMode:'catalog',type:'',keyword:'',viewsLoaded:true,sortBy:'DateCreated',sortOrder:'Descending',...extra};
  p.context.__layer=layer;p.run('layers.push(__layer)');return layer;
}
function detail(p,item,extra={}){
  return home(p,{kind:'embyDetail',id:item.Id,item,base:item,seasons:{items:[]},episodes:{items:[]},...extra});
}
function last(p,kind='embyGet'){return p.messages.filter(m=>m.kind===kind).at(-1)}
function reply(p,body,message=last(p),ok=true){
  strict.ok(message,'fixture 应存在待回复消息');
  p.context.lumaExternalReply(message.token,ok?{ok:true,body}:{ok:false,error:body});
}
function playReply(p,extra={},message=last(p,'embyPlay')){
  p.context.lumaExternalReply(message.token,{ok:true,playbackId:'opaque-handle',resume:123.5,method:'DirectStream',...extra});
}
function query(path){return new URL('https://fixture/'+path).searchParams}
const movie={Id:'m1',Name:'电影一',Type:'Movie',ProductionYear:2020,RunTimeTicks:5400*1e7,CommunityRating:8.25,
  ImageTags:{Primary:'p1'},BackdropImageTags:['b1'],UserData:{PlaybackPositionTicks:600*1e7}};
const series={Id:'s1',Name:'剧集一',Type:'Series',Overview:'Emby 简介',Genres:['科幻'],People:[{Id:'person',Name:'演员甲',Type:'Actor',Role:'主角'}]};
const episode=(n,season='season1')=>({Id:'e'+n,Name:'单集 '+n,Type:'Episode',SeriesId:'s1',SeasonId:season,IndexNumber:n,ImageTags:{Primary:'epface'+n},Overview:'本集介绍'});

test('Emby 详情加载：原位显示简介，发行年份不采用入库时间',()=>{
 const p=page(),year=p.context.embyYear,syn=p.context.embySynopsisMarkup;
 const item={DateCreated:'2026-03-01',PremiereDate:'0001-01-01'};
 assert.equal(year({DateCreated:item.DateCreated}), '');
 assert.equal(year(item),'');
 item.PremiereDate='2023-05-01T00:00:00Z';assert.equal(year(item),'2023');
 assert.equal(year({...item,ProductionYear:2017}),'2017');
 assert.match(syn({loading:true},item),/embySynopsisText" role="status">正在加载详情/);
 assert.doesNotMatch(syn({loading:true},{...item,Overview:'已有简介'}),/正在加载|暂未提供/);
 assert.match(syn({loading:false},item),/暂未提供简介/);
 assert.doesNotMatch(read('emby.js'),/class="hint"[^>]*>正在加载详情/);
 assert.match(read('look.css'),/\.embyStreamPage \.embyFocusSlide:active\{[^}]*transform:none/);
});

test('图片缺标签、继承剧集图、坏地址与年份 ticks 可靠降级',()=>{
  const p=page();profile(p);
  assert.equal(p.context.embyImage({Id:'abc',ImageTags:{Primary:'t'}}),'https://nas.test/emby/Items/abc/Images/Primary?maxWidth=300&tag=t');
  assert.equal(p.context.embyImage({Id:'abc',BackdropImageTags:['b']},'Backdrop',400),'https://nas.test/emby/Items/abc/Images/Backdrop/0?maxWidth=400&tag=b');
  assert.equal(p.context.embyImage({Id:'e',SeriesId:'s',SeriesPrimaryImageTag:'p'}).includes('/Items/s/'),true);
  assert.equal(p.context.embyImage({Id:'none'}),'');
  assert.equal(p.context.embyRuntime({RunTimeTicks:2700*1e7}),45);
  assert.equal(p.context.embyRuntime({RunTimeTicks:-1}),0);
  assert.equal(p.context.embyYear({PremiereDate:'2021-05-04'}),'2021');
  assert.equal(p.context.embyYear({}),'');
  profile(p,{base:'https://user:pass@nas.test'});
  assert.equal(p.context.embyImage(movie),'');
  profile(p,{configured:false});assert.equal(p.context.embyImage(movie),'');
});

test('Emby 轮播和详情共用竖图，缺主图回退横图，旧横图预览不再回填',()=>{
 const p=page(true,true);profile(p);
 const c=p.context;
 const art=html=>html.match(/data-choices="([^"]+)" data-width="1280"/)?.[1];
 for(const item of [movie,{...series,ImageTags:{Primary:'ps'},BackdropImageTags:['bs']}]){
  const home=art(c.embyHomeHero([item],{}));
  assert.match(home,/Images\/Primary.*Images\/Backdrop\/0/);
  assert.equal(art(c.embyHeroMarkup(item,{})),home);
  const fallback={...item,ImageTags:{}};
  const wide=art(c.embyHomeHero([fallback],{}));
  assert.match(wide,/Images\/Backdrop\/0/);assert.doesNotMatch(wide,/Images\/Primary/);
  assert.equal(art(c.embyHeroMarkup(fallback,{})),wide);
 }
 assert.equal(c.embyHomeHero([series],{}),'');
 assert.match(c.embyHeroMarkup(series,{}),/embyHero noBackdrop/);
 const row={owner:c.embyHomeMemoryKey(),at:Date.now(),card:{...movie,meta:'电影'},src:'data:image/jpeg;base64,aaaa'};
 c.localStorage.getItem=()=>JSON.stringify(row);
 assert.equal(c.embyPreviewRead(),null);row.portrait=true;
 assert.equal(c.embyPreviewRead()?.card.Id,movie.Id);
});
test('首页真实点击进入全部媒体，返回仍是原内容流；筛选只在二级页出现',async()=>{
  const p=page(true,true);profile(p);const l=home(p,{home:true,libraryId:'',parent:'',items:[movie,series],recentItems:[movie,series]});p.context.embyHomeLayer(l);
  let html=p.el('#overlay').innerHTML;
  assert.match(html,/embyLibrary:lib1/);assert.doesNotMatch(html,/海报分类|embyBrowseTools|已显示 |加载更多|原生元数据/);
  assert.match(html,/embyHomeHero/);assert.match(html,/embyFocusArt[^>]+Images\/Backdrop\/0/);assert.doesNotMatch(html,/精选内容/);
  assert.match(html,/class="embyHomeIntro"[^]*?data-act="embyOpenSearch"/);assert.doesNotMatch(html,/embyType:Movie/);assert.doesNotMatch(html,/embySearchForm/);
  assert.match(html,/embyItem:m1/);assert.match(html,/embyItem:s1/);assert.doesNotMatch(html,/embyPlay:m1/);
  assert.match(html,/继续/);assert.match(html,/★ 8.3/);assert.match(html,/embyOpenAll/);
  p.el('#overlay').scrollTop=270;p.click('embyOpenAll');
  assert.equal(p.run('layers.at(-1).home'),false);assert.equal(l.home,true);
  assert.equal(query(last(p).path).has('ParentId'),false);reply(p,{Items:[movie]});await settle();
  html=p.el('#overlay').innerHTML;
  assert.match(html,/embyBrowseTools/);assert.match(html,/embyType:Movie/);assert.match(html,/embyType:Series/);assert.match(html,/data-browse-panel="search"[^>]*\bhidden\b/);assert.match(html,/embySearchForm/);
  p.click('back');assert.equal(p.run('layers.at(-1)===__layer'),true);assert.equal(p.el('#overlay').scrollTop,270);
  assert.match(p.el('#overlay').innerHTML,/embyHomeHero/);assert.doesNotMatch(p.el('#overlay').innerHTML,/embyBrowseTools/);
});

test('Emby 首入、分类、详情和返回只标记内容动画，退出后恢复通用转场',()=>{
  const p=page(true,true);profile(p);home(p,{home:true,libraryId:'',parent:''});
  const host=p.el('#overlay'),classes=new Set();
  host.classList.add=(...names)=>names.forEach(n=>classes.add(n));
  host.classList.remove=(...names)=>names.forEach(n=>classes.delete(n));
  host.classList.toggle=(name,yes)=>yes?classes.add(name):classes.delete(name);
  const motion=()=>[...classes].filter(n=>/^(layer|emby|embySearchHome)(In|Back)$/.test(n));
  p.run('showLayer()');assert.deepEqual(motion(),['embyIn']);assert.ok(classes.has('embySurface'));
  p.click('embyOpenSearch');assert.deepEqual(motion(),['embyIn']);
  p.click('embyGlobalCancel');assert.deepEqual(motion(),['embySearchHomeBack']);
  p.run('showLayer()');assert.deepEqual(motion(),['embySearchHomeBack']);
  for(const action of ['embyLibrary:lib1','embyLibrary:lib2','embyOpenAll']){
    host.scrollTop=230;p.click(action);
    assert.deepEqual(motion(),['embyIn']);assert.match(host.innerHTML,/embyCatalog/);
    p.run('showLayer()');assert.deepEqual(motion(),['embyIn']);
    p.click('back');assert.deepEqual(motion(),['embyBack']);
    assert.equal(host.scrollTop,230);assert.match(host.innerHTML,/embyStreamPage/);
  }
  p.run('embyDetailLayer=()=>{};layers.push({kind:"embyDetail"});showLayer()');
  assert.deepEqual(motion(),['embyIn']);p.run('popLayer()');assert.deepEqual(motion(),['embyBack']);
  p.run('popLayer()');assert.ok(host.hidden);assert.ok(!classes.has('embySurface'));assert.deepEqual(motion(),[]);
  p.run('function jellyfinHomeLayer(){};layers.push({kind:"jellyfinHome"});showLayer()');
  assert.deepEqual(motion(),['layerIn']);assert.ok(!classes.has('embySurface'));
});

test('分类侧滑只移动内容，取消、中断、提交均不移动或淡出覆盖层',()=>{
  const p=page(true,true);profile(p);home(p,{home:true,libraryId:'',parent:''});
  const host=p.el('#overlay'),content=host.querySelector(':scope > .page');content.parentNode=host;
  const fire=(name,x)=>{const a=[{clientX:x,clientY:180}];host.events[name]({target:content,touches:a,changedTouches:a})};
  const fixed=()=>{assert.ok(!host.style.transform&&!host.style.opacity);assert.ok(!host.dataset.sliding)};
  p.run('showLayer()');host.scrollTop=238;p.click('embyLibrary:lib1');
  for(const [event,x,depth] of [['touchend',50,2],['touchcancel',130,2],['touchend',130,1]]){
    fire('touchstart',8);fire('touchmove',x);fixed();assert.match(content.style.transform,/translate3d/);
    fire(event,x);fixed();assert.equal(p.run('layers.length'),depth);assert.ok(!content.style.transform&&!content.style.opacity);
  }
  assert.match(host.innerHTML,/embyStreamPage/);assert.equal(host.scrollTop,238);
});

test('详情长拖、取消及提交只影响当前内容，首页确认退出才回到「我的」',()=>{
  const p=page(true,true);profile(p);home(p,{home:true,libraryId:'',parent:''});
  const host=p.el('#overlay'),content=host.querySelector(':scope > .page');content.parentNode=host;
  const fire=(name,x)=>{const a=[{clientX:x,clientY:190}];host.events[name]({target:content,touches:a,changedTouches:a})};
  const drag=()=>{fire('touchstart',6);fire('touchmove',295);assert.match(content.style.transform,/translate3d/);
    assert.ok(!host.hidden&&!host.style.opacity&&!host.style.transform&&!host.dataset.sliding)};
  p.run('showLayer();embyDetailLayer=()=>{}');
  for(const search of [false,true]){
    if(search)p.click('embyOpenSearch');
    const parent=p.run('layers.at(-1)');parent.scroll=213;
    p.run('layers.push({kind:"embyDetail"});showLayer()');
    drag();fire('touchcancel',295);assert.ok(!content.style.transform&&!content.style.opacity);
    assert.equal(p.run('layers.at(-1).kind'),'embyDetail');
    drag();fire('touchend',295);assert.equal(p.run('layers.at(-1)'),parent);
    assert.equal(host.scrollTop,213);assert.ok(!host.hidden&&!host.style.opacity&&!host.style.transform&&!host.dataset.sliding);
    if(search)p.run('popLayer()');
  }
  drag();fire('touchcancel',295);assert.ok(!host.hidden);
  drag();fire('touchend',295);assert.ok(host.hidden);assert.equal(p.run('layers.length'),0);
});

test('详情拖动中被替换或已经返回时，迟到的 touchend 不得再退一层',()=>{
  const p=page(true,true);profile(p);home(p,{home:true,libraryId:'',parent:''});
  const host=p.el('#overlay'),content=host.querySelector(':scope > .page');content.parentNode=host;
  const fire=(name,x)=>{const a=[{clientX:x,clientY:165}];host.events[name]({target:content,touches:a,changedTouches:a})};
  p.run('showLayer();embyDetailLayer=()=>{};layers.push({kind:"embyDetail"});showLayer()');
  fire('touchstart',8);fire('touchmove',204);p.run('popLayer()');fire('touchend',204);
  assert.equal(p.run('layers.length'),1);assert.ok(!host.hidden&&!content.style.transform);
});

function resumePreviewPage(){
 const p=page(true,true),store=new Map();profile(p);
 p.context.localStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 return {...p,store,key:p.run('embyResumeSlot')};
}
test('续播首排与目录并行，未返回目录时即可访问影片，清空优先于其它片单的旧进度',async()=>{
 const p=resumePreviewPage(),l=home(p,{home:true,viewsLoaded:false,homeShelves:[],libraries:[]});
 const job=p.context.embyLoadViews(l),views=last(p),resume=p.messages.find(m=>m.path?.includes('/Items/Resume?'));
 assert.ok(resume);assert.equal(views.path,'Users/u1/Views');
 reply(p,{Items:[movie]},resume);await settle();
 assert.equal(l.loadingViews,true);assert.equal(l.items[0].Id,movie.Id);
 assert.match(p.el('#overlay').innerHTML,/embyItem:m1/);
 reply(p,{Items:[]},views);await settle();
 const req=homeRequests(p);assert.equal(req.resume,resume);reply(p,{Items:[movie]},req.recent);await job;
 assert.equal(p.context.embyResumePreviewRead().cards[0].Id,'m1');
 p.context.embyApplyResume(l,[]);p.context.embyRender(l);
 assert.equal(p.store.has(p.key),false);assert.doesNotMatch(p.el('#overlay').innerHTML,/data-shelf="resume"/);
});
test('续播缓存仅保留前两项展示字段，无效、过期及跨账号数据不可见',()=>{
 const p=resumePreviewPage(),c=p.context;
 c.embyResumePreviewSave([{...movie,Path:'ignore-me',MediaSources:[{Id:'ignore-me'}]},{...episode(2),UserData:movie.UserData},{...movie,Id:'third'}]);
 const raw=p.store.get(p.key);assert.doesNotMatch(raw,/ignore-me|third/);assert.equal(c.embyResumePreviewRead().cards.length,2);
 c.embyApplyResume({},null);assert.equal(p.store.get(p.key),raw);
 for(const value of ['{',JSON.stringify({...JSON.parse(raw),at:Date.now()-600001}),JSON.stringify({...JSON.parse(raw),owner:'other'})]){
  p.store.set(p.key,value);assert.equal(c.embyResumePreviewRead(),null);assert.equal(p.store.has(p.key),false);
 }
 p.store.set(p.key,raw);c.embySetProfile({...p.context.__profile,userId:'other'});assert.equal(p.store.has(p.key),false);
});
test('首排超限 JPEG 自动缩小，进度变化复用同图，版本或集号变化不可复用',()=>{
 const p=resumePreviewPage(),c=p.context,widths=[],src='data:image/jpeg;base64,AAAA';
 c.embyResumePreviewSave([movie]);
 c.document.createElement=()=>({getContext:()=>({drawImage(){}}),toDataURL(){widths.push(this.width);return this.width>224?src+'A'.repeat(120000):src}});
 const img={naturalWidth:900,naturalHeight:600,dataset:{kind:'Backdrop',item:'m1',tag:'b1'},closest:()=>({dataset:{act:'embyItem:m1'}})};
 c.embyResumeSaveImage(img);assert.deepEqual(widths,[320,224]);
 c.embyResumePreviewSave([{...movie,UserData:{PlaybackPositionTicks:1200e7}}]);assert.equal(c.embyResumePreviewRead().images[0],src);
 for(const change of [{BackdropImageTags:['b2']},{Id:'e4'}]){
  c.embyResumePreviewSave([{...movie,...change}]);c.embyResumeSaveImage(img);assert.equal(c.embyResumePreviewRead().images[0],'');
 }
});
function homeRequests(p,start=0){
  const gets=p.messages.slice(start).filter(m=>m.kind==='embyGet'&&m.path.startsWith('Users/u1/Items'));
  const resume=gets.find(m=>m.path.startsWith('Users/u1/Items/Resume?'));
  const items=gets.filter(m=>m.path.startsWith('Users/u1/Items?'));
  const recent=items.find(m=>!query(m.path).has('ParentId'));
  const requests=items.filter(m=>query(m.path).has('ParentId'));
  assert.ok(resume);assert.ok(recent);assert.equal(gets.length,requests.length+2);
  assert.equal(gets[0],resume);assert.equal(gets[1],recent);
  return {resume,recent,requests,library:id=>requests.find(m=>query(m.path).get('ParentId')===id)};
}

test('首页单库也独立读取全库最近更新，支持缓存和条目查找',async()=>{
  const p=page(true,true);profile(p);const l=home(p,{home:true,parent:'',libraryId:''});l.libraries.length=1;
  const job=p.context.embyLoadHomeShelves(l),{resume,recent,library}=homeRequests(p),q=query(recent.path);
  assert.equal(q.get('IncludeItemTypes'),'Movie,Series,Video,MusicVideo');assert.equal(q.get('Recursive'),'true');
  assert.equal(q.get('SortBy'),'DateCreated');assert.equal(q.get('SortOrder'),'Descending');assert.equal(q.get('Limit'),'12');
  reply(p,{Items:[series]},recent);await settle();assert.match(p.el('#overlay').innerHTML,/embyRecent/);
  reply(p,{Items:[]},resume);reply(p,{Items:[movie]},library('lib1'));await job;
  assert.deepEqual(plain(l.recentItems),[series]);assert.equal(p.context.embyFindItem(l,'s1').Name,series.Name);
  assert.deepEqual(plain(p.context.embyHomeMemoryRead().recentItems),[series]);
  const shelf=p.el('#overlay').innerHTML.split('data-shelf="recent"')[1].split('</section>')[0];
  assert.match(shelf,/data-act="embyRecent"[^>]*><strong>最近更新<\/strong>/);assert.match(shelf,/embyItem:s1/);assert.doesNotMatch(shelf,/embyItem:m1/);
  const start=p.messages.length,retry=p.context.embyRetry(l),next=homeRequests(p,start);
  reply(p,{Items:[]},next.resume);reply(p,{},next.recent);reply(p,{Items:[movie]},next.library('lib1'));await retry;
  assert.deepEqual(plain(l.recentItems),[series]);assert.match(p.el('#overlay').innerHTML,/最近更新 暂时无法读取/);
});

test('首页点击最近更新打开全部媒体，翻页保留按添加日期降序',async()=>{
  const p=page(true,true);profile(p);home(p,{home:true,parent:'',libraryId:'',recentItems:[series],items:[series]});
  for(const [index,action] of ['embyRecent','embyMore'].entries()){
    const previous=last(p);p.click(action);const msg=last(p);
    assert.ok(msg&&msg!==previous);assert.match(msg.path,/^Users\/u1\/Items\?/);
    const next=query(msg.path);
    assert.equal(next.get('IncludeItemTypes'),'Movie,Series,Video,MusicVideo');
    assert.equal(next.has('ParentId'),false);assert.equal(next.get('StartIndex'),String(index));
    assert.equal(next.get('SortBy'),'DateCreated');assert.equal(next.get('SortOrder'),'Descending');
    reply(p,{Items:[index?movie:series],TotalRecordCount:2});await settle();
  }
  assert.deepEqual(plain(p.run('layers.at(-1).items.map(i=>i.Id)')),['s1','m1']);
});

test('首页最近更新失败不阻塞分库，不伪造最近结果',async()=>{
  const p=page(true,true);profile(p);const l=home(p,{home:true});
  const job=p.context.embyLoadHomeShelves(l),{resume,recent,library}=homeRequests(p);
  reply(p,'timeout',recent,false);reply(p,{Items:[movie]},library('lib1'));await settle();
  assert.match(p.el('#overlay').innerHTML,/embyItem:m1/);
  reply(p,{Items:[]},resume);reply(p,{Items:[series]},library('lib2'));await job;
  assert.deepEqual(plain(l.recentItems),[]);assert.equal(l.homeLoadingComplete,true);
  const html=p.el('#overlay').innerHTML;assert.match(html,/embyItem:s1/);assert.match(html,/最近更新 暂时无法读取/);
  assert.doesNotMatch(html,/data-shelf="recent"/);assert.match(html,/embyRetry/);
});

test('首页无库或只有音乐库只发一次全库最近更新',async()=>{
  for(const Items of [[],[{Id:'music',CollectionType:'Music'}]]){
    const p=page(true,true);profile(p);const l=home(p,{home:true});
    const job=p.context.embyLoadViews(l);reply(p,{Items});await settle();
    const {resume,recent,requests}=homeRequests(p);assert.equal(requests.length,0);
    reply(p,{Items:[]},resume);reply(p,{Items:[series]},recent);await job;
    assert.deepEqual(plain(l.recentItems),[series]);assert.equal(l.homeShelves.length,0);
    assert.equal(p.el('#overlay').innerHTML.split('data-shelf="recent"').length,2);
  }
});

test('首页逐媒体库读取并呈现所有非空真实分类与原生图片引用',async()=>{
  const p=page(true,true);profile(p);const l=home(p,{home:true,parent:'',libraryId:''});
  const job=p.context.embyLoadHomeShelves(l);
  const {requests,resume,recent}=homeRequests(p);
  assert.equal(requests.length,2);
  assert.ok(resume);reply(p,{Items:[{...episode(9),UserData:{PlaybackPositionTicks:790000000}}]},resume);await settle();
  let partial=p.el('#overlay').innerHTML;
  assert.match(partial,/embySkeletonPoster/);assert.match(partial,/embyItem:e9/);assert.doesNotMatch(partial,/正在读取 Emby…/);
  assert.match(requests[0].path,/ParentId=lib1/);assert.match(requests[1].path,/ParentId=lib2/);
  reply(p,{Items:[movie],TotalRecordCount:25},requests[0]);await settle();
  partial=p.el('#overlay').innerHTML;assert.match(partial,/embyItem:m1/);assert.match(partial,/embySkeletonPoster/);
  reply(p,{Items:[series],TotalRecordCount:40},requests[1]);
  reply(p,{Items:[series,movie]},recent);
  await job;
  const html=p.el('#overlay').innerHTML;
  assert.match(html,/data-shelf="library"/);
  assert.match(html,/电影库/);assert.match(html,/剧集库/);
  assert.match(html,/data-emby-image="1"/);
  assert.match(html,/data-shelf="resume"/);assert.match(html,/embyItem:e9/);
  assert.deepEqual(plain(l.homeShelves.map(s=>s.total)),[25,40]);
});

test('首页目录库不套影视过滤，目录海报及二级切库都能进入和返回',async()=>{
  const p=page(true,true);profile(p);const l=home(p,{home:true,parent:'',libraryId:''});
  l.libraries[1].CollectionType='BoxSets';
  const job=p.context.embyLoadHomeShelves(l),box={Id:'box',Name:'系列合集',Type:'BoxSet'};
  const {resume,recent,library}=homeRequests(p),movies=library('lib1'),sets=library('lib2');
  reply(p,{Items:[movie]},recent);
  assert.equal(query(sets.path).get('Recursive'),'false');assert.equal(query(sets.path).has('IncludeItemTypes'),false);
  assert.equal(query(movies.path).get('Recursive'),'true');
  reply(p,{Items:[box]},sets);reply(p,{Items:[movie]},movies);reply(p,{Items:[]},resume);await job;
  assert.deepEqual(plain(l.homeShelves.map(s=>s.view.Id)),['lib1','lib2']);
  p.click('embyItem:box');assert.equal(query(last(p).path).get('ParentId'),'box');
  reply(p,{Items:[movie]});await settle();assert.match(p.el('#overlay').innerHTML,/embyBrowseTools/);
  p.click('back');assert.equal(p.run('layers.at(-1)===__layer'),true);
  p.click('embyLibrary:lib1');reply(p,{Items:[movie]});await settle();p.click('embyLibrary:lib2');
  assert.equal(query(last(p).path).get('ParentId'),'lib2');assert.equal(query(last(p).path).has('IncludeItemTypes'),false);
  reply(p,{Items:[box]});await settle();assert.match(p.el('#overlay').innerHTML,/embyItem:box/);
});

test('首页异常列表必须可重试，真实空库保留入口，其他库可继续使用',async()=>{
  const p=page(true,true);profile(p);const l=home(p,{home:true,parent:'',libraryId:'',viewsLoaded:false});
  const views=p.context.embyLoadViews(l);reply(p,{});await views;
  assert.match(p.el('#overlay').innerHTML,/响应格式异常/);assert.equal(l.viewsLoaded,false);
  const initial=p.messages.filter(m=>m.path?.startsWith('Users/u1/Items/Resume?'));
  assert.equal(initial.length,1);
  const retryStart=p.messages.length,job=p.context.embyRetry(l);reply(p,{Items:l.libraries});await settle();
  reply(p,{},p.messages.find(m=>m.path==='UserSettings/u1'));await settle();
  const {resume,recent,library}=homeRequests(p,retryStart),first=library('lib1'),second=library('lib2');
  reply(p,{Items:[movie]},recent);
  reply(p,{Items:[]},resume);reply(p,{Items:[movie]},first);reply(p,{Items:null},second);await job;
  reply(p,{Items:[{...movie,UserData:{PlaybackPositionTicks:120e7}}]},initial[0]);await settle();
  assert.equal(l.resumeConfirmed,true);assert.equal(l.resumeItems.length,0);
  const html=p.el('#overlay').innerHTML;
  assert.match(html,/剧集库 暂时无法读取/);assert.match(html,/embyRetry/);assert.match(html,/embyItem:m1/);
  const start=p.messages.length,retry=p.context.embyRetry(l),next=homeRequests(p,start);
  for(const msg of [next.resume,next.recent,next.library('lib1'),next.library('lib2')])reply(p,{Items:[]},msg);
  await retry;const empty=p.el('#overlay').innerHTML;
  assert.match(empty,/媒体库暂无内容/);assert.match(empty,/embyLibrary:lib2/);assert.doesNotMatch(empty,/暂时无法读取/);
});

test('首页图片先绑定再请求，原生背景失败回落主图，已离开页面忽略旧回包',async()=>{
  const p=page();profile(p);const el=p.el('#overlay');
  const choices=[{src:'https://nas.test/bg',item:'m1',kind:'Backdrop',tag:'bg'},{src:'https://nas.test/main',item:'m1',kind:'Primary',tag:'p1'}];
  const img={dataset:{embyImage:'1',choices:JSON.stringify(choices),width:'1080'},classList:el.classList,parentElement:el,isConnected:true};
  el.querySelectorAll=()=>[img];p.context.embyBindImages();
  assert.equal(img.src,choices[0].src);const bg=img.onerror();assert.equal(img.onerror,null);
  const req=last(p,'embyImage');assert.equal(req.imageKind,'Backdrop');assert.equal(req.width,1080);
  p.context.lumaExternalReply(req.token,{ok:false});await bg;
  assert.equal(img.src,choices[1].src);const main=img.onerror(),primary=last(p,'embyImage');
  assert.equal(primary.imageKind,'Primary');assert.equal(primary.tag,'p1');assert.equal(primary.itemId,'m1');
  const ok={ok:true,mime:'image/jpeg',data:'TEST'};
  p.context.lumaExternalReply(primary.token,ok);await main;assert.equal(img.src,'data:image/jpeg;base64,TEST');
  img.onload();assert.equal(img.hidden,false);
  const fresh={dataset:{...img.dataset},classList:el.classList,parentElement:el,isConnected:true};
  el.querySelectorAll=()=>[img,fresh];p.context.embyBindImages();
  assert.equal(img.src,'data:image/jpeg;base64,TEST');assert.equal(fresh.src,choices[0].src);
  const old=fresh.onerror();fresh.isConnected=false;
  p.context.lumaExternalReply(last(p,'embyImage').token,ok);await old;assert.equal(fresh.src,choices[0].src);
});

function pagingFixture(){
  const p=page();profile(p);
  const layer=home(p,{home:false,items:[movie],nextStart:1,hasMore:true});
  const root=p.el('#overlay'),marker=p.el('.embyPaging');marker.isConnected=true;
  Object.assign(root,{clientHeight:700,scrollHeight:1400,removeEventListener(type,fn){if(this.events[type]===fn)delete this.events[type]}});
  const bind=()=>p.context.embyAutoMore(p.el('.embyCatalog'),layer);
  const requests=()=>p.messages.filter(m=>m.kind==='embyGet').length;
  return {p,layer,root,bind,requests};
}
test('分类接近底部只续页一次，重复项去重，末页不再请求',async()=>{
  const {p,layer,root,bind,requests}=pagingFixture();bind();
  const scroll=root.events.scroll;root.scrollTop=279;scroll();assert.equal(requests(),0);
  root.scrollTop=280;for(let i=0;i<10;i++)scroll();
  assert.equal(requests(),1);assert.equal(query(last(p).path).get('StartIndex'),'1');
  assert.match(p.context.embyPagingContent(layer),/embyPagingBusy/);
  reply(p,{Items:[movie,{...movie,Id:'m2'}],TotalRecordCount:3});await settle();
  assert.equal(layer.items.length,2);assert.equal(layer.hasMore,false);bind();scroll();
  assert.equal(root.events.scroll,undefined);assert.equal(requests(),1);
  assert.equal(p.context.embyPagingContent(layer),'');
});
test('短分类自动补页，失败保持已有卡片，手动重试沿用游标',async()=>{
  const {p,layer,root,bind,requests}=pagingFixture();root.scrollHeight=670;bind();
  await new Promise(resolve=>setTimeout(resolve,5));assert.equal(requests(),1);
  reply(p,'offline',last(p),false);await settle();bind();
  assert.equal(root.events.scroll,undefined);assert.equal(layer.items[0],movie);
  assert.match(p.context.embyPagingContent(layer),/重试/);
  const job=p.context.embyMore(layer);assert.equal(query(last(p).path).get('StartIndex'),'1');
  reply(p,{Items:[],TotalRecordCount:100});await job;
  assert.equal(requests(),2);assert.equal(layer.hasMore,false);assert.equal(layer.moreError,'');
});
test('分类切换丢弃旧回包，空列表和题材入口不绑定续页',async()=>{
  const {p,layer,root,bind,requests}=pagingFixture();bind();root.scrollTop=500;root.events.scroll();
  p.context.embyInvalidate(layer);layer.parent='lib2';layer.items=[];
  reply(p,{Items:[{...movie,Id:'stale'}],TotalRecordCount:100});await settle();
  assert.equal(layer.items.length,0);bind();assert.equal(root.events.scroll,undefined);
  layer.items=[movie];layer.browseMode='genres';bind();assert.equal(root.events.scroll,undefined);
  assert.equal(requests(),1);
});

test('递归分类使用 ParentId 类型搜索与 StartIndex Limit，超过 200 不封顶',async()=>{
  const p=page();profile(p);const l=home(p,{type:'Movie',keyword:'中文 & test'});
  const job=p.context.embyLoadItems(l);const first=last(p),q=query(first.path);
  assert.equal(first.path.startsWith('Users/u1/Items?'),true);
  assert.equal(q.get('ParentId'),'lib1');assert.equal(q.get('Recursive'),'true');
  assert.equal(q.get('IncludeItemTypes'),'Movie');assert.equal(q.get('SearchTerm'),'中文 & test');
  assert.equal(q.get('StartIndex'),'0');assert.equal(q.get('Limit'),'60');
  reply(p,{Items:Array.from({length:60},(_,i)=>({...movie,Id:'m'+i})),TotalRecordCount:245});await job;
  for(let start=60;start<245;start+=60){
    const more=p.context.embyMore(l);assert.equal(query(last(p).path).get('StartIndex'),String(start));
    reply(p,{Items:Array.from({length:Math.min(60,245-start)},(_,i)=>({...movie,Id:'m'+(start+i)})),TotalRecordCount:245});await more;
  }
  assert.equal(l.items.length,245);assert.equal(l.nextStart,245);assert.equal(l.hasMore,false);
});

test('分页用原始行数前进、去重、保留失败页并支持同偏移重试',async()=>{
  const p=page();profile(p);const l=home(p);let job=p.context.embyLoadItems(l);
  reply(p,{Items:[movie,null,movie,{Id:'m2',Type:'Movie'}],TotalRecordCount:9});await job;
  assert.equal(l.items.length,2);assert.equal(l.nextStart,4);assert.equal(l.hasMore,true);
  p.el('#overlay').scrollTop=360;job=p.context.embyMore(l);const request=last(p);
  reply(p,'读取超时',request,false);await job;
  assert.equal(l.items.length,2);assert.equal(l.nextStart,4);assert.equal(l.moreError,'读取超时');
  job=p.context.embyRetry(l);assert.equal(query(last(p).path).get('StartIndex'),'4');
  reply(p,{Items:[movie,{Id:'m3',Type:'Movie'}],TotalRecordCount:9});await job;
  assert.equal(l.items.length,3);assert.equal(l.scroll,360);
  job=p.context.embyMore(l);reply(p,{Items:[movie],TotalRecordCount:9});await job;
  assert.equal(l.hasMore,false);
});

test('搜索及翻页旧响应不能覆盖新关键词，关闭重开同对象也失效',async()=>{
  const p=page();profile(p);const l=home(p);
  const a=p.context.embyLoadItems(l),old=last(p);
  const b=p.context.embySearch(l,'new');const fresh=last(p);
  reply(p,{Items:[{Id:'new',Name:'新',Type:'Movie'}]},fresh);await b;
  reply(p,{Items:[movie]},old);await a;
  assert.equal(l.keyword,'new');assert.equal(l.items[0].Id,'new');
  l.hasMore=true;l.nextStart=60;const c=p.context.embyMore(l),late=last(p);
  p.context.embyInvalidate(l);p.run('layers.pop();layers.push(__layer)');
  reply(p,{Items:[{Id:'late',Type:'Movie'}]},late);await c;
  assert.equal(l.items.some(r=>r.Id==='late'),false);
});

test('选库保留独立分类搜索与滚动，原文件夹浏览可返回原列表',async()=>{
  const p=page();profile(p);const l=home(p,{items:[movie,{Id:'folder',Name:'子目录',Type:'Folder'}],keyword:'电影',type:'Movie'});
  p.el('#overlay').scrollTop=470;
  const job=p.context.embyChooseLibrary(l,'lib2');
  assert.equal(query(last(p).path).get('ParentId'),'lib2');
  reply(p,{Items:[series]});await job;
  await p.context.embyChooseLibrary(l,'lib1');
  assert.equal(l.keyword,'电影');assert.equal(l.type,'Movie');assert.equal(l.items[0].Id,'m1');assert.equal(l.scroll,470);
  const folder=p.context.embyOpenFolder(l,l.items[1]);assert.equal(query(last(p).path).get('Recursive'),'false');
  assert.equal(query(last(p).path).get('ParentId'),'folder');reply(p,{Items:[]});await folder;
  await p.context.embyBack(l);assert.equal(l.items[0].Id,'m1');assert.equal(l.scroll,470);
  assert.equal(l.keyword,'电影');assert.equal(l.type,'Movie');
});

test('文件夹根展示真实媒体库，空库与未登录网页都有提示',async()=>{
  const p=page();profile(p);const l=home(p,{parent:'',libraryId:''});
  await p.context.embySetMode(l,'folders');assert.equal(l.items.length,2);assert.equal(p.messages.length,0);
  l.items=[];p.context.embyHomeLayer(l);assert.match(p.el('#overlay').innerHTML,/媒体库暂无内容/);
  profile(p,{configured:false});p.context.embyHomeLayer(l);assert.match(p.el('#overlay').innerHTML,/embyForm/);
  assert.match(p.context.embyEntryLink(),/id="embyEntry"/);
  const web=page(false);const wl=home(web);web.context.embyHomeLayer(wl);
  assert.match(web.el('#overlay').innerHTML,/网页预览不能连接 Emby/);
  await web.context.embyLoadItems(wl);assert.equal(web.messages.length,0);
});

test('电影独立详情不用 TMDB，海报背景评分简介演员与缺字段降级',async()=>{
  const p=page();profile(p);const h=home(p,{items:[movie]});p.el('#overlay').scrollTop=510;
  const job=p.context.embyOpenItem(h,'m1');const layer=p.run('layers.at(-1)');
  assert.equal(layer.kind,'embyDetail');assert.equal(h.scroll,510);
  assert.equal(last(p).path.startsWith('Users/u1/Items/m1?'),true);
  reply(p,{...movie,Genres:['动作','科幻'],Overview:'自己的简介 <script>',People:[{Id:'person',Name:'演员甲',Type:'Actor',Role:'主角',PrimaryImageTag:'face'}]});await job;
  p.context.embyDetailLayer(layer);const html=p.el('#overlay').innerHTML;
  assert.match(html,/embyHero/);assert.match(html,/embyBackdrop/);assert.match(html,/自己的简介 &lt;script&gt;/);
  assert.match(html,/演员甲/);assert.match(html,/★ 8.3/);assert.match(html,/90 分钟/);
  assert.match(html,/动作/);assert.match(html,/embyPlay:m1/);assert.doesNotMatch(html,/兼容播放/);
  assert.doesNotMatch(html,/缓存片段限制|DTS\/TrueHD/);
  assert.match(html,/embyCastSection/);assert.match(html,/embyCastCard/);assert.match(html,/主角/);
  assert.equal(p.messages.some(m=>m.kind==='tmdbGet'),false);
  p.context.popLayer();assert.equal(h.scroll,510);assert.equal(h.items[0].Id,'m1');
  const l=detail(p,{Id:'missing',Type:'Movie',Name:'无元数据'});const failed=p.context.embyLoadDetail(l);
  reply(p,'元数据不可用',last(p),false);await failed;p.context.embyDetailLayer(l);
  assert.match(p.el('#overlay').innerHTML,/Emby 暂未提供简介/);
  assert.doesNotMatch(p.el('#overlay').innerHTML,/embyCastSection/);
  assert.match(p.el('#overlay').innerHTML,/embyPlay:missing/);
  assert.doesNotMatch(p.el('#overlay').innerHTML,/NaN|undefined/);
});

test('Series 使用 Shows Seasons 与带 UserId SeasonId 的 Episodes，数字网格选择高亮',async()=>{
  const p=page();profile(p);const l=detail(p,series);
  const job=p.context.embyLoadDetail(l);reply(p,series);await settle();
  const seasons=last(p),q=query(seasons.path);
  assert.equal(seasons.path.startsWith('Shows/s1/Seasons?'),true);assert.equal(q.get('UserId'),'u1');
  assert.equal(q.get('StartIndex'),'0');assert.equal(q.get('Limit'),'24');
  reply(p,{Items:[{Id:'season1',Name:'第一季',Type:'Season',IndexNumber:1,ChildCount:2}],TotalRecordCount:1},seasons);await settle();
  const episodes=last(p);assert.equal(episodes.path.startsWith('Shows/s1/Episodes?'),true);
  assert.equal(query(episodes.path).get('UserId'),'u1');assert.equal(query(episodes.path).get('SeasonId'),'season1');
  reply(p,{Items:[episode(1),episode(2)],TotalRecordCount:2},episodes);await job;
  assert.equal(l.selectedEpisode.Id,'e1');p.context.embySelectEpisode(l,'e2');assert.equal(l.selectedEpisode.Id,'e2');
  p.context.embyDetailLayer(l);let html=p.el('#overlay').innerHTML;
  assert.match(html,/embyEpCards/);assert.match(html,/data-act="embyEpisode:e2" class="embyEpCard current"/);assert.match(html,/loading="lazy"/);
  p.context.embySetEpisodeView(l,'grid');assert.equal(l.epViewMode,'grid');p.context.embyDetailLayer(l);html=p.el('#overlay').innerHTML;
  assert.match(html,/embyEpGrid/);assert.match(html,/data-act="embyEpisode:e2" class="embyEp current"/);
  assert.doesNotMatch(html,/embyEpisodeDetail|查看本集详情/);assert.match(html,/embyPlay:e2/);
  assert.equal(p.messages.some(m=>m.kind==='tmdbGet'),false);
});

test('切季旧响应隔离；季集多时服务端分页与本地范围网格不无限增长',async()=>{
  const p=page();profile(p);const l=detail(p,series,{seriesId:'s1',seasonId:'season1',seasons:{items:[
    {Id:'season1',Type:'Season'},{Id:'season2',Type:'Season'}]},selectedEpisode:episode(1)});
  const oldJob=p.context.embyLoadEpisodes(l),old=last(p);
  const newJob=p.context.embySelectSeason(l,'season2');const fresh=last(p);
  reply(p,{Items:Array.from({length:60},(_,i)=>episode(i+61,'season2')),TotalRecordCount:121},fresh);await newJob;
  reply(p,{Items:[episode(1)],TotalRecordCount:1},old);await oldJob;
  assert.equal(l.seasonId,'season2');assert.equal(l.episodes.items[0].SeasonId,'season2');assert.equal(l.selectedEpisode.Id,'e61');
  const more=p.context.embyLoadEpisodes(l,true);assert.equal(query(last(p).path).get('StartIndex'),'60');
  reply(p,{Items:Array.from({length:60},(_,i)=>episode(i+121,'season2')),TotalRecordCount:121});await more;
  assert.equal(l.episodes.items.length,120);assert.equal(l.episodes.hasMore,true);
  p.context.embyDetailLayer(l);let html=p.el('#overlay').innerHTML;
  assert.equal((html.match(/class="embyEpCard(?: current)?"/g)||[]).length,30);assert.match(html,/loading="lazy"/);
  p.context.embySetEpisodeView(l,'grid');assert.equal(l.epViewMode,'grid');p.context.embyDetailLayer(l);html=p.el('#overlay').innerHTML;
  assert.equal((html.match(/class="embyEp(?: current)?"/g)||[]).length,30);assert.ok(l.episodes.items.length>30);assert.match(html,/data-emby-range="episodes:/);assert.match(html,/class="embyRange current"/);
  assert.match(html,/embyEpsCount">共 121 集/);
  p.context.embyJumpRange(l,'episodes',1);await settle();
  assert.equal(l.episodes.group,1);
  assert.match(p.context.embyPageControls(l,'episodes',30,'集').ranges,/data-emby-range="episodes:1" aria-pressed="true"/);
  l.seasons.hasMore=true;l.seasons.nextStart=2;
  const seasonMore=p.context.embyLoadSeasons(l,true);assert.equal(query(last(p).path).get('Limit'),'24');
  assert.equal(query(last(p).path).get('StartIndex'),'2');
  reply(p,{Items:Array.from({length:24},(_,i)=>({Id:'season'+(i+3),Name:'第 '+(i+3)+' 季',Type:'Season'})),TotalRecordCount:30});await seasonMore;
  p.context.embyDetailLayer(l);html=p.el('#overlay').innerHTML;
  assert.match(html,/class="embySeasonBtn"/);
  l.seasonMenu=true;p.context.embyDetailLayer(l);html=p.el('#overlay').innerHTML;
  assert.match(html,/class="embySeasonOption current"/);assert.equal((html.match(/data-act="embySeason:/g)||[]).length,26);
});

test('Season 自己进入详情且 SeriesId 正确；Episode 保留本集可播放并按原季选集',async()=>{
  for(const item of [{Id:'season9',Name:'第九季',Type:'Season',SeriesId:'s1'},episode(9,'season9')]){
    const p=page();profile(p);const l=detail(p,item);
    const job=p.context.embyLoadDetail(l);reply(p,item);await settle();
    assert.equal(last(p).path.startsWith('Shows/s1/Seasons?'),true);
    reply(p,{Items:[{Id:'season1',Type:'Season',IndexNumber:1}]});await settle();
    assert.equal(query(last(p).path).get('SeasonId'),'season9');
    reply(p,{Items:[episode(9,'season9')],TotalRecordCount:1});await job;
    assert.equal(l.item.Id,item.Id);assert.equal(l.selectedEpisode.Id,'e9');
    assert.equal(l.seasonId,'season9');
  }
});

test('无季直接显示 Episodes，季或集失败保留可重试信息且不覆盖已退出页面',async()=>{
  const p=page();profile(p);const l=detail(p,series,{seriesId:'s1'});
  const job=p.context.embyLoadSeasons(l);reply(p,{Items:[]});await settle();
  assert.equal(last(p).path.startsWith('Shows/s1/Episodes?'),true);
  reply(p,{Items:[]});await job;p.context.embyDetailLayer(l);
  assert.match(p.el('#overlay').innerHTML,/暂无可显示的单集/);
  const fail=p.context.embyLoadSeasons(l);reply(p,'读取季失败',last(p),false);await fail;
  assert.equal(l.seasons.error,'读取季失败');
  const pending=p.context.embyLoadEpisodes(l);const stale=last(p);p.context.popLayer();
  reply(p,{Items:[episode(2)]},stale);await pending;assert.equal(l.episodes.items.length,0);
});

test('选集时读取对应 Emby MediaSources/MediaStreams，切换后只展示新集且旧响应不覆盖',async()=>{
  const p=page();profile(p);const l=detail(p,series,{seriesId:'s1',seasonId:'season1',seasons:{items:[{Id:'season1',Name:'第一季'}]},episodes:{items:[episode(1),episode(2)]},selectedEpisode:episode(1)});
  p.context.embySelectEpisode(l,'e1');const first=last(p),q=query(first.path);
  assert.equal(first.kind,'embyGet');assert.equal(first.path.startsWith('Users/u1/Items/e1?'),true);
  assert.equal(q.get('Fields'),'MediaSources,MediaStreams');
  p.context.embySelectEpisode(l,'e2');const second=last(p);
  assert.equal(second.path.startsWith('Users/u1/Items/e2?'),true);
  reply(p,{MediaSources:[{Container:'mkv',Size:2300000000,Bitrate:5200000,Path:'/private/path/never-show.mkv',MediaStreams:[
    {Type:'Video',Codec:'hevc',Profile:'Main 10',Width:1440,Height:1080,BitDepth:10,PixelFormat:'yuv420p10le',RealFrameRate:25,ColorTransfer:'smpte2084'},
    {Type:'Audio',Codec:'ac3',Channels:6,ChannelLayout:'5.1',SampleRate:48000,IsDefault:true,Language:'chi'},
    {Type:'Subtitle',Codec:'pgssub',Language:'chi'}]}]},first);await settle();
  assert.equal(l.mediaInfo.itemId,'e2');assert.equal(l.mediaInfo.loading,true);
  reply(p,{MediaSources:[{Container:'mp4',MediaStreams:[{Type:'Video',Codec:'h264',Profile:'High',Width:1920,Height:1080,BitDepth:8,PixelFormat:'yuv420p',AverageFrameRate:23.976},{Type:'Audio',Codec:'aac',Channels:2,SampleRate:48000,IsDefault:true}]}]},second);await settle();
  p.context.embyDetailLayer(l);const html=p.el('#overlay').innerHTML;
  assert.match(html,/第 2 集媒体信息/);assert.match(html,/MP4/);assert.match(html,/h264/);assert.match(html,/1920 × 1080/);assert.match(html,/23\.976 fps/);assert.match(html,/aac/);
  assert.doesNotMatch(html,/Main 10|smpte2084|pgssub|never-show|private\/path/);
});

test('单集媒体信息读取失败可显示错误并支持重试',async()=>{
  const p=page();profile(p);const l=detail(p,episode(8),{seriesId:'s1',seasonId:'season1',selectedEpisode:episode(8)});
  const job=p.context.embyLoadMediaInfo(l,l.selectedEpisode);reply(p,'Emby 请求超时，服务器暂时没有回应',last(p),false);await job;
  p.context.embyDetailLayer(l);let html=p.el('#overlay').innerHTML;
  assert.match(html,/读取本集媒体信息失败|Emby 请求超时/);assert.match(html,/embyMediaRetry/);
  p.context.embyRetryMediaInfo(l);const retry=last(p);assert.equal(retry.path.startsWith('Users/u1/Items/e8?'),true);
});

test('起播只传一次性句柄，意外 url headers 不进入 source；兼容重试重新协商',async()=>{
  const p=page();profile(p);const l=home(p,{items:[movie]});
  let job=p.context.embyPlay(l,'m1');const request=last(p,'embyPlay');
  assert.equal(request.itemId,'m1');assert.equal(request.forceTranscode,false);
  playReply(p,{url:'https://secret/?api_key=secret',headers:{'X-Emby-Token':'secret'},title:'原生标题'});await job;
  assert.equal(p.sent.length,1);assert.equal(p.sent[0].kind,'stream');assert.equal(p.sent[0].origin,'emby');
  assert.equal(p.sent[0].playbackId,'opaque-handle');assert.equal(p.sent[0].start,123.5);
  assert.equal(p.sent[0].session,'emby:m1');assert.equal(p.sent[0].itemId,'m1');
  assert.equal(p.sent[0].title,'原生标题');assert.equal(p.sent[0].method,'DirectStream');
  assert.equal(p.sent[0].forceTranscode,false);assert.equal(Object.hasOwn(p.sent[0],'url'),false);
  assert.equal(Object.hasOwn(p.sent[0],'headers'),false);assert.equal(JSON.stringify(p.sent).includes('secret'),false);
  job=p.context.embyPlay(l,'m1',true);assert.notEqual(last(p,'embyPlay').token,request.token);
  assert.equal(last(p,'embyPlay').forceTranscode,true);playReply(p,{playbackId:'new-handle',method:'LocalRemux'});await job;
  assert.equal(p.sent[1].playbackId,'new-handle');assert.equal(p.sent[1].method,'LocalRemux');assert.equal(p.sent[1].forceTranscode,true);
});

test('空句柄旧直链协议拒绝，未播放错误可读、非法条目不请求',async()=>{
  const p=page();profile(p);const l=home(p,{items:[movie]});
  let job=p.context.embyPlay(l,'m1');playReply(p,{playbackId:'',url:'https://old-link'});await job;
  assert.equal(p.sent.length,0);assert.match(p.context.toasts.at(-1),/播放句柄/);
  job=p.context.embyPlay(l,'m1');p.context.lumaExternalReply(last(p,'embyPlay').token,{ok:false,error:'Emby 没有可播放媒体源'});await job;
  assert.equal(p.sent.length,0);assert.equal(p.context.toasts.at(-1),'Emby 没有可播放媒体源');
  const count=p.messages.length;await p.context.embyPlay(l,'not-current');assert.equal(p.messages.length,count);
  assert.doesNotMatch(p.context.embyText('错误 https://server/?api_key=secret'),/secret|https/);
});

test('起播失败在详情页保留可读提示，重新起播或切集后清除',async()=>{
  const p=page();profile(p);const l=detail(p,movie);
  const job=p.context.embyPlay(l,'m1');p.context.lumaExternalReply(last(p,'embyPlay').token,{ok:false,error:'无法播放：片源为 RM / RV40 / COOK'});await job;
  assert.equal(l.playingId,'');assert.equal(l.playError.id,'m1');assert.equal(l.playError.text,'无法播放：片源为 RM / RV40 / COOK');
  p.context.embyDetailLayer(l);assert.match(p.el('#overlay').innerHTML,/embyPlayError[^>]*>无法播放：片源为 RM \/ RV40 \/ COOK/);
  const retry=p.context.embyPlay(l,'m1');assert.equal(l.playError,null);playReply(p);await retry;
  assert.equal(l.playError,null);
  const show=detail(p,series,{episodes:{items:[episode(1),episode(2)]},selectedEpisode:episode(1)});
  const fail=p.context.embyPlay(show,'e1');p.context.lumaExternalReply(last(p,'embyPlay').token,{ok:false,error:'播放失败'});await fail;
  assert.equal(show.playError.id,'e1');p.context.embySelectEpisode(show,'e2');assert.equal(show.playError,null);
});

test('Emby 起播仅协商时显示转圈，保持续播条，失败及恢复小窗后复位',async()=>{
  const p=page();profile(p);const l=detail(p,movie);
  const row=()=>p.context.embyPlayRow(l,movie),idle=row();
  assert.match(idle,/继续播放/);assert.doesNotMatch(idle,/embyPreparing/);
  for(const result of [{ok:false,error:'网络异常'},{reopened:true}]){
    const job=p.context.embyPlay(l,movie.Id),busy=row();
    assert.match(busy,/embyPreparing.*disabled aria-busy="true".*embyPrepareSpinner.*正在准备…/);
    assert.doesNotMatch(busy,/embyPlayBar/);assert.doesNotMatch(p.context.embyPlayRow(l,null),/embyPreparing/);
    playReply(p,result);await job;assert.equal(row(),idle);
  }
  assert.equal(p.sent.length,0);
});

test('起播中切集后旧回包不清新集转圈',async()=>{
  const p=page();profile(p);const l=detail(p,series,{episodes:{items:[episode(1),episode(2)]},selectedEpisode:episode(1)});
  const old=p.context.embyPlay(l,'e1'),msg=last(p,'embyPlay');p.context.embySelectEpisode(l,'e2');
  const next=p.context.embyPlay(l,'e2');playReply(p,{},msg);await old;
  assert.match(p.context.embyPlayRow(l,episode(2)),/embyPrepareSpinner/);
  playReply(p,{method:'Aether'});await next;assert.equal(p.sent.length,1);
  assert.doesNotMatch(p.context.embyPlayRow(l,episode(2)),/embyPreparing/);
});

test('快速重复起播只协商一次；详情选集变化和退出后旧句柄不可起播',async()=>{
  const p=page();profile(p);const l=detail(p,series,{episodes:{items:[episode(1),episode(2)]},selectedEpisode:episode(1)});
  const job=p.context.embyPlay(l,'e1');await p.context.embyPlay(l,'e1');assert.equal(p.messages.filter(m=>m.kind==='embyPlay').length,1);
  p.context.embySelectEpisode(l,'e2');playReply(p);await job;assert.equal(p.sent.length,0);
  const next=p.context.embyPlay(l,'e2');p.context.popLayer();playReply(p);await next;assert.equal(p.sent.length,0);
});

test('登出使列表详情和起播全部失效，并清理分类缓存',async()=>{
  const p=page();profile(p);const l=home(p,{items:[movie]});
  const pending=p.context.embyPlay(l,'m1'),play=last(p,'embyPlay');const logout=p.context.embySignOut(l);
  const request=last(p,'embyLogout');assert.equal(request.kind,'embyLogout');
  p.context.lumaExternalReply(request.token,{ok:true});await logout;
  playReply(p,{},play);await pending;
  assert.equal(p.sent.length,0);assert.equal(l.items.length,0);assert.equal(l.libraryStates.size,0);
  assert.equal(p.run('embyProfile.configured'),false);
});

test('登录表单空密码兼容，密码提交后不留 DOM，返回状态白名单排除 token',async()=>{
  const p=page();profile(p,{configured:false});const l=home(p);p.context.embyHomeLayer(l);
  p.el('#embyServer').value='https://nas.test/emby';p.el('#embyUser').value='name';p.el('#embyPass').value='';
  const job=p.el('#embyForm').onsubmit({preventDefault(){}});const login=last(p,'embyLogin');
  assert.equal(login.password,'');assert.equal(login.username,'name');assert.equal(p.el('#embyPass').value,'');
  p.context.lumaExternalReply(login.token,{ok:true,profile:{configured:true,base:'https://nas.test/emby',userId:'u1',token:'must-not-cache'}});
  await settle();reply(p,{Items:[]});await settle();
  const jobs=p.messages.filter(m=>m.kind==='embyGet'&&m.path.includes('/Items'));
  assert.equal(jobs.length,2);for(const msg of jobs)reply(p,{Items:[]},msg);await job;
  assert.equal(p.run('embyProfile.configured'),true);assert.equal(p.run('embyProfile.token'),undefined);
  assert.match(p.context.embyLoginForm(),/已连接到/);
  assert.match(p.context.embyLoginForm(),/data-emby-home-bg="static"/);
  assert.match(p.context.embyLoginForm(),/data-emby-home-bg="dynamic"/);
  assert.equal(p.run('EMBY_HOME_BACKGROUND_KEY'),'luma.embyHomeBackground');
  const bgJs=read('emby.js'),bgCss=read('look.css');
  assert.match(bgJs,/page\.style\.setProperty\('--emby-home-tone',css\)/);
  // A color-only declaration leaves the generic .embyPage background image opaque.
  assert.match(bgCss,/\.embyDetailUnderlay \.page\.embyStreamPage,\.embyCatalogHomeSurface \.page\.embyStreamPage,#overlay \.page\.embyStreamPage\{[^}]+;background:var\(--emby-home-tone,transparent\);/);
  assert.doesNotMatch(bgCss,/#overlay \.page\.embyStreamPage\{[^}]+background-(?:color|image):/);
  assert.doesNotMatch(bgCss,/embyHomeBackdrop/);
});

test('首页预览缓存复用海报色调，冷启动不先露固定渐变',()=>{
 const js=read('emby.js'),css=read('look.css');
 assert.match(js,/tone=embyHomeToneSample\(source\)/);
 assert.match(js,/embyHomeToneApply\(page,row\.tone\)/);
 assert.match(js,/\(!\('tone' in row\)\|\|\(Array\.isArray\(row\.tone\).*row\.tone\.every/);
 assert.match(js,/const tone=embyPosterTonePalette\(art\);\s*if\(!row.tone\)embyHomeToneApply\(page,tone\);\s*if\(page&&tone\)embyGlassPaint\(page,tone\)/);
 assert.match(css,/transition:background-color 240ms ease/);
});

test('首页只预热规范顺序中的前后海报，合并重复通知，退出后不再取色',()=>{
 const {run}=page();
 const result=run(`(()=>{
  let mode='dynamic',pending,seen=[];localStorage.getItem=()=>mode;
  const rail={__focusCount:4,__focusCurrent:0,isConnected:true};popup.contains=r=>r===rail;
  setTimeout=fn=>{pending=fn;return 1};embyFocusImage=(r,i)=>({i});embyHomeTonePalette=img=>seen.push(img.i);
  embyWarmGlass(rail);embyWarmGlass(rail);pending();
  rail.__focusCount=2;embyWarmGlass(rail);pending();
  embyWarmGlass(rail);rail.isConnected=false;pending();
  rail.isConnected=true;mode='static';pending=null;embyWarmGlass(rail);
  return [seen,!!pending];
 })()`);
 assert.deepEqual(plain(result),[[1,3,1],false]);
});

test('账号状态返回前不挂载登录表单，未配置时正常显示',async()=>{
 const p=page(true,true),host=p.el('#overlay'),job=p.context.openEmbyHome();
 assert.match(host.innerHTML,/aria-busy="true"/);assert.doesNotMatch(host.innerHTML,/embyForm|embyLoginPage/);
 const status=last(p,'embyStatus');assert.ok(status);assert.equal(last(p),undefined);
 p.context.lumaExternalReply(status.token,{ok:true,profile:{configured:false}});await job;
 assert.match(host.innerHTML,/embyForm/);assert.equal(last(p),undefined);
});

test('续播前两张按视口请求约两倍宽，其他卡片维持原图尺寸',()=>{
 const p=page();profile(p);
 for(const [viewport,width] of [[320,352],[390,416],[440,480],[768,540]]){
  p.context.innerWidth=viewport;
  const widths=kind=>[...p.context.embyHomeShelf('测试',[movie,movie,movie],kind).matchAll(/data-width="(\d+)"/g)].map(x=>Number(x[1]));
  assert.deepEqual(widths('resume'),[width,width,540]);assert.deepEqual(widths('recent'),[300,300,300]);
 }
});

test('异片预览按实际透明度驱动首页底色与毛玻璃，离页停止',()=>{
 const {run}=page(true,true);
 const result=run(`(()=>{
  let frame,opacity=1;const points=[],maps=[];localStorage.getItem=()=> 'dynamic';
  requestAnimationFrame=fn=>(frame=fn,1);cancelAnimationFrame=()=>{};getComputedStyle=()=>({opacity});
  const root={classList:{add(){}}},rail={closest:()=>root,isConnected:true};popup.contains=()=>true;
  const host={parentElement:rail,querySelector:()=>[40,40,40]},preview={parentElement:host};rail.children=[host];
  const warm=[140,40,40];embyGlassMaps.set(warm,{});embyHomeToneCapture=()=>warm;
  embyHomeTonePalette=x=>x;embyGlassPaint=(r,a,b,m,start,t)=>maps.push(t);embyHomeToneApply=(r,c)=>points.push(c[0]);
  embyPreviewGlass(root,host,preview);opacity=.75;frame();opacity=.25;frame();preview.parentElement=null;frame();
  preview.parentElement=host;embyPreviewGlass(root,host,preview);rail.isConnected=false;frame();
  return [points,maps,root.__glassFade];
 })()`);
 assert.deepEqual(plain(result),[[140,115,65,40,140],[0,.25,.75,1,0],null]);
});

test('迟到的首页背景使用最新轮播位置，退出后终止补帧',()=>{
 const {run}=page(true,true);
 const result=run(`(()=>{
  let next,mode='dynamic',out=[];localStorage.getItem=()=>mode;
  requestAnimationFrame=fn=>(next=fn,1);cancelAnimationFrame=()=>{};
  const root={__glass:{},classList:{add(){}}},rail={closest:()=>root,isConnected:true};popup.contains=()=>true;
  const origin=[40,40,40];embyGlassMaps.set(origin,{});embyHomeToneCapture=()=>origin;
  embyHomeTonePalette=x=>x;embyGlassPaint=()=>{};embyHomeToneApply=(r,c)=>out.push(Math.round(c[0]));
  const warm=[140,40,40];embyHomeTonePaint(rail,undefined);embyHomeTonePaint(rail,warm);
  next(0);next(90);embyHomeTonePaint(rail,origin,warm,.4);next(180);
  embyHomeTonePaint(rail,undefined);embyHomeTonePaint(rail,warm);mode='static';next(200);
  return [out,root.__glassFade,root.__glassWaiting];
 })()`);
 assert.deepEqual(plain(result),[[40,40,90,60,80,40],null,false]);
});

test('详情回弹时补底取景限制在图片范围，视差停在页面边界',()=>{
 const {run}=page(true,true);
 const result=run(`(()=>{
  let pos;const view={style:{}},root=popup.firstElementChild={__glass:{view,edges:true}};
  Object.assign(popup,{clientHeight:800,scrollHeight:2400,style:{setProperty:(key,v)=>pos=v}});
  return [-48,0,800,1600,1648].map(y=>{popup.scrollTop=y;embyGlassScroll(root);return [pos,Math.round(parseFloat(view.style.transform.split(',')[1])*9.6)]});
 })()`);
 assert.deepEqual(plain(result),[['0%',-32],['20%',-32],['50%',-80],['80%',-128],['100%',-128]]);
});

test('毛玻璃视差限制短页位移、长页上限与减少动态效果',()=>{
 const {run}=page(true,true);
 const positions=run(`(()=>{
  const view={style:{}},root={__glass:{view}};
  const move=(height,scrollTop,reduced=false)=>{
   window.matchMedia=()=>({matches:reduced});Object.assign(popup,{clientHeight:800,scrollHeight:height,scrollTop});
   embyGlassScroll(root);return Number(view.style.transform.split(',')[1].split('%')[0])*9.6;
  };
  return [move(860,0),move(860,60),move(2400,1600),move(2400,2000),move(2400,1600,true),move(860,-60)].map(Math.round);
 })()`);
 assert.deepEqual(plain(positions),[-32,-42,-128,-128,-32,-32]);
});

test('详情临时借色随海报失败清除，再次刷新不重新借色',()=>{
 const {run}=page();
 const result=run(`(()=>{
  localStorage.getItem=()=> 'dynamic';const layer={entryTone:[120,60,40]};layers.push(layer);
  const hd={hidden:false,complete:false,classList:{contains:()=>false}};
  const root=popup.firstElementChild={__detailLayer:layer,__detailOwner:embyHomeMemoryKey(),classList:{add(){},remove(){}},querySelector:s=>s==='.embyDetailHD'?hd:null};
  popup.style={setProperty(){},removeProperty(){}};
  const sync=()=>{embyDetailToneSync(root);return root.__detailTone};
  const first=sync();hd.hidden=true;return [first,sync(),sync()];
 })()`);
 assert.deepEqual(plain(result),['rgb(120, 60, 40)',null,null]);
});

test('Emby 动态整页底色随实际像素、轮播进度和模式更新',()=>{
  const p=page();
  const result=p.run(`(()=>{
   let mode='dynamic',drawn,reads=0;
   localStorage.getItem=()=>mode;
   const warm={naturalWidth:820,naturalHeight:1228,px:[203,118,101,255]};
   const cool={naturalWidth:820,naturalHeight:1169,px:[102,166,214,255]};
   const black={naturalWidth:1,naturalHeight:1,px:[0,0,0,255]};
   const broken={naturalWidth:1,naturalHeight:1};
   document.createElement=()=>({getContext:()=>({drawImage(i){drawn=i},getImageData(){
    reads++;if(!drawn.px)throw new Error('unreadable');return {data:drawn.px};
   }})});
   const style=new Map(),classes=new Set(),out=[];
   const root={style:{setProperty:(k,v)=>style.set(k,v),removeProperty:k=>style.delete(k)},classList:{add:k=>classes.add(k),remove:k=>classes.delete(k)}};
   const rail={closest:s=>s==='.embyStreamPage'?root:null};
   const log=()=>out.push([style.get('--emby-home-tone')||null,classes.has('embyHomeToned')]);
   embyHomeTonePaint(rail,warm);log();
   const capture=embyHomeToneCapture(rail);
   embyHomeTonePaint(rail,warm,cool,.5);log();
   embyHomeTonePaint(rail,cool,cool,0,capture,.5);log();
   embyHomeTonePaint(rail,cool);log();
   embyHomeTonePaint(rail,cool,broken,.5);log();
   embyHomeTonePaint(rail,broken);log();
   embyHomeTonePaint(rail,black);log();
   mode='static';embyHomeTonePaint(rail,warm);log();
   mode='dynamic';embyHomeTonePaint(rail,warm);embyHomeToneClear(root);log();
   return {out,reads};
  })()`);
  assert.deepEqual(plain(result),{out:[['rgb(121, 59, 47)',true],['rgb(82, 75, 86)',true],['rgb(82, 75, 86)',true],['rgb(43, 90, 125)',true],['rgb(43, 90, 125)',true],[null,false],[null,false],[null,false],[null,false]],reads:4});
});

test('Emby 详情共享背景设置，只取当前页已显示的海报并可回退',()=>{
  const p=page();
  const result=p.run(`(()=>{
   let mode='dynamic',drawn,hd=null,still=null;
   localStorage.getItem=()=>mode;
   const layer={kind:'embyDetail'};layers=[layer];
   const tone=new Map(),classes=new Set(),out=[];
   popup.style={setProperty:(k,v)=>tone.set(k,v),removeProperty:k=>tone.delete(k)};
   const detail={__detailLayer:layer,__detailOwner:embyHomeMemoryKey(),querySelector:s=>s==='.embyDetailHD'?hd:still,
    classList:{add:k=>classes.add(k),remove:k=>classes.delete(k)}};
   popup.firstElementChild=detail;
   const art=(px,ready=true)=>({px,naturalWidth:820,naturalHeight:1228,complete:true,classList:{contains:()=>ready}});
   document.createElement=()=>({getContext:()=>({drawImage(i){drawn=i},getImageData(){return {data:drawn.px}}})});
   const log=(target=detail)=>{embyDetailToneSync(target);out.push([tone.get('--emby-detail-tone')||null,classes.has('embyDetailToned')])};
   log();
   still=art([203,118,101,255]);hd=art([102,166,214,255],false);log();
   hd.classList.contains=()=>true;log();
   const stale={...detail,querySelector:()=>still};log(stale);
   mode='static';log();
   mode='dynamic';hd=null;still.hidden=true;log();
   return out;
  })()`);
  assert.deepEqual(plain(result),[[null,false],['rgb(121, 59, 47)',true],['rgb(43, 90, 125)',true],['rgb(43, 90, 125)',true],[null,false],[null,false]]);
  assert.match(read('look.css'),/#overlay:not\(\.embyFocusMoving\)>article\.embyDetailToned[^{}]+\{background:var\(--emby-detail-tone\)\}/);
});

test('Emby 动态电影和剧集小卡首帧使用可读海报，高清只继承同版本颜色',async()=>{
 const p=page();
 const result=await p.run(`(async()=>{
  localStorage.getItem=()=> 'dynamic';
  let calls=[],ok=true,reads=0;
  embyBridge=async(kind,{width})=>{calls.push(kind+width);return {ok,mime:'image/jpeg',data:'AQ=='}};
  embyDecodeImage=async(job,src)=>{calls.push(src.startsWith('data:')?'readable':'direct');return {src,naturalWidth:300,naturalHeight:450}};
  embyHomeToneSample=img=>{reads++;return img.dataset.item==='movie'?[119,55,43]:[44,91,126]};
  const load=(key,readable)=>embyImageFlight(key,'direct',{width:300},1,()=>true,readable);
  const colors=[];
  for(const item of ['movie','series']){
   const tile=await load(item,true);tile.dataset={item,kind:'Primary',tag:'v1'};
   const still={src:tile.src,dataset:{...tile.dataset}};
   embyPosterTonePalette(tile);embyDetailCarryTone(tile,still);
   const hd=delta=>{const img={src:'hd',dataset:{...tile.dataset,...delta}};embyDetailCarryTone(still,img);return embyPosterTonePalette(img)};
   colors.push([embyPosterTonePalette(still),hd({}),hd({tag:'v2'}),hd({kind:'Backdrop'}),hd({item:'other'}),hd({tag:''})]);
  }
  ok=false;await load('failed',true);await load('classic',false);
  return {calls,colors,reads};
 })()`);
 assert.deepEqual(plain(result),{calls:['embyImage300','readable','embyImage300','readable','embyImage300','direct','direct'],colors:[[119,55,43],[44,91,126]].map(c=>[c,c,null,null,null,null]),reads:2});
});

test('Emby 详情首帧只复用同一缓存周期的同图色，克隆图无需再解码',()=>{
 const p=page();
 const result=p.run(`(()=>{
  let mode='dynamic',reads=0;
  localStorage.getItem=()=>mode;
  document.createElement=()=>({getContext:()=>({drawImage(){reads++},getImageData:()=>({data:[203,118,101,255]})})});
  const source={src:'poster',naturalWidth:800,naturalHeight:1200};
  const copy=src=>{const still={src};embyDetailCarryTone(source,still);return embyPosterTonePalette(still)};
  const initial=embyPosterTonePalette(source),match=copy('poster')===initial,other=copy('other');
  mode='static';const classic=copy('poster');mode='dynamic';
  source.currentSrc='replacement';const replaced=copy('poster');source.currentSrc='';
  embyClearImageCaches();const expired=copy('poster');
  return {match,other,classic,replaced,expired,reads};
 })()`);
 assert.deepEqual(plain(result),{match:true,other:null,classic:null,replaced:null,expired:null,reads:1});
 assert.match(read('emby.js'),/if\(source&&dynamic\)\{\s*const carry=\(\)=>\{/);
 assert.match(read('emby.js'),/if\(!page\.__detailTone&&Array\.isArray\(layer\.entryTone\)\)embyDetailTonePaint/);
 assert.match(read('emby.js'),/embyDetailCarryTone\(source,still\);\s*const current=popup\.firstElementChild;\s*if\(current\?\.__detailLayer===layer\)embyDetailToneSync\(current\)/);
});

test('Emby 详情底色晚到才过渡，同色回填、共享海报和减少动态不重播',async()=>{
 const p=page();
 const state=p.run(`(()=>{
  const classes=new Set(),tone=new Map(),out=[];let moving=false,reduced=false,count=0,done;
  const page={classList:{add:(...ks)=>ks.forEach(k=>classes.add(k)),remove:(...ks)=>ks.forEach(k=>classes.delete(k))},
   getAnimations:()=>{count++;return [{transitionProperty:'background-color',finished:new Promise(r=>done=r)}]}};
  popup.classList.contains=()=>moving;window.matchMedia=()=>({matches:reduced});
  popup.style={setProperty:(k,v)=>tone.set(k,v)};
  const paint=c=>{embyDetailTonePaint(page,c);out.push([count,classes.has('embyDetailToneFade'),classes.has('embyDetailToneReveal')])};
  paint('red');page.__toneMounted=true;paint('red');paint('blue');const finishFirst=done;
  paint('blue');finishFirst();
  return {out,next(){moving=true;paint('cyan');moving=false;reduced=true;paint('green');reduced=false;
   page.__detailTone=null;paint('red');done()},clean:()=>classes.size===1&&classes.has('embyDetailToned')};
 })()`);
 await flush();assert.ok(state.clean());state.next();await flush();assert.ok(state.clean());
 assert.deepEqual(plain(state.out),[[0,false,false],[0,false,false],[1,true,false],[1,true,false],[1,false,false],[1,false,false],[2,true,true]]);
 assert.match(read('look.css'),/article\.embyDetailToneFade\{transition:background-color 240ms ease-in-out\}/);
});

test('进度只认 emby 会话，秒数有效并保留兼容接口',async()=>{
  const p=page();p.context.embyReportProgress('emby:m1',321.5,false);await flush();
  const m=last(p,'embyProgress');assert.equal(m.itemId,'m1');assert.equal(m.seconds,321.5);assert.equal(m.played,false);
  const before=p.messages.length;p.context.embyReportProgress('other:1',10,false);p.context.embyReportProgress(null,10,false);
  p.context.embyReportProgress('emby:m1',NaN,false);assert.equal(p.messages.length,before);
  assert.equal(p.context.embySessionItem('emby:abc'),'abc');assert.equal(p.context.embySessionItem('abc'),'');
});

test('真实 app.js 操作分派与 embyDetail kind、popLayer 失效均已接线',async()=>{
  const p=page(true,true);profile(p);const l=home(p,{items:[movie]});
  p.click('embyItem:m1');const dl=p.run('layers.at(-1)');assert.equal(dl.kind,'embyDetail');
  reply(p,movie);await settle();p.context.showLayer();assert.match(p.el('#overlay').innerHTML,/Emby 详情/);
  p.click('embyPlay:m1');assert.equal(last(p,'embyPlay').forceTranscode,false);assert.equal(last(p,'embyPlay').aether,true);playReply(p);await settle();
  assert.equal(p.sent[0].origin,'emby');assert.equal(p.sent[0].itemId,'m1');
  const seq=dl.seq;p.context.popLayer();assert.equal(dl.seq>seq,true);assert.equal(p.run('layers.at(-1)')===l,true);
  p.click('embyType:Series');assert.equal(query(last(p).path).get('IncludeItemTypes'),'Series');reply(p,{Items:[]});await settle();
  const source=read('app.js');for(const action of ['embyLibrary','embyMode','embyClear','embyMore','embySeason','embyEpisode',
    'embyMediaRetry','embySeasonsMore','embyEpisodesMore','embySeasonsRetry','embyEpisodesRetry','embySignOutPage'])assert.match(source,new RegExp("case '"+action+"'"));
  assert.match(source,/if\(kind==='embyDetail'\)embyDetailLayer\(l\)/);
  assert.match(source,/case 'embyRange':.*Number\(y\)/);
  assert.match(source,/embyInvalidate\(previous\)/);
});

test('Episode 详情的播放按钮跟随新选集，切季和切回原季不残留其他季选择',async()=>{
  const p=page();profile(p);const l=detail(p,episode(1),{seriesId:'s1',seasonId:'season1',preferredSeasonId:'season1',
    selectedEpisode:episode(1),episodes:{items:[episode(1),episode(2)]},seasons:{items:[{Id:'season1'},{Id:'season2'}]}});
  p.context.embySelectEpisode(l,'e2');p.context.embyDetailLayer(l);
  assert.match(p.el('#overlay').innerHTML,/embyPlay:e2/);
  assert.doesNotMatch(p.el('#overlay').innerHTML,/embyPlay:e1/);
  let job=p.context.embySelectSeason(l,'season2');assert.equal(l.selectedEpisode,null);
  reply(p,{Items:[episode(21,'season2')]});await job;assert.equal(l.selectedEpisode.Id,'e21');
  job=p.context.embySelectSeason(l,'season1');assert.equal(l.selectedEpisode,null);
  reply(p,{Items:[episode(1)]});await job;assert.equal(l.selectedEpisode.Id,'e1');
});

test.after(()=>console.log('EMBY_ASSERTIONS='+assertions));
test('无缩略图集卡回退剧集 backdrop，有缩略图不改',async()=>{
  const p=page();profile(p);
  const row={Id:'205',IndexNumber:205};
  const fallback='https://nas.test/emby/Items/series/Images/Backdrop/0?maxWidth=420';
  const html=await p.run(`embyEpisodeThumb(${JSON.stringify(row)},${JSON.stringify(fallback)})`);
  assert.match(html,/embyEpThumbFallback/);assert.match(html,/Backdrop\/0\?maxWidth=420/);
  const label=await p.run(`embyEpCardMarkup(${JSON.stringify(Object.assign({},row,{ImageTags:{Primary:'p'}}))},false,205,${JSON.stringify(fallback)})`);
  assert.match(label,/<img class="embyEpThumb"/);assert.doesNotMatch(label,/embyEpThumbFallback/);
  await p.close?.();
});

test('详情页正常起播仅按钮反馈，首页、内核切换及兼容重试仍有提示',async()=>{
  for(const mode of ['movie','episode','home','switch','retry']){
    const p=page();profile(p);
    const ep=mode==='episode';
    const l=mode==='home'?home(p,{items:[movie]}):ep?detail(p,series,{episodes:{items:[episode(1)]},selectedEpisode:episode(1)}):detail(p,movie);
    const args=mode==='switch'?[false,true,{resume:0}]:mode==='retry'?[true,false]:[];
    const job=p.context.embyPlay(l,ep?'e1':'m1',...args);
    const count=ep||mode==='movie'?0:1;
    assert.equal(p.context.toasts.length,count,mode);
    playReply(p,{method:mode==='retry'?'Transcode':'Aether'});await job;
    assert.equal(p.context.toasts.length,count*2,mode);assert.equal(p.sent.length,1);
  }
});

test('切季立即清除起播错误，新季加载后不恢复，迟到的失败回包无效',async()=>{
  const p=page(true,true);profile(p);const c=p.context,a=episode(1),b=episode(2,'season2');
  const l=detail(p,series,{seriesId:'s1',seasons:{items:[{Id:'season1'},{Id:'season2'}]},seasonId:'season1',episodes:{items:[a]},selectedEpisode:a});
  const visible=()=>p.el('#overlay').innerHTML.includes('id="embyPlayError"');
  let job=c.embyPlay(l,a.Id);reply(p,'network',last(p,'embyPlay'),false);await job;
  assert.ok(visible());assert.equal(c.toasts.length,0);
  job=c.embySelectSeason(l,'season2');assert.equal(l.playError,null);assert.ok(!visible());
  reply(p,{Items:[b],TotalRecordCount:1});await job;
  assert.equal(l.selectedEpisode.Id,b.Id);assert.ok(!visible());
  job=c.embyPlay(l,b.Id);const req=last(p,'embyPlay');const change=c.embySelectSeason(l,'season1');
  reply(p,'timeout',req,false);await job;reply(p,{Items:[],TotalRecordCount:0});await change;
  assert.equal(l.playError,null);assert.equal(c.toasts.length,0);
});

test('电影超时仅显示行内错误，按钮可重试，兼容重试失败保留提示',async()=>{
  const p=page();profile(p);const c=p.context,l=detail(p,movie),timer=c.setTimeout;
  let fire;c.setTimeout=(fn,t)=>t===105000?(fire=fn,0):timer(fn,t);
  let job=c.embyPlay(l,'m1');fire();await job;
  assert.ok(l.playError.text);assert.equal(c.toasts.length,0);assert.equal(l.playingId,'');
  assert.doesNotMatch(c.embyPlayRow(l,movie),/disabled/);
  job=c.embyPlay(l,'m1',true,false);assert.equal(l.playError,null);
  reply(p,'network',last(p,'embyPlay'),false);await job;assert.equal(c.toasts.at(-1),l.playError.text);
});

test('详情连接状态：断网、恢复待确认、请求超时、重试成功',async()=>{
 const p=page();profile(p);const c=p.context,l=detail(p,movie),card=()=>c.embyServerCard(l);
 const mark=()=>card().match(/<span class="embyServerMark embyRackMark"[^>]*>.*?<\/span>/)[0],initial=mark();
 assert.equal((initial.match(/<rect /g)||[]).length,2);
 assert.match(card(),/待确认/);c.navigator.onLine=false;c.embyNetworkChanged();assert.match(card(),/网络不可用/);
 let job=c.embyPlay(l,'m1');reply(p,'Emby 请求超时，请检查服务器地址与网络',last(p,'embyPlay'),false);await job;
 assert.match(c.embyPlayErrorMarkup(l),/请联网后重试/);assert.match(card(),/网络不可用/);
 c.navigator.onLine=true;c.embyNetworkChanged();assert.match(card(),/待确认/);
 job=c.embyPlay(l,'m1');assert.match(card(),/连接中/);reply(p,'timeout',last(p,'embyPlay'),false);await job;
 assert.match(card(),/连接超时/);assert.equal(mark(),initial);assert.match(c.embyPlayErrorMarkup(l),/服务器响应超时/);
 job=c.embyPlay(l,'m1');playReply(p);await job;assert.match(card(),/已连接/);assert.equal(p.messages.length,3);
});
test('分集超时与登录失效有区别，旧季响应不能覆盖新季',async()=>{
 const p=page();profile(p);const c=p.context,l=detail(p,series,{seriesId:'s1',seasons:{items:[{Id:'a'},{Id:'b'}]}});
 const first=c.embySelectSeason(l,'a'),old=last(p);const second=c.embySelectSeason(l,'b');
 reply(p,'timeout',last(p),false);await second;reply(p,{Items:[]},old);await first;
 assert.match(c.embyServerCard(l),/连接超时/);assert.match(c.embyEpisodeSection(l,null),/分集加载失败.*服务器响应超时.*data-act="embyEpisodesRetry".*>重试<\/button>/);
 const retry=c.embyLoadEpisodes(l);reply(p,'Emby 登录已失效，请重新登录',last(p),false);await retry;assert.match(c.embyServerCard(l),/登录已失效/);
});
test('片源错误不误报掉线，网络切换前的响应不恢复绿标',()=>{
 const p=page();profile(p);const c=p.context,l=detail(p,movie);const older=c.embyLinkRequest();c.embyLinkResult(l,c.embyLinkRequest());
 c.embyLinkResult(l,older,'Emby 请求超时');c.embyLinkResult(l,c.embyLinkRequest(),'无法播放：片源不支持');assert.equal(c.embyLinkState(l),'ok');
 const req=c.embyLinkRequest();c.embyNetworkChanged();c.embyLinkResult(l,req);assert.equal(c.embyLinkState(l),'unknown');
});

test('详情只保留当前请求的一张错误提示，重试季时清除旧详情错误',async()=>{
 const p=page();profile(p);const c=p.context,l=detail(p,series,{seriesId:'s1',seasonId:'season1',error:'Emby 请求超时，请检查服务器地址与网络',seasons:{items:[{Id:'season1'}]}});
 let job=c.embyLoadEpisodes(l);assert.equal(l.error,'');c.embyDetailLayer(l);assert.doesNotMatch(p.el('#overlay').innerHTML,/Emby 请求超时，请检查服务器地址与网络/);
 reply(p,'timeout',last(p),false);await job;
 let html=c.embyEpisodeSection(l,l.selectedEpisode);assert.equal((html.match(/分集加载失败/g)||[]).length,1);assert.doesNotMatch(html,/class="embyNotice">Emby 请求超时/);
 l.error='Emby 请求超时，请检查服务器地址与网络';l.seasons.error='timeout';c.embyDetailLayer(l);html=p.el('#overlay').innerHTML;assert.doesNotMatch(html,/class="embyNotice">Emby 请求超时/);assert.match(html,/服务器响应超时/);
});

test('分集首次失败与翻页失败共用无集数提示，重试不混用并清除错误',async()=>{
 const p=page();profile(p);const c=p.context,l=detail(p,series,{seriesId:'s1',seasonId:'season1',seasons:{items:[{Id:'season1'}]}});
 const section=()=>c.embyEpisodeSection(l,l.selectedEpisode);
 let job=c.embyLoadEpisodes(l);reply(p,'timeout',last(p),false);await job;
 assert.match(section(),/embyEpisodesIssue.*分集加载失败.*embyEpisodesRetry"/);
 job=c.embyLoadEpisodes(l);assert.doesNotMatch(section(),/embyEpisodesIssue/);
 reply(p,{Items:Array.from({length:30},(_,i)=>episode(i+1)),TotalRecordCount:42});await job;
 assert.doesNotMatch(section(),/分集加载失败/);
 job=c.embyJumpRange(l,'episodes',1);assert.match(section(),/pending[^>]*aria-busy="true"/);assert.doesNotMatch(section(),/正在加载…/);reply(p,'Emby 请求超时，请检查服务器地址与网络',last(p),false);await job;
 for(const mode of ['grid','card']){
  l.epViewMode=mode;
  const html=section(),issue=html.slice(html.indexOf('class="embyEpisodesIssue"'));
  assert.match(html,/embyEpisode:e1/);assert.match(issue,/role="alert".*<strong>分集加载失败<.*服务器响应超时.*data-act="embyEpisodesMore".*>重试</);
  assert.doesNotMatch(issue,/31–42|data-act="embyEpisodesRetry"|embyRangeHint/);
  assert.equal((html.match(/分集加载失败/g)||[]).length,1);
 }
 c.navigator.onLine=false;assert.match(section(),/请联网后重试/);c.navigator.onLine=true;
 job=c.embyLoadEpisodes(l,true);assert.equal(query(last(p).path).get('StartIndex'),'30');assert.doesNotMatch(section(),/分集加载失败/);
 reply(p,{Items:Array.from({length:12},(_,i)=>episode(i+31)),TotalRecordCount:42});await job;
 assert.equal(l.episodes.group,1);assert.equal(l.episodes.items.length,42);assert.doesNotMatch(section(),/embyEpisodesIssue/);
 assert.match(c.embyEpisodesIssueMarkup('<b>原因</b>'),/&lt;b&gt;原因/);
 assert.equal(c.embyEpisodeSection({episodes:{error:'timeout'}},null),'');
});

test('普通季名去重，保留独立季名与特别篇',()=>{
 const p=page(),c=p.context,l={item:{Type:'Series',Name:'节目'}};
 assert.equal(c.embySeasonLabel(l,{Name:'节目 第2季',IndexNumber:2}),'第 2 季');
 for(const Name of ['节目 番外篇','节目 特别篇','夏日篇','第3季：特别企划'])assert.equal(c.embySeasonLabel(l,{Name,IndexNumber:3}),Name);
});

test('分集卡同排时长、无数据不占位，音轨去重',()=>{
 const c=page().context;
 const card=c.embyEpCardMarkup({Id:'a',Name:'标题',RunTimeTicks:24000000000},true,2);
 assert.match(card,/<b>第 2 集<\/b><small>40 分钟<\/small><span>标题/);
 assert.doesNotMatch(c.embyEpCardMarkup({Id:'b',Name:'第1集'},false,1),/<small>|未命名|已选/);
 const track=c.embyMediaTrackMarkup({DisplayTitle:'AAC - 默认',IsDefault:true,Language:'und'},'Audio');
 assert.equal(track.split('默认').length,2);assert.doesNotMatch(track,/und/);
});

test('单季完成加载后才去掉菜单，分页和多季保留',()=>{
 const c=page().context,items=[{Id:'a',Name:'第1季',IndexNumber:1}],pick=s=>c.embySeasonPicker({item:{Type:'Series'},seasons:{items,...s},seasonId:'a',seasonMenu:true});
 const single=pick({hasMore:false});assert.match(single,/embySingleSeason/);assert.doesNotMatch(single,/embySeasonBtn|embySeasonPop|data-act/);
 for(const s of [{},{hasMore:true},{hasMore:false,loading:true},{hasMore:false,total:2},{hasMore:false,items:[...items,{Id:'b',Name:'番外'}]}])assert.match(pick(s),/embySeasonBtn/);
});
test('电影与分集保留续播文案，顶部按钮不显示进度',()=>{
 const c=page().context,item={Id:'x',Name:'标题',RunTimeTicks:24000000000,UserData:{PlayedPercentage:25}},ep={...item,Type:'Episode',IndexNumber:1};
 for(const row of [ep,{...item,Type:'Movie'}]){const html=c.embyPlayRow({},row);assert.match(html,/继续播放/);assert.doesNotMatch(html,/embyPlayBar/)}
 assert.match(c.embyEpCardMarkup(ep,true,1),/embyEpProgress.*25.0%/);
 const fold=c.embyEpisodeFold({id:'s'},ep);assert.match(fold,/embyFoldChevron/);assert.doesNotMatch(fold,/已选/);
});

test('本集卡从详情首帧到选集保持一个位置，空集与失败不留下占位',()=>{
 for(const item of [series,{Id:'season1',Type:'Season',ParentId:'s1'}]){
  const p=page(),c=p.context;profile(p);
  const layer=detail(p,item),render=()=>{c.embyDetailLayer(layer);return p.el('#overlay').innerHTML};
  function pending(){
   const h=render();assert.match(h,/embySynopsis.*embyServerCard.*embyEpisodePending/);
   assert.doesNotMatch(h,/embyMovieMedia|embyEpisodeFold/);
   assert.match(h,/<div class="embyFold embyEpisodePending" role="status"[^>]*><span aria-hidden="true"><\/span><\/div>/);
  }
  pending();layer.loading=true;pending();layer.loading=false;layer.seriesId='s1';pending();
  layer.seasons.loading=true;pending();layer.seasons.loading=false;pending();
  layer.seasons.error='读取季失败';assert.doesNotMatch(render(),/embyEpisodePending/);layer.seasons.error='';
  layer.episodes.loading=true;pending();c.embyApplyPage(layer.episodes,{Items:[]},0,false,20);
  assert.doesNotMatch(render(),/embyEpisodePending|embyMovieMedia|embyEpisodeFold/);
  assert.match(render(),/embyEpisodeStatus.*暂无可播放的单集/);
  layer.episodes={items:[],error:'读取分集失败'};assert.doesNotMatch(render(),/embyEpisodePending/);
  assert.match(render(),/embyEpisodeStatus.*请在选集区重试/);
  layer.episodes={items:[],loading:true};pending();
  c.embyApplyPage(layer.episodes,{Items:[episode(1),episode(2)]},0,false,20);
  for(const ep of layer.episodes.items){layer.selectedEpisode=ep;const h=render();assert.match(h,/embySynopsis.*embyServerCard.*embyEpisodeFold.*本集信息.*embyEpisodeSection/);assert.ok(h.includes(ep.Name));assert.doesNotMatch(h,/embyEpisodePending|embyMovieMedia/)}
 }
});

test('电影和已有当前集的入口不借用本集占位',()=>{
 for(const item of [movie,episode(1)]){
  const p=page();profile(p);p.context.embyDetailLayer(detail(p,item,{loading:true,selectedEpisode:item===movie?null:item}));
  const h=p.el('#overlay').innerHTML;assert.doesNotMatch(h,/embyEpisodePending/);assert.match(h,item===movie?/embyMovieMedia/:/embyEpisodeFold/);
 }
});

test('电影简介后合并服务器、规格与双指标，保留演员下方的媒体详情',()=>{
 const p=page(),c=p.context,item={Id:'m',Name:'电影',Type:'Movie',People:[{Type:'Actor',Name:'演员'}]};
 profile(p);const layer=detail(p,item,{item,mediaInfo:{itemId:'m',loading:false,sources:[{Container:'mkv',Size:2975000000,Bitrate:8200000,MediaStreams:[{Type:'Video',Width:3840,Height:2160,Codec:'hevc'},{Type:'Audio',Codec:'aac'}]}]}});
 const server=c.embyServerCard(layer);
 assert.match(server,/embyServerPill.*embySpecs.*MKV.*4K.*HEVC.*AAC.*embyServerMediaRow.*8\.2 Mbps.*embyServerMediaSub.*2\.77 GB/);
 c.embyDetailLayer(layer);const html=p.el('#overlay').innerHTML;
 assert.match(html,/embySynopsis.*embyServerCard.*embyCastSection.*embyMovieMedia.*媒体信息.*embyMediaInfo/);
 assert.equal(html.split('class="embyServerCard"').length,2);
});

test('剧集规格跟随当前集，旧集、无码率和无数据不显示过期值或空分隔线',()=>{
 const p=page(),c=p.context,item={...episode(2),Type:'Episode'};profile(p);
 const info={itemId:item.Id,loading:true},layer={item,selectedEpisode:item,mediaInfo:info},card=()=>c.embyServerCard(layer);
 assert.match(card(),/正在读取媒体信息/);info.loading=false;info.sources=[{Container:'mp4',Size:1048576,MediaStreams:[{Type:'Video',Codec:'h264'}]}];
 assert.match(card(),/MP4.*H\.264.*embyServerMediaRow.*1 MB/);assert.doesNotMatch(card(),/Mbps|embyServerMediaSub/);
 layer.selectedEpisode=episode(3);assert.doesNotMatch(card(),/MP4|embyServerMedia|embySpecs/);
 info.itemId=layer.selectedEpisode.Id;info.sources=[];assert.doesNotMatch(card(),/embyServerMedia|embySpecs/);
});

test('电影保留媒体信息箭头与唯一顶部续播入口',()=>{
 const p=page(),item={Id:'m',Name:'电影',Type:'Movie',UserData:{PlayedPercentage:25}};
 p.context.embyDetailLayer(detail(p,item,{item}));const h=p.el('#overlay').innerHTML;
 assert.match(h,/embyMovieMedia.*embyFoldChevron/);assert.equal(h.split('data-act="embyPlay:m"').length,2);assert.doesNotMatch(h,/embyMoviePreview|embyEpCard|<h2>播放/);
});
test('本集简介缺失或全空白时使用通用提示，不参与正文展开',()=>{
 const c=page().context;
 for(const Overview of [undefined,null,'',' \n\t ']){
  const h=c.embyEpisodeFold({id:'s'},{...episode(1),Overview});
  assert.match(h,/<\/summary><p class="embyEpisodeEmpty">暂无本集简介<\/p>.*embyMediaInfo/);
  assert.doesNotMatch(h,/embyEpisodeCopy|embyReadMore/);
 }
 const h=c.embyEpisodeFold({id:'s'},{...episode(2),Overview:'  第 2 集 <片段>  '});
 assert.match(h,/<p class="copy embyEpisodeCopy">第 2 集 &lt;片段&gt;<\/p>/);
 assert.doesNotMatch(h,/embyEpisodeEmpty|暂无本集简介/);
});
test('本集简介与媒体信息保留，不提供二次跳转',()=>{
 const h=page().context.embyEpisodeFold({id:'s'},{...episode(1),Overview:'正文'});
 assert.match(h,/本集信息.*正文.*embyMediaInfo/);assert.doesNotMatch(h,/embyFoldActions|查看本集详情/);assert.doesNotMatch(read('app.js'),/embyEpisodeDetail/);
});
test('分集横向双卡自适应等宽，排除 Jellyfin',()=>{
 const css=read('tidal.css');assert.ok(css.includes(':not(.jellyfinDetail) .embyEpCards{gap:12px;padding-inline:0'));assert.ok(css.includes('flex:0 0 calc(50% - 6px)'));
});

test('分类：电影库题材、四海报、题材翻页与返回，切换文件夹清空限制',async()=>{
 const p=page(true,true);profile(p);const l=home(p,{home:false,hasMore:true,error:'旧错误'});l.libraries[0].CollectionType='movies';
 p.click('embyMode:genres');let path=last(p).path;
 assert.match(path,/^Genres\?/);assert.equal(query(path).get('ParentId'),'lib1');assert.equal(query(path).get('IncludeItemTypes'),'Movie');
 reply(p,{Items:[{Id:'77',Name:'动作'}]});await settle();path=last(p).path;
 assert.equal(query(path).get('GenreIds'),'77');assert.equal(query(path).get('Limit'),'4');
 reply(p,{Items:[1,2,3,4].map(i=>({...movie,Id:'m'+i}))});await settle();
 const grid=p.context.embyGenreGrid(l);assert.equal((grid.match(/data-emby-image/g)||[]).length,4);assert.match(grid,/动作/);
 assert.equal(l.hasMore,false);p.click('embyGenre:77');assert.equal(query(last(p).path).get('GenreIds'),'77');
 reply(p,{Items:[movie],TotalRecordCount:2});await settle();assert.doesNotMatch(p.el('#overlay').innerHTML,/\[object Object\]/);
 p.click('embyMore');assert.equal(query(last(p).path).get('GenreIds'),'77');reply(p,{Items:[]});await settle();
 p.click('embyUp');assert.equal(l.browseMode,'genres');assert.equal(l.genres[0].posters.length,4);
 p.click('embyMode:folders');assert.equal(query(last(p).path).has('GenreIds'),false);reply(p,{Items:[]});await settle();
});
test('分类：剧集题材异常重试、空结果与切库迟到响应隔离',async()=>{
 const p=page(true,true);profile(p);const l=home(p,{home:false});l.libraries[0].CollectionType='tvshows';
 p.click('embyMode:genres');assert.equal(query(last(p).path).get('IncludeItemTypes'),'Series');reply(p,{});await settle();
 assert.match(p.context.embyGenreGrid(l),/embyRetry/);p.click('embyRetry');reply(p,{Items:[]});await settle();
 assert.match(p.context.embyGenreGrid(l),/暂无类型/);p.click('embyMode:catalog');reply(p,{Items:[]});await settle();
 p.click('embyMode:genres');const stale=last(p);p.click('embyLibrary:lib2');reply(p,{Items:[movie]});reply(p,{Items:[{Id:'1',Name:'旧库'}]},stale);await settle();
 assert.equal(l.browseMode,'catalog');assert.equal(l.genres.length,0);assert.equal(l.items[0].Id,movie.Id);
});
test('分类：十项单选排序按参考顺序，文件名方向切换并保持分页',async()=>{
 const p=page(true,true);profile(p);const l=home(p,{home:false,sortBy:'SortName',sortOrder:'Ascending'});
 const keys=['SortName','DateCreated','PremiereDate','CommunityRating','CriticRating','OfficialRating','PlayCount','DatePlayed','Filename','Runtime'];
 assert.deepEqual([...p.context.embySortMenu(l).matchAll(/data-act="embySort:(\w+)"/g)].map(m=>m[1]),keys);
 for(const key of [...keys,'Filename','Filename']){
  p.click('embySort:'+key);assert.equal(query(last(p).path).get('SortBy'),key);assert.equal(query(last(p).path).get('StartIndex'),'0');
  reply(p,{Items:[movie],TotalRecordCount:3});await settle();const menu=p.context.embySortMenu(l);
  assert.equal((menu.match(/✓/g)||[]).length,1);assert.equal((menu.match(/aria-pressed="true"/g)||[]).length,1);
 }
 assert.match(p.context.embySortMenu(l),/文件名 ↓/);p.click('embyMore');const q=query(last(p).path);
 assert.equal(q.get('SortBy'),'Filename');assert.equal(q.get('SortOrder'),'Descending');assert.equal(q.get('StartIndex'),'1');reply(p,{Items:[]});await settle();
});

// 排序偏好与首页联动：使用独立页面模拟进程重建，检查真实桥接请求及返回后的分区数据。
function sortPage187(store){
 const p=page(true,true);profile(p);
 p.context.localStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
 const h=home(p,{home:true,parent:'',libraryId:''});
 const loaded=p.context.embyLoadHomeShelves(h),req=homeRequests(p);
 reply(p,{Items:[]},req.resume);reply(p,{Items:[series]},req.recent);
 reply(p,{Items:[movie]},req.library('lib1'));reply(p,{Items:[series]},req.library('lib2'));
 return {p,h,loaded,req};
}
function sortCheck187(message,by,order='Descending'){
 const q=query(message.path);assert.equal(q.get('SortBy'),by);assert.equal(q.get('SortOrder'),order);
}
test('分库排序：发行日期首屏回填、重启恢复、方向与账号隔离',async()=>{
 const store=new Map(),{p,h,loaded}=sortPage187(store);await loaded;
 const sibling=h.homeShelves[1];p.click('embyLibrary:lib1');reply(p,{Items:[movie]});await settle();
 p.click('embySort:Runtime');reply(p,{Items:[movie]});await settle();
 p.click('embySort:PremiereDate');sortCheck187(last(p),'PremiereDate');
 const rows=Array.from({length:15},(_,i)=>({...movie,Id:'sorted'+i,Name:'影片'+i}));
 reply(p,{Items:rows,TotalRecordCount:83});await settle();
 const before=last(p);p.run('embyBack(layers.at(-1))');await settle();
 assert.equal(last(p),before);assert.equal(h.homeShelves[1],sibling);
 assert.deepEqual(plain(h.homeShelves[0].items),rows.slice(0,12));assert.equal(h.homeShelves[0].total,83);
 assert.equal(h.recentItems[0].Id,series.Id);assert.equal(p.context.embyFindItem(h,'sorted0').Id,'sorted0');
 assert.match(p.el('#overlay').innerHTML,/影片0/);
 const next=sortPage187(store);await next.loaded;
 sortCheck187(next.req.library('lib1'),'PremiereDate');sortCheck187(next.req.library('lib2'),'DateCreated');sortCheck187(next.req.recent,'DateCreated');
 const r=next.p;r.click('embyLibrary:lib1');sortCheck187(last(r),'PremiereDate');reply(r,{Items:rows});await settle();
 assert.match(r.context.embySortMenu(r.run('layers.at(-1)')),/发行日期 ↓/);
 r.click('embySort:PremiereDate');sortCheck187(last(r),'PremiereDate','Ascending');reply(r,{Items:[]});await settle();
 const reboot=sortPage187(store);await reboot.loaded;sortCheck187(reboot.req.library('lib1'),'PremiereDate','Ascending');
 profile(reboot.p,{userId:'other'});assert.equal(reboot.p.context.embySavedSort('lib1'),null);
 profile(reboot.p,{base:'https://other.test'});assert.equal(reboot.p.context.embySavedSort('lib1'),null);
});
test('分库排序：快速切换后立即返回，仅补取一次，旧请求不覆盖',async()=>{
 const {p,h,loaded}=sortPage187(new Map());await loaded;
 p.click('embyLibrary:lib1');reply(p,{Items:[movie]});await settle();
 p.click('embySort:PremiereDate');const stale=last(p);p.click('embySort:CommunityRating');const pending=last(p);
 const start=p.messages.length;p.run('embyBack(layers.at(-1))');await settle();p.context.embyHomeLayer(h);
 const gets=p.messages.slice(start).filter(m=>m.kind==='embyGet');assert.equal(gets.length,1);
 sortCheck187(gets[0],'CommunityRating');assert.equal(query(gets[0].path).get('ParentId'),'lib1');
 reply(p,{Items:[{...movie,Id:'fresh'}]},gets[0]);await settle();reply(p,{Items:[movie]},pending);reply(p,{Items:[series]},stale);await settle();
 assert.equal(h.homeShelves[0].items[0].Id,'fresh');assert.equal(p.context.embyHomeMemoryRead().homeShelves[0].items[0].Id,'fresh');
});
test('分库排序：筛选结果不污染首页，补取无筛选的全库首屏',async()=>{
 const {p,h,loaded}=sortPage187(new Map());await loaded;
 p.click('embyLibrary:lib1');reply(p,{Items:[movie]});await settle();
 p.run("layers.at(-1).keyword='示例'");p.click('embySort:Runtime');const filtered=last(p);reply(p,{Items:[series]});await settle();
 p.run('embyBack(layers.at(-1))');await settle();const req=last(p);assert.notEqual(req,filtered);sortCheck187(req,'Runtime');
 assert.equal(query(req.path).has('SearchTerm'),false);reply(p,{Items:[movie]});await settle();assert.equal(h.homeShelves[0].items[0].Id,movie.Id);
});

// 服务端首次排序经 /Views 真实入口，模拟桥接响应，不使用外部账号。
function fail(p,error,message){reply(p,error,message,false)}
async function prefStart188(){
 const p=page(true,true);profile(p);const h=home(p,{home:true,parent:'',libraryId:''});
 const job=p.context.embyLoadViews(h);assert.equal(last(p).path,'Users/u1/Views');
 reply(p,{Items:[{Id:'lib1',Name:'电影库',CollectionType:'movies'},{Id:'lib2',Name:'剧集库',CollectionType:'tvshows'}]});await settle();
 const prefs=p.messages.find(m=>m.path==='UserSettings/u1');assert.ok(prefs);
 const first=homeRequests(p);assert.equal(first.requests.length,0);sortCheck187(first.recent,'DateCreated');
 reply(p,{Items:[]},first.resume);reply(p,{Items:[movie]},first.recent);await settle();
 assert.equal(h.recentItems[0].Id,movie.Id);return {p,h,prefs,job};
}
async function prefFinish188({p,job}){
 await settle();const r=homeRequests(p);assert.equal(r.requests.length,2);
 reply(p,{Items:[movie]},r.library('lib1'));reply(p,{Items:[series]},r.library('lib2'));await job;return r;
}
test('Emby 初始排序：新接口独立解析电影、剧集复合键，列表与首页、分页一致',async()=>{
 const env=await prefStart188(),{p,prefs,h}=env;
 const release='ProductionYear,PremiereDate,SortName';
 reply(p,{'lib1-1-videos-sortby':release,'lib1-1-videos-sortorder':'Descending','lib2-1-series-sortby':'CommunityRating,SortName','lib2-1-series-sortorder':'Ascending'},prefs);
 const r=await prefFinish188(env);sortCheck187(r.library('lib1'),release);sortCheck187(r.library('lib2'),'CommunityRating,SortName','Ascending');
 assert.equal(p.context.embyReadInitialSorts(h.libraries),null);assert.equal(p.context.embySavedSort('lib1'),null);
 p.click('embyLibrary:lib1');sortCheck187(last(p),release);reply(p,{Items:[movie],TotalRecordCount:3});await settle();
 assert.match(p.context.embySortMenu(p.run('layers.at(-1)')),/发行日期 ↓/);selected189(p,'PremiereDate');
 p.click('embyMore');sortCheck187(last(p),release);reply(p,{Items:[]});await settle();
 p.click('embySort:PremiereDate');sortCheck187(last(p),'PremiereDate','Ascending');reply(p,{Items:[]});await settle();
 assert.equal(p.context.embyBrowseSort('lib1').sortOrder,'Ascending');
});
test('Emby 初始排序：旧服务端 CustomPrefs 回退，用户中途手选优先',async()=>{
 const env=await prefStart188(),{p,prefs}=env;fail(p,'http_404',prefs);await settle();
 const old=last(p);assert.equal(old.path,'DisplayPreferences/usersettings?userId=u1&client=emby');
 p.click('embyLibrary:lib1');assert.equal(homeRequests(p).requests.length,0);
 p.click('embySort:Runtime');sortCheck187(last(p),'Runtime');
 reply(p,{CustomPrefs:{'lib1-1-videos-sortby':'SortName','lib1-1-videos-sortorder':'Ascending','lib2-1-series-sortby':'DateCreated','lib2-1-series-sortorder':'Ascending'}},old);
 const r=await prefFinish188(env);sortCheck187(r.library('lib1'),'Runtime');sortCheck187(r.library('lib2'),'DateCreated','Ascending');
});
test('Emby 初始排序：偏好缺失、非法及读取失败使用明确的分库默认排序',async()=>{
 for(const mode of ['empty','bad','failed','timeout']){
  const env=await prefStart188(),{p,prefs}=env;
  if(mode==='failed'){fail(p,'http_404',prefs);await settle();fail(p,'http_500',last(p))}
  else if(mode==='timeout')fail(p,'timeout',prefs);
  else reply(p,mode==='empty'?{}:{'lib1-1-videos-sortby':'Random','lib1-1-videos-sortorder':'Ascending','lib2-1-series-sortby':'PremiereDate','lib2-1-series-sortorder':'wrong'},prefs);
  const r=await prefFinish188(env);
  for(const [id,by] of [['lib1','PremiereDate'],['lib2','DateCreated']]){
   sortCheck187(r.library(id),by);
   p.click('embyLibrary:'+id);sortCheck187(last(p),by);
   reply(p,{Items:[movie],TotalRecordCount:3});await settle();selected189(p,by);
   p.click('embyMore');sortCheck187(last(p),by);reply(p,{Items:[]});await settle();
   p.click('back');
  }
  p.click('embyLibrary:lib1');reply(p,{Items:[movie]});await settle();
  p.click('embySort:SortName');sortCheck187(last(p),'SortName','Ascending');reply(p,{Items:[]});await settle();
 }
});
test('Emby 双层转场：进场、撤销、完成、迟到回调与跨账号隔离',()=>{
 const p=page(true,true);profile(p);home(p,{home:true});
 const host=p.el('#overlay'),sheet=[],bg=[],css={};host.clientWidth=390;
 host.style.setProperty=(name,v)=>css[name]=v;
 host.style.removeProperty=name=>delete css[name];
 const animate=log=>(frames,options)=>{
  const a={frames,options,cancel(){this.canceled=true}};log.push(a);return a;
 };
 host.animate=animate(sheet);host.replaceChildren=node=>host.firstElementChild=node;
 const under={style:{},animate:animate(bg),remove(){this.removed=true}};
 const parent=p.run('layers.at(-1)'),layer={kind:'embyDetail'},node={};
 Object.assign(p.context,{__under:under,__page:node,__detail:layer});
 p.run(`showLayer();layers.push(__detail);embyDetailFrame={parent:layers.at(-2),layer:__detail,auth:embyAuthSeq,
  owner:embyHomeMemoryKey(),animations:[],token:0,x:1,under:__under,page:__page,scroll:0,rails:[]}`);
 p.run(`embyDetailSettle(embyDetailFrame,'entering',0,560)`);
 assert.equal(sheet.length,1);assert.equal(sheet[0].frames[0].transform,'translate3d(100%,0,0)');
 assert.equal(bg[0].options,sheet[0].options);sheet[0].onfinish();
 assert.equal(under.removed,undefined);assert.equal(p.run('embyDetailFrame.phase'),'');
 const touch=(name,x)=>{const t={clientX:x,clientY:90};host.events['touch'+name]({target:host,touches:[t],changedTouches:[t]})};
 touch('start',5);touch('move',200);assert.equal(css['--emby-sheet-x'],'50%');
 touch('cancel',200);assert.equal(p.run('embyDetailFrame.phase'),'canceling');
 const late=sheet[1].onfinish;late();assert.equal(p.run('layers.at(-1)'),layer);
 touch('start',5);touch('move',200);touch('end',200);
 assert.equal(p.run('embyDetailFrame.phase'),'leaving');assert.equal(p.run('layers.at(-1)'),layer);
 assert.equal(sheet[2].frames[0].transform,'translate3d(50%,0,0)');
 assert.equal(sheet[2].frames[1].transform,'translate3d(100%,0,0)');
 late();p.run('popLayer()');assert.equal(sheet.length,3);assert.equal(p.run('layers.at(-1)'),layer);
 const done=sheet[2].onfinish;done();done();assert.equal(p.run('layers.at(-1)'),parent);
 assert.equal(under.removed,true);assert.equal(host.firstElementChild,node);assert.equal(p.run('embyDetailFrame'),null);
 assert.equal(p.run('!!embyDetailOwned({owner:embyHomeMemoryKey(),auth:embyAuthSeq-1,parent:layers.at(-1)})'),false);
});
test('Emby 原位展开：海报尺寸、偏移、圆角和正文透明度同步且可逆',()=>{
 const p=page(true,true),geo=p.run('embyZoomGeometry'),measure=p.run('embyZoomRect');
 for(const [width,height] of [[320,568],[390,844],[440,950]]){
  const anchor={getBoundingClientRect:()=>({left:117,top:235,width:102,height:153})};
  const rect=measure(anchor,width,height),card=geo(rect,11,1),full=geo(rect,11,0);
  assert.deepEqual([card.move,card.w,card.h,card.r,card.surface,card.copy],['translate3d(117px,235px,0)',102,153,11,0,0]);
  assert.deepEqual([full.move,full.w,full.h,full.r,full.surface,full.copy],['translate3d(0px,0px,0)',width,height,0,1,1]);
  let last=card;
  for(let i=1;i<=50;i++){
   const g=geo(rect,11,1-i/50);
   assert.ok(g.w>last.w&&g.h>last.h&&g.r>=0&&g.r<=25);
   assert.ok(g.copy>=last.copy&&g.surface>=last.surface&&g.blur>=last.blur);
   assert.ok(Math.abs(g.sx*width-g.w)<.001&&Math.abs(g.sy*height-g.h)<.001);
   last=g;
  }
  assert.equal(measure({getBoundingClientRect:()=>({left:width,top:80,width:90,height:135})},width,height),null);
 }
});
test('Emby 同片多卡：只从点中的海报展开，缺图和减弱动态不借其他卡片',()=>{
 const p=page(true,true);profile(p);
 const c=p.context,host=p.el('#overlay');host.clientWidth=390;host.clientHeight=844;
 c.getComputedStyle=()=>({borderTopLeftRadius:'12px',objectPosition:'50% 50%'});
 c.document.createElement=()=>({style:{},setAttribute(){},append(){},cloneNode(){return {style:{}}}});
 const card=(left,kind,width)=>{
  const img={dataset:{kind},naturalWidth:width,complete:true,src:kind,cloneNode(){return {}}};
  const anchor={getBoundingClientRect:()=>({left,top:283,width:92,height:138})};
  return {img,dataset:{act:'embyItem:one'},matches:()=>false,querySelector:s=>s==='.poster'?anchor:s.includes('img')?img:null};
 };
 const hero=card(1,'Backdrop',1240),tapped=card(154,'Primary',240);
 const lib={matches:()=>true,__detailOwner:p.run('embyHomeMemoryKey()'),contains:b=>b===tapped||b===hero,querySelectorAll:()=>[hero,tapped]};
 host.querySelector=()=>lib;
 let zoom;c.embyDetailCapture=(_p,_l,_page,z)=>{zoom=z;return true};
 const enter=()=>p.run('embyDetailEntry')({kind:'embyHome'},{Id:'one'},{},tapped);
 enter();assert.equal(zoom.button,tapped);assert.equal(zoom.rect.left,154);assert.equal(zoom.poster.src,'Primary');
 tapped.img.complete=false;enter();assert.equal(zoom,null);
 tapped.img.complete=true;c.matchMedia=()=>({matches:true});enter();assert.equal(zoom,null);
});
test('Emby 顶部大图进场：保留同一个已解码节点与遮罩，不切回预览或更清晰的小卡',()=>{
 const p=page(true,true);profile(p);
 const c=p.context,host=p.el('#overlay');host.clientWidth=390;host.clientHeight=844;
 const mask='linear-gradient(black 60%,transparent 90%)',shade='linear-gradient(black,transparent)';
 const heroArt={dataset:{kind:'Primary'},complete:true,naturalWidth:390,src:'home-original',currentSrc:'home-visible',cloneNode(){return {...this}}};
 const alternate={...heroArt,src:'shelf-sharper',currentSrc:'',naturalWidth:1280};
 const style=()=>({setProperty(k,v){this[k]=v}});
 c.document.createElement=()=>({style:style(),setAttribute(){},append(...nodes){this.nodes=nodes},cloneNode(){return {style:style()}}});
 const card=(focus,img)=>({dataset:{act:'embyItem:one'},matches:s=>focus&&s==='.embyFocusSlide',
  getBoundingClientRect:()=>({left:0,top:0,width:390,height:585}),querySelector:s=>s.includes('img')?img:null});
 const hero=card(true,heroArt),tile=card(false,alternate),section={};hero.closest=()=>section;
 c.getComputedStyle=(node,pseudo)=>pseudo?{backgroundImage:shade,maskImage:shade,opacity:'1'}:
  {objectPosition:'50% 0%',maskImage:node===heroArt?mask:'none',borderTopLeftRadius:'0px'};
 const lib={matches:()=>true,__detailOwner:p.run('embyHomeMemoryKey()'),contains:b=>b===hero||b===tile,querySelectorAll:()=>[hero,tile]};
 host.querySelector=()=>lib;host.style=style();
 let zoom;c.embyDetailCapture=(_p,_l,_page,z)=>{zoom=z;return true};
 const entry=p.run('embyDetailEntry'),place=p.run('embyZoomPlace');
 const detail={},parent={kind:'embyHome',previewOwner:lib.__detailOwner,previewItem:{Id:'one'}};
 const preview={...heroArt,src:'preview',currentSrc:'preview'};
 hero.matches=s=>s==='.embyFocusSlide'||s==='.embyFocusSlide.hasFocusArt';
 hero.querySelector=s=>s==='.embyPreview.ready'?{querySelector:()=>preview}:s.includes('img')?heroArt:null;
 entry(parent,{Id:'one'},detail,hero);
 assert.equal(zoom.focus,true);assert.equal(zoom.poster,heroArt);assert.equal(zoom.art,section);
 assert.equal(detail.entryArt.src,'home-visible');assert.equal(zoom.mist,undefined);
 assert.equal(c.getComputedStyle(zoom.poster).maskImage,mask);
 assert.equal(c.getComputedStyle(zoom.button,'::before').backgroundImage,shade);
 assert.match(read('app.js'),/zoom\.button\.classList\.add\('embyArtRetained'\)/);
 assert.doesNotMatch(read('look.css'),/embyZoomFocus|--zoom-focus-height/);
 entry({kind:'embyHome'},{Id:'one'},{},tile);
 assert.equal(zoom.focus,false);assert.equal(zoom.art.nodes.length,2);
 place({zoom,x:.5,under:{style:{}}});assert.ok(zoom.mist.style.opacity>0);
 assert.equal(zoom.art.style['--zoom-focus-height'],undefined);
});
test('Emby V5：480ms 同一进度可逆，圆角先收后展，简介和列表相接，片名唯一交接',()=>{
 const p=page(true,true),pose=p.run('embyFocusPose'),at=t=>pose(1-t/480);
 const start=at(0),end=at(480);
 assert.deepEqual([start.scale,start.lift,start.tags,start.home,start.primary,start.extra],[1,0,1,1,0,0]);
 assert.deepEqual([end.scale,end.lift,end.title,end.primary,end.intro,end.extra,end.back],[1.2,0,1,1,1,1,1]);
 assert.ok(at(95).lift>.999);assert.equal(at(330).lift,0);assert.equal(at(330).scale,1.2);
 assert.ok(at(112).tags<1e-6&&at(112).primary<1e-6);assert.ok(at(160).intro>0&&at(300).handoff<1);
 assert.ok(at(329).title===0&&at(330).title===1);
 const frames=Array.from({length:481},(_,i)=>at(i));
 for(let i=480;i>0;i--){
  const m=frames[i];assert.deepEqual(at(i),m);
  assert.ok(m.scale>=frames[i-1].scale&&m.primary>=frames[i-1].primary&&m.tags<=frames[i-1].tags);
  assert.ok(m.lift>=0&&m.lift<=1&&(m.title===0||m.title===1));
 }
});
test('Emby 顶部换片：首图就绪即固定；拖动、反向与落位复用同一层，清理隔离并尊重减弱动态',()=>{
 const p=page(),c=p.context,layer={focusIndex:0},host=p.el('#overlay');c.layers=[layer];p.run('layers=window.layers');
 const q=new Map();let n=0,view;
 c.requestAnimationFrame=fn=>(q.set(++n,fn),n);c.cancelAnimationFrame=id=>q.delete(id);
 const tick=t=>{const f=[...q.values()];q.clear();f.forEach(fn=>fn(t))};
 c.document.createElement=()=>{
  const a={setAttribute(){},remove(){this.removed=true}},ctx={globalAlpha:1,fillRect(){},drawImage(img){a.v=img.v*this.globalAlpha+(a.v||0)*(1-this.globalAlpha)}};
  a.getContext=()=>ctx;return a;
 };
 const rail={clientHeight:585,clientWidth:390,isConnected:true,classList:{add(){},remove(){}},querySelector:()=>null,before:v=>view=v,
  children:[0,1].map(v=>({classList:{contains:k=>k==='hasFocusArt',add(){}},querySelector:()=>({naturalWidth:300,naturalHeight:450,complete:true,v})}))};
 host.contains=()=>true;
 const reset=p.run('embyFocusReset');
 // First contact must pin the *current* image before the first scroll event.
 const events={};rail.style={};rail.addEventListener=(key,fn)=>events[key]=fn;
 rail.children.push({...rail.children[0]});
 let strip;
 rail.after=node=>{strip=node;node.append=copy=>copy.parentElement=node};
 const copies=rail.children.map(slide=>{
  const art=slide.querySelector('.embyFocusArt'),copy={style:{},parentElement:slide};
  slide.style={};slide.append=node=>node.parentElement=slide;
  slide.querySelector=sel=>sel==='.embyFocusArt'?art:sel===':scope > .embyFocusCopy'?copy:null;
  return copy;
 });
 const offset=i=>parseFloat(copies[i].style.transform.slice('translateX('.length));
 host.querySelector=s=>s==='.embyFocusRail'?rail:null;host.querySelectorAll=()=>[];
 p.context.embyFocusBind(layer);
 const pinned=view;
 assert.equal(pinned.v,0);assert.equal(p.run('embyFocusBlend').view,pinned);
 // Replay the first compositor movement before touch/scroll reaches JS.
 rail.scrollLeft+=47;assert.equal(view,pinned);assert.equal(view.v,0);
 assert.ok(copies.every(copy=>copy.parentElement===strip));assert.equal(offset(0),0);
 events.scroll();assert.ok(Math.abs(view.v-47/390)<.0001);assert.ok(Math.abs(offset(0)+47)<.001);
 rail.scrollLeft=390;events.scroll();
 for(const release of ['touchend','touchcancel']){
  events.touchstart();assert.equal(view.v,0);assert.equal(rail.scrollLeft,390);
  const mounted=view;events.scroll();assert.equal(view,mounted);assert.ok(!view.removed);
  events[release]({touches:[]});assert.equal(view.removed,undefined);assert.equal(p.run('embyFocusBlend').view,pinned);
  events.scrollend();assert.equal(q.size,0);
 }
 const drag=px=>{rail.scrollLeft=390+px;events.scroll()};
 events.touchstart();
 for(const px of [1,87,194,195,196,320,100,0,220]){
  drag(px);const want=px/390;
  assert.ok(Math.abs(view.v-want)<.0001);assert.equal(q.size,0);
  assert.ok(Math.abs(offset(0)+390*view.v)<.001);assert.ok(Math.abs(offset(1)-390*(1-view.v))<.001);
  tick(400);assert.ok(Math.abs(view.v-want)<.0001);
  assert.equal(layer.focusIndex,Math.round(want));
 }
 events.touchend({touches:[]});drag(389);assert.equal(view.removed,undefined);
 events.scrollend();assert.equal(rail.scrollLeft,390);assert.equal(view.v,1);
 tick(416);assert.equal(view.removed,undefined);
 // Interrupt an armed handoff. No stale callback may drop the new swipe.
 events.touchstart();drag(-195);tick(432);assert.equal(view.v,.5);assert.equal(view.removed,undefined);
 assert.equal(offset(0),-195);assert.equal(offset(1),195);
 drag(-388);events.scrollend();assert.equal(rail.scrollLeft,2);assert.equal(view.removed,undefined);
 events.touchend({touches:[]});events.scrollend();assert.equal(rail.scrollLeft,390);assert.equal(view.v,0);
 tick(448);tick(464);assert.equal(view,pinned);assert.equal(view.removed,undefined);assert.equal(q.size,0);
 events.touchstart();drag(390);events.touchend({touches:[]});events.scrollend();reset({});assert.equal(view,pinned);assert.equal(view.removed,undefined);
 reset(layer);assert.equal(q.size,0);assert.equal(view.removed,true);assert.equal(view.width,0);assert.equal(p.run('embyFocusBlend'),null);
 assert.equal(strip.removed,true);
 assert.ok(copies.every((copy,i)=>copy.parentElement===rail.children[i]&&copy.style.transform===''));
 c.matchMedia=()=>({matches:true});events.touchstart();drag(180);events.touchcancel({touches:[]});events.scrollend();assert.equal(p.run('embyFocusBlend'),null);
});
test('Emby 电影与剧集详情统一右滑，已解码海报透明度显影',()=>{
  const source=read('emby.js'),app=read('app.js'),look=read('look.css'),tidal=read('tidal.css');
  assert.match(source,/\.embyStreamPage,\.embyCatalog/);
  assert.match(source,/page\.__embySearchLayer!==parent\|\|!embySearchOwned\(parent\)/);
  assert.match(app,/under\.inert=true/);assert.match(app,/under\.setAttribute\('aria-hidden','true'\)/);
  assert.match(source,/let still=null;/);assert.match(source,/still=source\.cloneNode\(\)/);
  assert.doesNotMatch(source,/source\.replaceWith\(source\.cloneNode/);
  assert.match(app,/popup\.before\(under\);under\.append\(page\)/);
  assert.match(app,/requestAnimationFrame\(\(\)=>\{f\.raf=requestAnimationFrame\(start\)/);
  assert.match(look,/embyDetailSheet\{transform:translate3d/);
  assert.doesNotMatch(look,/embyDetailArrive|embyLibraryExit/);
  assert.match(look,/@media\(prefers-reduced-motion:no-preference\)/);
  assert.match(tidal,/embyDetailHD\.ready\{animation:embyHDResolve \.74s/);
  assert.match(tidal,/\.embyHeroMedia \.embyDetailStill:not\(\.embyFocusStill\)\+img\.embyDetailHD\.ready\{animation:none\}/);
  assert.match(tidal,/transition:opacity \.74s ease-out/);
});
test('Emby 初始排序：全部手选时跳过请求，账号切换丢弃迟到响应',async()=>{
 const p=page(true,true);profile(p);const views=[{Id:'lib1'}];
 p.context.embySaveSort({libraryId:'lib1',sortBy:'Runtime',sortOrder:'Ascending'});
 assert.equal(p.context.embyReadInitialSorts(views),null);
 profile(p,{userId:'u2'});const req=p.context.embyReadInitialSorts(views);assert.equal(last(p).path,'UserSettings/u2');
 profile(p,{userId:'u3'});reply(p,{'lib1-1-videos-sortby':'Runtime','lib1-1-videos-sortorder':'Descending'});await req;
 assert.equal(p.context.embyBrowseSort('lib1',views).sortBy,'DateCreated');profile(p,{userId:'u2'});assert.equal(p.context.embyBrowseSort('lib1',views).sortBy,'DateCreated');
});

function selected189(p,key){
 const html=p.context.embySortMenu(p.run('layers.at(-1)'));
 assert.equal((html.match(/✓/g)||[]).length,1);
 assert.equal((html.match(/aria-pressed="true"/g)||[]).length,1);
 assert.ok(html.includes('data-act="embySort:'+key+'"'));
 const btn=html.split('data-act="embySort:'+key+'"')[1].split('</button>')[0];
 assert.match(btn,/aria-pressed="true"[^>]*><span[^>]*>✓/);
 assert.doesNotMatch(html,/data-act="embySort:server"|服务器默认/);
}

const searchGets=p=>p.messages.filter(msg=>msg.kind==='embyGet'&&query(msg.path).has('SearchTerm'));
test('继续观看骨架预留片名和进度行，其他分区不增加占位或点击目标',()=>{
 const p=page(true,true);
 const html=p.context.embyHomeLoadingShelf('继续观看','resume',3);
 assert.equal((html.match(/class="embyHomeTile"/g)||[]).length,3);
 assert.equal((html.match(/<strong><\/strong><small><\/small>/g)||[]).length,3);
 assert.match(html,/aria-hidden="true"/);
 assert.doesNotMatch(html,/data-act|<button/);
 for(const kind of ['views','recent','library'])assert.doesNotMatch(p.context.embyHomeLoadingShelf('',kind),/embyHomeTile|<small/);
});

function searchFixture(){
 const p=page(true,true);profile(p);const parent=home(p,{home:true,libraryId:'',parent:'',recentItems:[movie,series]});
 const storage=new Map(),timers=new Map();let sequence=0;
 p.context.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const {setTimeout,clearTimeout,document}=p.context;
 p.context.setTimeout=(fn,ms)=>{if(ms!==420)return setTimeout(fn,ms);const id=++sequence;timers.set(id,fn);return id};
 p.context.clearTimeout=id=>{if(typeof id==='number')timers.delete(id);else clearTimeout(id)};
 const flush=()=>{for(const [id,fn] of timers){timers.delete(id);fn()}};
 const input=()=>document.querySelector('#embyGlobalSearch');
 const type=value=>{input().value=value;input().oninput({isComposing:false})};
 const submit=()=>document.querySelector('#embyGlobalSearchForm').onsubmit({preventDefault(){}});
 const body=()=>document.querySelector('#embyGlobalBody').innerHTML;
 const footer=()=>document.querySelector('.embySearchFooter').innerHTML;
 const host=p.el('#overlay');p.run('showLayer()');host.scrollTop=267;
 p.click('embyOpenSearch');return {p,document,parent,storage,timers,flush,input,type,submit,body,footer,host};
}

test('全部搜索：四张起按分组切换三列，保留横滑位置且换词重置',async()=>{
 const {p,host,type,flush,body}=searchFixture();type('凡人');flush();
 const Items=[movie,movie,movie,series,series,series,series].map((row,i)=>({...row,Id:'row'+i}));
 reply(p,{Items,TotalRecordCount:7});await settle();
 assert.match(body(),/embySearchLayout:Series/);assert.doesNotMatch(body(),/embySearchLayout:Movie/);
 const layer=p.run('layers.at(-1)'),before=p.messages.length;
 const rail=host.querySelector('[data-search-rail="Series"]'),button=p.el('gridButton');
 const classes=new Set(['embySearchRail']);let pressed;
 button.setAttribute=(k,v)=>{if(k==='aria-pressed')pressed=v};
 Object.assign(rail,{dataset:{searchRail:'Series'},children:Items.slice(3),scrollLeft:91,
  parentElement:{querySelector:()=>button},classList:{toggle:(k,on)=>on?classes.add(k):classes.delete(k)}});
 p.click('embySearchLayout:Series');
 assert.equal(pressed,'true');assert.deepEqual([...classes],['embySearchGrid']);
 assert.equal(layer.searchRails.Series,91);assert.equal(rail.scrollLeft,0);
 p.click('embySearchLayout:Series');
 assert.equal(pressed,'false');assert.deepEqual([...classes],['embySearchRail']);
 assert.equal(rail.scrollLeft,91);assert.equal(p.messages.length,before);
 p.click('embySearchLayout:Series');p.click('embySearchFilter:Series');
 assert.doesNotMatch(body(),/embySearchLayout/);assert.match(body(),/embySearchGrid/);
 p.click('embySearchFilter:all');assert.equal(layer.searchGrids.has('Series'),true);
 type('新词');assert.equal(layer.searchGrids.size,0);assert.equal(layer.searchRails.Series,undefined);
});

test('首页独立搜索首次聚焦，不读全库；取消恢复首页，分类和全部媒体仍不自动聚焦',async()=>{
 const {p,document,parent,input,host}=searchFixture();
 assert.match(host.innerHTML,/embySearchBack[^]*<form id="embyGlobalSearchForm"/);assert.doesNotMatch(host.innerHTML,/embySearchCancel/);assert.match(host.innerHTML,/搜索全部媒体库/);assert.match(document.querySelector('#embyGlobalBody').innerHTML,/暂无搜索记录/);assert.doesNotMatch(host.innerHTML,/embyBrowseTools/);
 assert.equal(input().focusCount,1);assert.equal(p.messages.length,0);
 p.click('embyGlobalCancel');assert.equal(p.run('layers.at(-1)'),parent);assert.equal(host.scrollTop,267);
 assert.equal(document.activeElement,null);assert.match(host.innerHTML,/embyStreamPage/);
 for(const action of ['embyLibrary:lib1','embyOpenAll']){
  p.click(action);assert.match(host.innerHTML,/data-browse-panel="search"[^>]*hidden/);
  assert.doesNotMatch(host.innerHTML,/embyGlobalSearchForm/);assert.equal(document.activeElement,null);
  reply(p,{Items:[]});await settle();p.click('back');
 }
});

test('全局搜索保护 IME 与 caret，420ms 防抖，提交立即，过期或清空不回填',async()=>{
 const {p,document,flush,timers,input,type,submit,body}=searchFixture();const field=input();
 field.emit('compositionstart');type('zhong');submit();flush();assert.equal(searchGets(p).length,0);
 field.value='中文';field.emit('compositionend');assert.equal(searchGets(p).length,0);assert.equal(timers.size,1);
 field.selectionStart=field.selectionEnd=1;flush();
 assert.equal(query(searchGets(p).at(-1).path).get('SearchTerm'),'中文');assert.match(body(),/正在搜索/);
 assert.equal(document.activeElement,field);assert.equal(input(),field);
 reply(p,{Items:[movie]});await settle();assert.match(body(),/embyItem:m1/);
 assert.equal(input(),field);assert.equal(document.activeElement,field);assert.equal(field.selectionEnd,1);
 type('old');flush();const stale=searchGets(p).at(-1);
 type('新 & 词');reply(p,{Items:[movie]},stale);await settle();assert.doesNotMatch(body(),/embyItem:m1/);
 submit();assert.equal(timers.size,0);
 const fresh=searchGets(p).at(-1);assert.equal(query(fresh.path).get('SearchTerm'),'新 & 词');assert.equal(document.activeElement,null);
 p.click('embyGlobalClear');assert.equal(field.value,'');assert.equal(document.activeElement,field);
 reply(p,{Items:[series]},fresh);await settle();assert.match(body(),/最近搜索/);assert.doesNotMatch(body(),/embyItem:s1/);
 type('cancel me');const count=searchGets(p).length;p.click('embyGlobalCancel');flush();assert.equal(searchGets(p).length,count);
});

test('全局搜索分区与筛选、分页错误重试、详情返回及首屏错误和无结果',async()=>{
 const {p,document,type,submit,input,body,footer,host}=searchFixture();type('电影');submit();
 const q=query(searchGets(p).at(-1).path);
 assert.equal(q.get('IncludeItemTypes'),'Movie,Series');assert.equal(q.get('Recursive'),'true');assert.equal(q.get('Limit'),'60');assert.equal(q.get('ParentId'),null);
 reply(p,{Items:[movie,series],TotalRecordCount:4});await settle();
 assert.match(body(),/data-search-type="Movie"/);assert.match(body(),/data-search-type="Series"/);assert.match(body(),/class="embySearchRail" data-search-rail="Movie"/);
 const filters=()=>host.firstElementChild.querySelectorAll('.embyGlobalFilters button');
 const subtotal=searchGets(p).at(-1);
 assert.equal(query(subtotal.path).get('IncludeItemTypes'),'Movie');assert.equal(query(subtotal.path).get('Limit'),'1');
 reply(p,{Items:[movie],TotalRecordCount:1},subtotal);await settle();
 const totals=()=>filters().map(button=>button.textContent);
 assert.deepEqual(totals(),['全部 4','电影 1','剧集 3']);
 p.click('embySearchMore');const next=searchGets(p).at(-1);assert.equal(query(next.path).get('StartIndex'),'2');
 reply(p,'分页暂不可用',next,false);await settle();assert.match(footer(),/重试加载更多/);assert.match(body(),/embyItem:m1/);
 p.click('embySearchRetry');assert.equal(query(searchGets(p).at(-1).path).get('StartIndex'),'2');
 reply(p,{Items:[{...series,Id:'s2'}],TotalRecordCount:4});await settle();
 assert.match(body(),/embyItem:s2/);assert.match(footer(),/embySearchMore/);
 const before=searchGets(p).length;
 p.click('embySearchFilter:Series');assert.equal(searchGets(p).length,before);
 assert.deepEqual(totals(),['全部 4','电影 1','剧集 3']);
 assert.doesNotMatch(body(),/data-search-type="Movie"/);assert.match(body(),/class="embySearchGrid" data-search-rail="Series"/);
 p.click('embySearchMore');const pending=searchGets(p).at(-1);
 const layer=p.run('layers.at(-1)');host.scrollTop=219;
 const rail={dataset:{searchRail:'Series'},scrollLeft:98};host.querySelectorAll=sel=>sel==='.embySearchRail'?[rail]:[];
 p.click('embyItem:s1');assert.equal(p.run('layers.at(-1).kind'),'embyDetail');
 reply(p,{Items:[{...series,Id:'s3'}],TotalRecordCount:2},pending);await settle();
 const count=searchGets(p).length;p.click('back');assert.equal(p.run('layers.at(-1)'),layer);
 assert.equal(layer.keyword,'电影');assert.equal(layer.searchFilter,'Series');assert.equal(host.scrollTop,219);
 assert.equal(layer.searchRails.Series,98);assert.equal(input().value,'电影');assert.equal(document.activeElement,null);
 assert.equal(searchGets(p).length,count);assert.match(footer(),/embySearchMore/);assert.doesNotMatch(body(),/embyItem:s3/);
 p.click('embySearchFilter:Movie');assert.deepEqual(totals(),['全部 4','电影 1','剧集 3']);assert.equal(footer(),'');type('其他');submit();const failed=searchGets(p).at(-1);reply(p,'服务不可用',failed,false);await settle();
 assert.match(body(),/embySearchRetry/);p.click('embySearchRetry');assert.equal(query(searchGets(p).at(-1).path).get('StartIndex'),'0');
 reply(p,{Items:[],TotalRecordCount:0});await settle();assert.match(body(),/没有找到/);
});

test('全局搜索历史编辑、单删、清空，按服务器及账号独立',async()=>{
 const {p,storage,type,submit,body}=searchFixture();
 for(const term of ['含 & 符','第二条']){type(term);submit();reply(p,{Items:[]});await settle()}
 p.click('embyGlobalClear');assert.match(body(),/含 &amp; 符/);assert.doesNotMatch(body(),/清空全部/);assert.match(body(),/embySearchHistoryCount">2</);
 p.click('embySearchEdit');assert.match(body(),/embySearchDelete:/);
 p.click('embySearchDelete:'+encodeURIComponent('含 & 符'));assert.doesNotMatch(body(),/含 &amp; 符/);
 p.click('embySearchEdit');p.click('embySearchRecent:'+encodeURIComponent('第二条'));
 assert.equal(query(searchGets(p).at(-1).path).get('SearchTerm'),'第二条');
 const old=searchGets(p).at(-1);p.click('embyGlobalCancel');profile(p,{userId:'u2'});p.click('embyOpenSearch');
 assert.doesNotMatch(body(),/第二条/);reply(p,{Items:[movie]},old);await settle();assert.doesNotMatch(body(),/embyItem:m1/);
 type('账号二');submit();reply(p,{Items:[]});await settle();p.click('embyGlobalCancel');
 profile(p,{base:'https://other.test/emby'});p.click('embyOpenSearch');assert.doesNotMatch(body(),/第二条|账号二/);p.click('embyGlobalCancel');
 profile(p);p.click('embyOpenSearch');assert.match(body(),/第二条/);assert.doesNotMatch(body(),/账号二/);
 p.click('embySearchEdit');assert.match(body(),/清空全部/);
 const dialog=p.context.document.querySelector('.embySearchConfirm');
 p.click('embySearchHistoryClear');assert.equal(dialog.open,true);dialog.querySelectorAll('button')[0].onclick();
 assert.equal(dialog.open,false);assert.match(body(),/第二条/);
 p.click('embySearchHistoryClear');dialog.querySelectorAll('button')[1].onclick();assert.equal(dialog.open,false);assert.match(body(),/暂无搜索记录/);
 assert.doesNotMatch(body(),/第二条|embySearchEdit|embySearchHistoryClear/);
 assert.deepEqual([...storage.values()],['["账号二"]']);
});

function focusFixture(count,index){
 const p=page(),layer={focusIndex:index},rail=p.el('.embyFocusRail'),warm=[];
 const dots=Array.from({length:count},(_,i)=>({on:i===0,classList:{toggle(name,on){assert.equal(name,'on');dots[i].on=on}}}));
 p.el('#overlay').querySelectorAll=sel=>sel==='.embyFocusDots i'?dots:[];
 const slide=i=>({id:i,style:{},setAttribute(){},removeAttribute(){},cloneNode(){return slide(i)}});
 Object.assign(rail,{children:Array.from({length:count},(_,i)=>slide(i)),append(node){this.children.push(node)},clientWidth:390,isConnected:true});
 const bind=restored=>p.context.embyFocusBind(layer,restored);
 bind();rail.__warmArt=i=>warm.push(i);
 function move(delta,land=true){
  rail.scrollLeft=rail.clientWidth*(Math.floor(rail.children.length/2)+delta);rail.events.scroll();
  if(land)rail.events.scrollend();
 }
 const visible=()=>rail.children.find(s=>+s.style.order===Math.round(rail.scrollLeft/rail.clientWidth));
 return {rail,layer,bind,warm,dots,lit:()=>dots.flatMap((dot,i)=>dot.on?[i]:[]),move,visible};
}
test('首页末张返回：旧模板首点立即熄灭，往返滑动只亮当前点',()=>{
 const {rail,layer,bind,warm,dots,lit,visible,move}=focusFixture(5,4);
 assert.equal(visible().id,4);assert.deepEqual(lit(),[4]);
 rail.events.scroll();assert.deepEqual(warm,[]);
 dots[0].on=true;
 for(const [delta,i] of [[-1,3],[-1,2],[2,4],[1,0],[1,1]]){
  move(delta);assert.equal(layer.focusIndex,i);assert.deepEqual(lit(),[i]);assert.equal(visible().id,i);
 }
 assert.deepEqual(warm,[3,2,4,0,1]);
 rail.scrollLeft=418;bind();assert.equal(rail.scrollLeft,418);
 rail.isConnected=false;rail.scrollLeft=0;rail.events.scroll();assert.equal(layer.focusIndex,1);
});
test('首页轮播缩短、弹性越界及单图时索引不越界',()=>{
 const {rail,layer,lit,visible}=focusFixture(3,4);
 assert.equal(visible().id,2);assert.deepEqual(lit(),[2]);
 rail.scrollLeft=-240;rail.events.scroll();assert.deepEqual(lit(),[1]);
 rail.scrollLeft=1300;rail.events.scroll();assert.equal(layer.focusIndex,0);assert.deepEqual(lit(),[0]);
 const one=focusFixture(1,4);assert.equal(one.layer.focusIndex,0);assert.equal(one.rail.events.scroll,undefined);
 assert.equal(focusFixture(0,0).rail.events.scroll,undefined);
});
test('首页双向循环：2～5 张跨界连续滑动、逻辑索引和真实点击目标一致',()=>{
 for(const count of [2,3,4,5]){
  const {rail,layer,lit,visible,move,bind}=focusFixture(count,0);
  let i=0;
  for(const d of [-1,1,1,1,1,1,1,-1,-1,-1,-1,-1]){
   i=(i+d+count)%count;move(d,false);
   assert.equal(visible().id,i);assert.deepEqual(lit(),[i]);
   rail.events.scrollend();assert.equal(layer.focusIndex,i);assert.equal(visible(),rail.children[i]);
   assert.equal(rail.scrollLeft,390*Math.floor(rail.children.length/2));
  }
  rail.scrollLeft=0;bind(true);assert.equal(visible().id,i);assert.equal(rail.children.length,count===2?4:count);
 }
});
test('首页双向循环：慢拖不重置，退回、松手、防抖与尺寸变化保持同一张',async()=>{
 const {rail,move,lit,visible}=focusFixture(5,0);
 rail.events.touchstart();move(-1);assert.equal(rail.scrollLeft,390);
 move(-.7);rail.events.touchcancel({touches:[]});rail.events.scrollend();assert.equal(rail.scrollLeft,507);
 move(0);assert.deepEqual(lit(),[0]);
 move(-1,false);await new Promise(resolve=>setTimeout(resolve,165));
 assert.equal(rail.scrollLeft,780);assert.equal(visible().id,4);
 rail.clientWidth=440;rail.events.scroll();assert.equal(rail.scrollLeft,880);assert.deepEqual(lit(),[4]);
});

test('第五版：输入不写历史、打开结果写入、重复提交去重，空分类保留计数',async()=>{
 const {p,flush,type,body,footer,submit,storage,host}=searchFixture();
 type('搜');flush();reply(p,{Items:[movie]});await settle();assert.equal(storage.size,0);
 type('搜A');flush();reply(p,{Items:[{...movie,RecursiveItemCount:8}]});await settle();
 assert.doesNotMatch(body(),/8集/);assert.equal(storage.size,0);
 const totals=()=>host.firstElementChild.querySelectorAll('.embyGlobalFilters button').map(b=>b.textContent);
 const n=searchGets(p).length;p.click('embySearchFilter:Series');assert.deepEqual(totals(),['全部 1','电影 1','剧集 0']);
 assert.match(body(),/该分类没有搜索结果/);assert.doesNotMatch(body()+footer(),/重试/);p.click('embySearchFilter:all');
 assert.equal(searchGets(p).length,n);p.click('embyItem:m1');assert.deepEqual([...storage.values()],['["搜A"]']);p.click('back');
 type('搜a');submit();reply(p,{Items:[{...series,RecursiveItemCount:13}]});await settle();assert.match(body(),/13集/);
 assert.deepEqual([...storage.values()],['["搜a"]']);assert.deepEqual(totals(),['全部 1','电影 0','剧集 1']);
 p.click('embyGlobalClear');p.click('embySearchEdit');p.click('embySearchDelete:'+encodeURIComponent('搜a'));assert.match(body(),/暂无搜索记录/);assert.equal(storage.size,0);
});
test('第五版：跨关键词拒收旧分类计数，统计失败仍可翻页',async()=>{
 const {p,type,submit,body,footer,host}=searchFixture();
 type('旧');submit();reply(p,{Items:[movie],TotalRecordCount:10});await settle();const stale=last(p);
 type('新');submit();reply(p,{Items:[movie],TotalRecordCount:2});await settle();const count=last(p);
 reply(p,{Items:[movie],TotalRecordCount:2},stale);reply(p,'未提供',count,false);await settle();
 p.click('embySearchFilter:Series');assert.match(body(),/继续加载/);assert.match(footer(),/加载更多/);
 p.click('embySearchMore');reply(p,{Items:[series],TotalRecordCount:2});await settle();assert.match(body(),/embyItem:s1/);
 assert.deepEqual(host.firstElementChild.querySelectorAll('.embyGlobalFilters button').map(b=>b.textContent),['全部 2','电影 1','剧集 1']);
});
test('首入仅交接同一首页、同一登录且已解码的预览',()=>{
 const p=page();profile(p);const layer=home(p);
 const img={__previewLayer:layer,__previewAuth:p.run('embyAuthSeq'),naturalWidth:720,complete:true};
 p.el('#overlay').querySelector=()=>img;
 const read=()=>p.run('embyReadyPreview(__layer)');
 assert.equal(read(),img);assert.equal(p.run('embyReadyPreview({})'),null);
 img.complete=false;assert.equal(read(),null);img.complete=true;
 img.naturalWidth=0;assert.equal(read(),null);img.naturalWidth=720;
 p.run('++embyAuthSeq');assert.equal(read(),null);
});
test('搜索返回复用当前页海报和标志一次，拒绝旧会话、不同位置和图片变更',()=>{
 const p=page();profile(p);const layer=home(p,{heroMarkup:'original',focusIndex:1});
 const saved=[],restored=[],classes=new Set(['hasFocusArt']);
 const image=name=>({complete:true,naturalWidth:300,dataset:{choices:name},remove(){saved.push(name)},parentElement:{classList:{add:key=>classes.add(key)}}});
 const art=image('poster'),logo=image('logo');
 let incoming=false,poster='poster';
 const slide={classList:{contains:k=>classes.has(k),add:(...keys)=>keys.forEach(k=>classes.add(k))},querySelector(sel){
  const isArt=sel==='.embyFocusArt';
  return incoming?{dataset:{choices:isArt?poster:'logo'},replaceWith:img=>restored.push(img)}:isArt?art:logo;
 }};
 const rail={children:[null,slide]},root={__detailOwner:p.run('embyHomeMemoryKey()'),querySelector:()=>rail};
 p.el('#overlay').querySelector=sel=>sel==='.embyStreamPage'?root:sel==='.embyFocusRail'?rail:null;
 function keep(){incoming=false;p.run('embyKeepSearchHero(__layer)');incoming=true}
 function back(){p.run('embyRestoreSearchHero(__layer)')}
 keep();assert.deepEqual(saved,['poster','logo']);back();back();assert.deepEqual(restored,[art,logo]);
 assert.ok(classes.has('embyArtRetained')&&classes.has('hasLogo'));
 keep();layer.focusIndex=0;back();layer.focusIndex=1;back();
 keep();layer.heroMarkup='other';back();
 keep();poster='new';back();poster='poster';
 keep();p.run('++embyAuthSeq');back();
 keep();profile(p,{userId:'other'});back();
 assert.deepEqual(restored,[art,logo]);
});

test('大海报详情只同步绘制本片已显示的 Logo，过期、错图和绘制失败均回退',()=>{
 const p=page();profile(p);const c=p.context,owner=p.run('embyHomeMemoryKey()');
 const item={Id:'s',ImageTags:{Logo:'v1'}},data={kind:'Logo',item:'s',tag:'v1'};
 const img={dataset:{...data},complete:true,naturalWidth:600,naturalHeight:240};
 const button={matches:s=>s==='.embyFocusSlide',querySelector:s=>s==='.embyFocusCopy.hasLogo>.embyFocusLogo'?img:null};
 const capture=()=>c.embyEntryLogo(button,item,owner);
 assert.equal(c.embyEntryLogo({matches:()=>false},item,owner),null);
 for(const key of ['kind','item','tag']){img.dataset[key]='other';assert.equal(capture(),null);img.dataset[key]=data[key]}
 img.complete=false;assert.equal(capture(),null);img.complete=true;
 img.hidden=true;assert.equal(capture(),null);img.hidden=false;
 const entry=capture();let mark,drawn;
 c.document.createElement=()=>({dataset:{},getContext:()=>({drawImage:source=>drawn=source}),setAttribute(){}});
 function place(e=entry,choice=data,key=owner){
  mark=drawn=null;
  c.embyPlaceEntryLogo(e,{className:'embyLogo embyDetailLogo',dataset:{choices:JSON.stringify([choice])},replaceWith:m=>mark=m},key);
  return mark;
 }
 assert.match(place().className,/embyDetailLogo ready/);assert.equal(drawn,img);
 assert.equal(mark.dataset.choices,JSON.stringify([data]));assert.deepEqual([mark.width,mark.height],[600,240]);
 for(const k of ['kind','item','tag'])assert.equal(place(entry,{...data,[k]:'other'}),null);
 assert.equal(place(entry,data,'other'),null);img.hidden=true;assert.equal(place(),null);img.hidden=false;
 p.run('++embyAuthSeq');assert.equal(place(),null);
 const next=capture();p.run('++embyImageEpoch');assert.equal(place(next),null);
 c.document.createElement=()=>({getContext:()=>null});assert.equal(place(capture()),null);
});

test('电影与剧集详情始终保留一行画质，缺数据和切集时不显示旧标签',()=>{
 const p=page();profile(p);
 for(const Type of ['Movie','Series']){
  const item={Id:'title',Type,Name:'长片名'.repeat(24)},layer={item};
  if(Type==='Series')layer.selectedEpisode={Id:'e1',Type:'Episode'};
  const html=()=>p.context.embyHeroMarkup(item,layer);
  const empty=()=>{const s=html();assert.match(s,/class="embyQuality" aria-hidden="true"><\/div>/);assert.doesNotMatch(s,/embyQualityBadge/)};
  empty();assert.ok(html().includes(item.Name));
  layer.mediaInfo={itemId:layer.selectedEpisode?.Id||item.Id,sources:[{MediaStreams:[{Type:'Video',Height:2160,Codec:'hevc',VideoRangeType:'Dolby Vision'}]}]};
  assert.match(html(),/class="embyQuality"><span[^>]*>4K<.*>DV<.*>HEVC</);
  if(Type==='Series')layer.selectedEpisode={Id:'e2',Type:'Episode'};
  else layer.mediaInfo.sources=[];
  empty();
 }
});

test('文字大海报：仅缓存预览和无标志大图预留标题槽，首页已有 Logo 与小卡不变',()=>{
 const p=page(true,true);profile(p);
 const c=p.context,host=p.el('#overlay'),owner=c.embyHomeMemoryKey();
 const item={Id:'m',Type:'Movie',Name:'缓存预览'},parent={kind:'embyHome',previewOwner:owner,previewItem:item};
 const image={complete:true,naturalWidth:720,dataset:{},cloneNode(){return {}}};
 const mark={complete:true,naturalWidth:500,naturalHeight:90,dataset:{kind:'Logo',item:'m',tag:'v1'}};
 const enter=(kind,loaded=false,reduced=false)=>{
  const skeleton=kind==='preview',large=kind==='slide';
  const card={dataset:{act:'embyItem:m'},matches:s=>s.split(',').some(sel=>skeleton?['.embyHomeHeroSkeleton .embyPreview','.embyPreview.ready'].includes(sel):large&&sel==='.embyFocusSlide'),
   querySelector:s=>s.includes('FocusLogo')?(loaded?mark:null):s==='.embyPreview.ready'?null:image};
  host.querySelector=()=>({matches:()=>true,__detailOwner:owner,querySelectorAll:()=>[card]});
  c.embyZoomSource=()=>reduced?null:{focus:large||skeleton};c.embyDetailCapture=()=>true;
  const layer={};c.embyDetailEntry(parent,loaded?{...item,ImageTags:{Logo:'v1'}}:item,layer,card);return layer;
 };
 const preview=enter('preview');assert.equal(preview.entryText,true);
 const html=c.embyHeroMarkup(item,preview);assert.match(html,/embyHeroTitle embyTextEntry/);assert.doesNotMatch(html,/embyDetailLogo/);
 assert.match(c.embyHeroMarkup({...item,ImageTags:{Logo:'late'}},preview),/embyHeroTitle embyTextEntry.*embyDetailLogo/);
 assert.ok(enter('slide').entryText&&enter('preview',false,true).entryText);
 assert.ok(!enter('tile').entryText);const reused=enter('slide',true);
 assert.equal(reused.entryLogo.img,mark);assert.ok(!reused.entryText);
 const css=read('tidal.css');assert.match(css,/\.embyHeroTitle\.embyTextEntry\{position:relative;min-height:54px/);
 assert.match(css,/@media\(prefers-reduced-motion:no-preference\)\{[^@]*embyTextOut[^@]*embyMarkIn/);
});

test('文字大海报：进场和解码双向等候，退场、拖回、失败、过期身份不揭图',async()=>{
 const p=page(true,true);profile(p);const c=p.context,host=p.el('#overlay');
 const layer={kind:'embyDetail',entryText:true,id:'m'};host.firstElementChild={__detailLayer:layer};
 c.__layer=layer;const frame=p.run(`layers.push({kind:'embyHome'},__layer);embyDetailFrame={layer:__layer,parent:layers.at(-2),auth:embyAuthSeq,owner:embyHomeMemoryKey()}`);
 function load(phase){
  frame.phase=phase;let done,fail;
  const names=new Set(['embyDetailLogo']),img={dataset:{embyImage:'1',choices:JSON.stringify([{kind:'Logo',item:'m',tag:'v1',src:'logo'}])},isConnected:true,
   classList:{contains:k=>names.has(k),add:k=>names.add(k),remove:k=>names.delete(k)},complete:true,naturalWidth:200,naturalHeight:80,
   parentElement:{classList:{contains:k=>k==='embyTextEntry',remove(){}}},decode:()=>new Promise((a,b)=>{done=a;fail=b})};
  c.embyBindImages({querySelectorAll:()=>[img]});img.onload();
  return {img,ready:()=>names.has('ready'),async resolve(ok=true){ok?done():fail(new Error('decode failed'));await flush()}};
 }
 function settleTitle(){frame.phase='';c.embyFinishEntryLogo(frame)}
 const early=load('entering');await early.resolve();c.embyFinishEntryLogo(frame);assert.ok(!early.ready());
 const homeLabel=new Set(),logo={isConnected:true,dataset:{...early.img.dataset},classList:{contains:k=>k==='embyFocusLogo'},
  parentElement:{classList:{add:k=>homeLabel.add(k),remove:k=>homeLabel.delete(k)}}};
 frame.zoom={focus:true,button:{contains:img=>img===logo}};
 c.embyBindImages({querySelectorAll:()=>[logo]});logo.onload();assert.ok(!homeLabel.has('hasLogo'));
 layer.selectedEpisode={Id:'e2'};settleTitle();assert.ok(early.ready());assert.ok(homeLabel.has('hasLogo'));
 const late=load('prepare');settleTitle();assert.ok(!late.ready());await late.resolve();assert.ok(late.ready());
 const cancel=load('dragging');await cancel.resolve();assert.ok(!cancel.ready());settleTitle();assert.ok(cancel.ready());
 const out=load('entering');frame.phase='leaving';await out.resolve();assert.ok(!out.ready());
 const back=load('entering');await back.resolve();homeLabel.clear();logo.onload();frame.phase='leaving';
 c.embyFinishEntryLogo(frame);assert.ok(!back.ready()&&!homeLabel.has('hasLogo'));
 c.embyFocusBind=()=>{};c.embyResumeDetailParent(frame);assert.ok(homeLabel.has('hasLogo')&&!back.ready());
 frame.revealEntryLogo=null;frame.revealHomeLogo=null;
 const bad=load('');await bad.resolve(false);assert.ok(!bad.ready());
 const old=load('entering');await old.resolve();old.img.isConnected=false;settleTitle();assert.ok(!old.ready());
 const stale=load('entering');await stale.resolve();p.run('++embyImageEpoch');settleTitle();assert.ok(!stale.ready());
});

test('文字大海报：切集及重绘保持原地标题和解码节点，换标签才替换图片',()=>{
 const p=page();profile(p);const c=p.context,host=p.el('#overlay'),owner=c.embyHomeMemoryKey();
 const layer={kind:'embyDetail',id:'m',entryText:true},name={textContent:'缓存'},facts={replaceWith(){}},body={querySelector:()=>null,replaceWith(){}};
 const img=tag=>({dataset:{choices:tag},remove(){attached=null}});let attached=null,next;
 const title={querySelector:()=>name,append:node=>{attached=node}},media={querySelector:()=>null};
 const hero={querySelector:s=>({'.embyHeroMedia':media,'.embyHeroTitle':title,'.embyDetailLogo':attached,'.embyFacts':facts})[s]};
 host.firstElementChild={__detailLayer:layer,__detailOwner:owner,querySelector:s=>s==='.embyHero'?hero:body};
 host.replaceChildren=()=>assert.fail('不能重挂整页');c.document.createElement=()=>({content:{firstElementChild:next}});
 function patch(tag){
  const fresh={querySelector:s=>({'.embyDetailLogo':tag&&img(tag),'.embyHeroName':{textContent:'最新片名'},'.embyFacts':facts})[s]};
  next={querySelector:s=>s==='.embyHero'?fresh:body};c.embyPatchDetail(layer,'');
 }
 patch('v1');const original=attached;assert.equal(name.textContent,'最新片名');assert.equal(original.dataset.choices,'v1');
 layer.selectedEpisode={Id:'e2'};patch('v1');assert.equal(attached,original);
 patch('v2');assert.notEqual(attached,original);assert.equal(attached.dataset.choices,'v2');
 patch(null);assert.equal(attached,null);
 layer.entryText=false;patch('tile');const tile=attached;tile.tagName='IMG';
 patch('tile');assert.equal(attached,tile);patch(null);assert.equal(attached,null);
});

// Independent timeout and frame queues: native scroll events can lag a frame.
function autoFocusFixture(count=3,index=0,pending=-1){
 const p=page(),c=p.context,layer=home(p,{focusIndex:index}),host=p.el('#overlay'),rail=p.el('.embyFocusRail');
 const timers=new Map(),frames=new Map(),motion={matches:false},observers=new Set();
 let id=0,now=0,top=0;
 c.setTimeout=(fn,ms)=>(timers.set(++id,{fn,at:now+ms}),id);c.clearTimeout=k=>timers.delete(k);
 c.requestAnimationFrame=fn=>(frames.set(++id,fn),id);c.cancelAnimationFrame=k=>frames.delete(k);
 function advance(ms){
  const end=now+ms;
  while(timers.size){
   const [key,{at,fn}]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
   if(at>end)break;
   timers.delete(key);now=at;fn();
  }
  now=end;
 }
 function frame(ms){advance(ms);const q=[...frames.values()];frames.clear();q.forEach(fn=>fn(now))}
 for(const node of [c,c.document,host,rail,motion]){
  const listeners={};
  node.addEventListener=(k,f)=>(listeners[k]??=new Set()).add(f);
  node.removeEventListener=(k,f)=>listeners[k].delete(f);
  node.emit=(type,extra={})=>[...listeners[type]||[]].forEach(f=>f({type,touches:[],...extra}));
  node.count=k=>listeners[k]?.size||0;
 }
 c.IntersectionObserver=class {constructor(fn){this.fn=fn}observe(){observers.add(this)}disconnect(){observers.delete(this)}};
 c.matchMedia=()=>motion;c.innerHeight=840;c.innerWidth=390;
 c.document.createElement=()=>{
  const el={setAttribute(){},remove(){this.removed=true},append(copy){copy.parentElement=this}};
  const ctx={fillRect(){},drawImage(img){el.v=img.v*this.globalAlpha+(el.v||0)*(1-this.globalAlpha)}};
  el.getContext=()=>ctx;return el;
 };
 function slide(i){
  const art={complete:i!==pending,naturalWidth:300,naturalHeight:450,v:i},copy={style:{}};
  return {i,style:{},art,copy,parentElement:rail,cloneNode:()=>slide(i),setAttribute(){},removeAttribute(){},append(x){x.parentElement=this},
   classList:{contains:k=>k==='hasFocusArt'&&art.complete,add(){}},
   querySelector:s=>s==='.embyFocusArt'?art:s===':scope > .embyFocusCopy'?copy:null};
 }
 Object.assign(rail,{isConnected:true,clientWidth:390,clientHeight:585,children:Array.from({length:count},(_,i)=>slide(i)),
  append(el){this.children.push(el)},before(view){this.view=view},after(strip){this.strip=strip},
  querySelector:s=>s==='.embyPreview'?rail.preview:null,getBoundingClientRect:()=>({top,bottom:top+585})});
 host.hidden=false;host.contains=node=>node===rail;host.querySelector=s=>s==='.embyFocusRail'?rail:null;
 const dots=Array.from({length:count},(_,i)=>({classList:{toggle(k,on){dots[i].on=on}}}));
 host.querySelectorAll=()=>dots;
 const bind=restored=>c.embyFocusBind(layer,restored);
 bind();
 return {p,c,rail,layer,host,frames,timers,advance,frame,motion,bind,observers,
  scrollTo:y=>{top=y;host.emit('scroll')},lit:()=>dots.flatMap((d,i)=>d.on?[i]:[])};
}
test('首页自动轮播：静置六秒才前进，末张回首张共用画布、字幕和真实按钮',()=>{
 for(const count of [2,3,5]){
  const {rail,layer,advance,frame,frames,lit,bind}=autoFocusFixture(count,count-1);
  const {view,strip,scrollLeft:x}=rail;
  advance(5000);bind();advance(999);assert.equal(frames.size,0);
  advance(1);assert.equal(frames.size,1);frame(0);frame(270);
  assert.equal(rail.scrollLeft,x+195);assert.equal(view.v,(count-1)/2);
  assert.equal(rail.children[count-1].copy.style.transform,'translateX(-195px)');
  rail.emit('scroll');rail.emit('scrollend');assert.equal(frames.size,1);
  frame(270);assert.equal(rail.view,view);assert.equal(rail.strip,strip);assert.equal(view.v,0);
  assert.equal(rail.scrollLeft,x);assert.equal(rail.style.scrollSnapType,'');assert.deepEqual(lit(),[0]);
  assert.equal(rail.children.find(s=>Number(s.style.order)===x/390),rail.children[0]);
  rail.emit('scroll');advance(5999);assert.equal(frames.size,0);
  advance(1);frame(0);frame(540);assert.equal(layer.focusIndex,1);assert.deepEqual(lit(),[1]);
 }
});
test('首页自动轮播：按住、快速反向、惯性滚动抢占帧，松手落位重新计时',()=>{
 const {rail,host,layer,advance,frame,frames,timers,lit}=autoFocusFixture();
 advance(6000);frame(0);frame(270);const stale=[...frames.values()][0];
 rail.emit('touchstart');assert.equal(frames.size,0);assert.equal(rail.style.scrollSnapType,'');
 rail.scrollLeft=195;rail.emit('scroll');stale(7000);advance(8000);
 assert.equal(rail.scrollLeft,195);assert.equal(rail.view.v,1);assert.equal(timers.size,0);
 rail.emit('touchend');rail.scrollLeft=0;rail.emit('scroll');rail.emit('scrollend');
 assert.equal(rail.scrollLeft,390);assert.equal(layer.focusIndex,2);assert.deepEqual(lit(),[2]);
 advance(5999);assert.equal(frames.size,0);advance(1);frame(0);frame(160);
 rail.scrollLeft=780;frame(16);assert.equal(frames.size,0);assert.equal(rail.scrollLeft,780);
 advance(110);assert.equal(rail.scrollLeft,390);assert.equal(layer.focusIndex,0);
 advance(5999);assert.equal(frames.size,0);advance(1);assert.equal(frames.size,1);
 host.emit('touchstart',{target:{}});assert.equal(frames.size+timers.size,0);
 advance(8000);assert.equal(layer.focusIndex,0);
 host.emit('touchend',{target:{}});advance(110);advance(6000);
 assert.equal(frames.size,1);assert.equal(layer.focusIndex,0);
});
test('首页自动轮播：后台、离屏、减少动态与其他页面暂停，回到首页需重新静置',()=>{
 const {rail,layer,c,advance,frame,frames,timers,motion,scrollTo,observers}=autoFocusFixture();
 const observer=[...observers][0];
 for(const toggle of [
  off=>{c.document.hidden=off;c.document.emit('visibilitychange')},
  off=>c.emit(off?'pagehide':'pageshow'),off=>scrollTo(off?-700:0),
  off=>observer.fn([{isIntersecting:!off}]),off=>{motion.matches=off;motion.emit('change')},
  off=>{off?c.layers.push({kind:'embyDetail'}):c.layers.pop();c.document.emit('visibilitychange')},
  off=>{layer.home=!off;c.document.emit('visibilitychange')}
 ]){
  advance(6000);frame(0);frame(100);toggle(true);assert.equal(frames.size+timers.size,0);
  advance(10000);assert.equal(layer.focusIndex,0);toggle(false);
  advance(5999);assert.equal(frames.size,0);advance(1);assert.equal(frames.size,1);
  rail.emit('touchstart');rail.scrollLeft=390;rail.emit('touchcancel');rail.emit('scrollend');
 }
});
test('首页自动轮播：进入详情移除旧任务和监听，返回复用原双图轨道且不重复订阅',()=>{
 const {rail,layer,c,advance,frame,frames,timers,bind,motion,observers}=autoFocusFixture(2);
 const subscriptions=()=>[rail.count('touchstart'),motion.count('change'),c.document.count('visibilitychange'),c.count('pageshow'),observers.size];
 for(let i=0;i<3;i++){
  assert.deepEqual(subscriptions(),[1,1,1,1,1]);assert.equal(rail.children.length,4);
  advance(6000);frame(0);frame(300);const stale=[...frames.values()][0];
  c.embyFocusReset({});assert.equal(frames.size,1);c.embyFocusReset(layer);
  assert.equal(timers.size+frames.size,0);assert.deepEqual(subscriptions(),[0,0,0,0,0]);
  bind(true);bind();stale(123456);assert.equal(rail.scrollLeft,780);assert.equal(timers.size,1);
 }
 rail.emit('touchstart');rail.emit('touchend');c.embyFocusReset(layer);assert.equal(timers.size,0);
});
test('首页自动轮播：单图、未解码与缓存预览不轮播，点按不提前移除预览',()=>{
 assert.equal(autoFocusFixture(1).timers.size,0);
 const late=autoFocusFixture(3,0,1);
 assert.equal(late.timers.size,0);late.rail.children[1].art.complete=true;
 late.c.embyFocusReady(late.rail,late.rail.children[1].art);assert.equal(late.timers.size,1);
 const {rail,layer,c,advance,timers,frames,host,bind}=autoFocusFixture(3,0,0);
 const first=rail.children[0];
 assert.equal(timers.size,0);c.embyFocusReset(layer);assert.equal(rail.count('scroll'),0);bind(true);
 Object.assign(first,{dataset:{act:'embyItem:one'},matches:()=>false,getAttribute:()=>'',prepend(v){rail.preview=v;v.parentElement=this}});
 const create=c.document.createElement;
 c.Image=class {};c.embyPreviewRead=()=>({card:{Id:'one',Name:'预览',Type:'Movie'}});
 host.querySelector=()=>first;
 c.document.createElement=tag=>tag==='span'?{classList:{contains:()=>true},prepend(){},remove(){rail.preview=null}}:create();
 c.embyPreviewAttach(layer);const preview=rail.preview;
 first.art.complete=true;rail.emit('touchstart');rail.emit('touchend');rail.emit('scrollend');
 assert.equal(rail.preview,preview);c.embyFocusReady(rail,first.art);advance(8000);
 assert.equal(frames.size+timers.size,0);preview.__drop();assert.equal(timers.size,1);
 advance(5999);assert.equal(frames.size,0);
 advance(1);assert.equal(frames.size,1);
});

test('返回缓存首图：异片先到不换背景；快速二次进入使旧释放失效；返回完毕再切回新片',()=>{
 const {layer,c,rail,host,frame,advance}=autoFocusFixture(3,0,0);
 const first=rail.children[0],classes=new Set();
 Object.assign(first,{dataset:{act:'embyItem:new'},matches:()=>false,closest:()=>null,getAttribute:()=>'',prepend(v){rail.preview=v;v.parentElement=this},
  classList:{contains:k=>classes.has(k),add:k=>classes.add(k),remove:k=>classes.delete(k)}});
 c.Image=class {};c.embyPreviewRead=()=>({owner:c.embyHomeMemoryKey(),card:{Id:'old',Name:'缓存片',Type:'Movie',meta:''}});
 host.querySelector=()=>first;
 c.document.createElement=()=>({style:{},isConnected:true,classList:{contains:()=>true,add(){}},prepend(v){this.art=v},remove(){this.isConnected=false;rail.preview=null}});
 c.embyPreviewAttach(layer);const preview=rail.preview;preview.art.onload();assert.equal(first.dataset.act,'embyItem:old');
 const release=preview.__hold();assert.equal(preview.__deferLive(),true);advance(7000);
 assert.ok(preview.isConnected);assert.equal(classes.has('hasFocusArt'),false);
 release(true);frame(16);const again=preview.__hold();frame(16);advance(800);
 assert.ok(preview.isConnected);assert.equal(first.dataset.act,'embyItem:old');
 again(true);frame(16);assert.equal(classes.has('hasFocusArt'),false);frame(16);
 assert.ok(classes.has('hasFocusArt'));advance(88);assert.equal(first.dataset.act,'embyItem:old');
 advance(1);assert.equal(first.dataset.act,'embyItem:new');advance(200);assert.equal(preview.isConnected,false);
});
test('大海报退场沿用最后一次视差；正文不跟随；反向拖回和归位不残留偏移',()=>{
 const p=page(true,true),host=p.el('#overlay'),under=p.el('under'),media=p.el('.embyHeroMedia');
 for(const node of [host,under])node.style.setProperty=function(k,v){this[k]=v};
 host.scrollTop=245;host.firstElementChild=p.el('page');
 const f={under,zoom:{button:p.el('slide'),rect:{top:0,h:585,width:390,height:844}}};
 const place=(x,y)=>{f.x=x;media.__embyParallax=y;p.context.embyFocusPlace(f);return parseFloat(under.style['--fm-parallax'])};
 assert.equal(place(0,0),0);const copy=host.style['--fm-copy'],label=under.style['--fm-label'];
 assert.equal(place(0,44),44);assert.equal(host.style['--fm-copy'],copy);assert.equal(under.style['--fm-label'],label);
 const mid=place(.7,44);assert.ok(mid>0&&mid<44);assert.equal(place(0,44),44);assert.equal(place(1,44),0);
 assert.equal(place(0,12.8),12.8);
});

function homeMarkFixture(){
 const p=page(),c=p.context,keys=new Set(),effects=[];
 const animate=(frames,timing)=>{
  const fx={frames,timing,cancel(){this.cancelled=true}};
  effects.push(fx);return fx;
 };
 const label={classList:{add:k=>keys.add(k),remove:k=>keys.delete(k),contains:k=>keys.has(k)},querySelector:()=>({animate})};
 const img={src:'a',parentElement:label,complete:true,naturalWidth:440,naturalHeight:88,animate};
 let resolve,reject,valid=true;
 const pending=new Promise((ok,fail)=>{resolve=ok;reject=fail});
 img.decode=()=>pending;
 p.el('#overlay').contains=node=>node===label;
 const show=()=>c.embyRevealHomeMark(img,()=>valid);
 return {img,keys,effects,c,show,settle:async fail=>{fail?reject(Error('image')):resolve();await Promise.resolve()},expire(){valid=false}};
}

test('首页片名等实际节点解码后交接一次，动画结束不留重叠或延迟回调',async()=>{
 const f=homeMarkFixture(),{effects,keys,img}=f;
 f.show();assert.equal(keys.size,0);assert.equal(effects.length,0);
 await f.settle();assert.ok(keys.has('hasLogo')&&keys.has('embyMarkMix'));
 assert.equal(effects.length,2);
 for(const [i,fx] of effects.entries()){
  assert.equal(fx.timing.duration,360);assert.equal(fx.frames[0].opacity,1-i);assert.equal(fx.frames.at(-1).opacity,i);
 }
 assert.deepEqual(Array.from(effects[0].frames,fx=>[fx.opacity,fx.filter,fx.offset]),[[1,'none',undefined],[.72,'blur(.4px)',.15],[.16,'blur(1.6px)',.32],[0,'blur(2px)',.44],[0,'blur(2px)',undefined]]);
 assert.deepEqual(Array.from(effects[1].frames,fx=>[fx.opacity,fx.offset]),[[0,undefined],[0,.25],[.34,.4],[.71,.55],[.94,.78],[1,undefined]]);
 f.show();await f.settle();assert.equal(effects.length,2);
 effects[1].onfinish();effects[1].oncancel();assert.ok(effects.every(fx=>fx.cancelled));
 assert.equal(img.__homeMark,null);assert.ok(keys.has('hasLogo')&&!keys.has('embyMarkMix'));
 f.show();await f.settle();assert.equal(effects.length,2);
});

test('首页标志解码失败、过期、换源、换节点、隐藏及空图保留文字，减少动态直接显示',async()=>{
 for(const mode of ['fail','expired','source','newLabel','hidden','empty','reduce']){
  const f=homeMarkFixture();f.c.matchMedia=()=>({matches:mode==='reduce'});f.show();
  if(mode==='expired')f.expire();
  if(mode==='source')f.img.src='b';
  if(mode==='newLabel')f.img.parentElement={};
  if(mode==='hidden')f.img.hidden=true;
  if(mode==='empty')f.img.naturalHeight=0;
  await f.settle(mode==='fail');assert.equal(f.effects.length,0);assert.equal(f.keys.has('hasLogo'),mode==='reduce');
 }
});

test('首页同片缓存仅绘制一次高清过渡层，横滑即时释放，绘制失败不阻止恢复',()=>{
 for(const mode of ['loaded','swipe','canvasError','reduce']){
  const {layer,c,host,rail,timers,advance,motion}=autoFocusFixture(3,0,0);
  const first=rail.children[0],create=c.document.createElement;
  let draws=0,removed=0;
  Object.assign(first,{clientWidth:440,clientHeight:660,dataset:{act:'embyItem:a'},matches:()=>false,getAttribute:()=>'',closest:()=>null,
   prepend(node){rail.preview=node;node.parentElement=this}});
  c.devicePixelRatio=3;motion.matches=mode==='reduce';host.querySelector=()=>first;
  c.Image=class {};c.embyPreviewRead=()=>({owner:c.embyHomeMemoryKey(),card:{Id:'a',Type:'Movie',Name:'同片'}});
  c.document.createElement=tag=>{
   if(tag==='span')return {isConnected:true,classList:{contains:()=>true,add(){}},prepend(v){this.art=v},append(v){this.cover=v},
    remove(){removed++;this.isConnected=false;rail.preview=null}};
   const node=create();node.getContext=()=>mode==='canvasError'?null:{fillRect(){},drawImage(img){draws++;assert.equal(img,first.art)}};return node;
  };
  c.embyPreviewAttach(layer);const preview=rail.preview;preview.art.onload();first.art.complete=true;
  preview.__finish();const canvas=preview.cover;
  if(mode==='loaded'||mode==='swipe'){
   assert.equal(draws,1);assert.equal(canvas.className,'embyPreviewUpgrade');assert.deepEqual([canvas.width,canvas.height],[1280,1920]);
   if(mode==='swipe'){preview.__drop();assert.equal(canvas.width,0)}
   else{advance(259);assert.ok(preview.isConnected)}
  }else{assert.equal(draws,0);assert.equal(canvas,undefined)}
  advance(301);assert.equal(removed,1);assert.ok(!preview.isConnected);assert.equal(first.dataset.act,'embyItem:a');
  if(canvas)assert.equal(canvas.width,0);
  assert.ok([...timers.values()].every(t=>t.at>=6000));
 }
});
