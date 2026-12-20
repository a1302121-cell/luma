const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Only substitute host, clock and DOM APIs. Load the shipping JS in its real order.
function preview(useNative=true){
  const nodes=new Map(),messages=[],stored=new Map(),events={};
  const el=key=>{
    if(!nodes.has(key))nodes.set(key,{
      hidden:true,open:false,innerHTML:'',value:'',style:{},dataset:{},classList:{toggle(){},remove(){}},
      addEventListener(){},querySelectorAll(){return []},showModal(){this.open=true},
      focus(){},select(){this.selected=true},close(){this.open=false},click(){this.onclick?.()}
    });
    return nodes.get(key);
  };
  const context=vm.createContext({
    webkit:useNative?{messageHandlers:{luma:{postMessage:m=>messages.push(JSON.parse(JSON.stringify(m)))}}}:undefined,
    document:{querySelector:el,body:el('body'),hidden:false,addEventListener:(k,fn)=>{events[k]=fn}},
    localStorage:{getItem:k=>stored.get(k),setItem:(k,d)=>stored.set(k,d)},
    navigator:{onLine:true},performance:{now:()=>0},URL,
    addEventListener(){},scrollY:0,scrollTo(){},clearInterval,clearTimeout,setInterval,setTimeout,requestAnimationFrame:fn=>setTimeout(fn,0),console
  });
  context.window=context;
  const run=code=>vm.runInContext(code,context);
  for(const name of ['catalog','icons','modules','app','playback','discovery']){
    const file=path.join(__dirname,'../Luma/Web',name+'.js');
    new vm.Script(fs.readFileSync(file,'utf8'),{filename:file}).runInContext(context);
  }
  return {el,messages,stored,run,events,context};
}

test('片段播放去重，失败保留进度并从同一时间重试，播放完毕后从头开始',()=>{
  const {context:c,el,messages,stored}=preview();
  c.openClip('spring');c.openClip('spring');
  assert.deepEqual(messages,[{kind:'clip',id:'spring',start:0}]);
  c.lumaUpdate({id:'spring',t:7.5,d:20,close:false});
  c.lumaUpdate({id:'spring',t:0,d:0,close:true,error:true,reason:'stall'});
  assert.equal(el('#playIssue').open,true);
  assert.match(el('#issueTitle').textContent,/缓冲/);
  el('#issueRetry').click();
  assert.deepEqual(messages[1],{kind:'clip',id:'spring',start:7.5});
  c.lumaUpdate({id:'spring',t:19.8,d:20,done:true,close:true});
  c.openClip('spring');assert.equal(messages[2].start,0);
  assert.equal(JSON.parse(stored.get('luma-demo-01')).hist.spring.done,true);
});

test('文件选择取消后可再次打开，文件读取失败可重新选择',()=>{
  const {context:c,el,messages,stored}=preview();
  c.openSource({kind:'file'});c.lumaUpdate({close:true});
  c.openSource({kind:'file'});c.lumaUpdate({close:true,error:true,reason:'file'});
  assert.equal(el('#issueRetry').textContent,'重新选择');el('#issueRetry').click();
  assert.deepEqual(messages,Array(3).fill({kind:'file'}));assert.equal(stored.size,0);
});

test('网络超时后可以重试和修改地址，关闭时不保存网络地址',()=>{
  const {context:c,el,messages,stored}=preview();
  const source={kind:'url',url:'https://example.invalid/clip.m3u8'};
  c.openSource(source);c.lumaUpdate({close:true,error:true,reason:'startTimeout'});
  assert.match(el('#issueTitle').textContent,/18/);el('#issueRetry').click();
  assert.deepEqual(messages,[source,source]);
  c.lumaUpdate({close:true,error:true,reason:'network'});el('#issueBack').click();
  assert.equal(el('#address').value,source.url);assert.equal(el('#address').selected,true);
  c.openSource(source);c.lumaUpdate({id:'',close:true,error:false,t:10,d:50});
  assert.equal(el('#address').value,'');assert.equal(stored.size,0);
});

test('网页播放器在暂停、后台和系统挂起后重新计时，忽略旧会话',()=>{
  const {context:c,el,run}=preview(false);
  run(`playing={id:'',source:{kind:'url',url:'https://example.invalid/test.mp4'},
    media:{currentTime:0,duration:100,ended:false,paused:false,pause(){},removeAttribute(){},load(){}},
    wait:0,position:0,previous:0,wantsPlay:true,started:false}`);
  const s=run('playing');let now=0;
  const step=count=>{for(let n=0;n<count;n++)c.checkWeb(s,now+=1000)};
  step(17);assert.equal(el('#playIssue').open,false);
  s.wantsPlay=false;step(40);s.wantsPlay=true;c.document.hidden=true;step(60);
  c.document.hidden=false;now+=45000;step(1);assert.equal(s.wait,0);
  s.media.currentTime=1;step(1);step(24);assert.equal(el('#playIssue').open,false);
  step(1);assert.equal(el('#playIssue').open,true);assert.equal(run('playing'),null);
  el('#issueBack').click();step(70);assert.equal(el('#playIssue').open,false);
});

test('模块仅接受最新请求的一次回调，取消任务和非法条目都不会覆盖新结果',()=>{
  const {context:c,messages}=preview();const replies=[];
  c.requestDiscovery({op:'list',page:1},r=>replies.push(r));
  c.requestDiscovery({op:'search',page:1,keyword:'奇幻'},r=>replies.push(r));
  assert.equal(messages[1].kind,'moduleCancel');
  const reply={ok:true,meta:{id:'studio.luma.showcase'},items:[]};
  c.lumaModuleReply(messages[0].token,reply);assert.equal(replies.length,0);
  c.lumaModuleReply(messages[2].token,reply);c.lumaModuleReply(messages[2].token,reply);
  assert.deepEqual(replies,[reply]);
  c.requestDiscovery({op:'list',page:1},r=>replies.push(r));
  c.lumaModuleReply(messages.at(-1).token,{...reply,items:[{id:'unknown'}]});
  assert.equal(replies.at(-1).ok,false);
});

test('Jellyfin 发给原生的播放消息只有句柄，网页不能注入媒体 URL 或认证头',()=>{
  const {context:c,messages,stored}=preview();
  c.openSource({kind:'stream',origin:'jellyfin',playbackId:'opaque-once',itemId:'movie1',
    url:'https://should-not-be-forwarded.invalid/?ApiKey=private',headers:{Authorization:'private'},
    session:'jellyfin:spoof',start:999});
  assert.deepEqual(messages,[{kind:'stream',origin:'jellyfin',playbackId:'opaque-once'}]);
  assert.equal(stored.size,0);
});

test('Jellyfin 播放失败重试重新准备强制转码，不再次兑换已经使用过的句柄',()=>{
  const {context:c,messages,el,run}=preview();
  run('layers=[{kind:"jellyfinHome"}];function jellyfinPlay(layer,id,force){window.retryJellyfin={id,force}}');
  c.openSource({kind:'stream',origin:'jellyfin',playbackId:'consumed',itemId:'m1'});
  c.lumaUpdate({close:true,error:true,reason:'decode'});
  assert.equal(el('#playIssue').open,true);el('#issueRetry').click();
  assert.equal(run('nativeSource'),null);
  assert.deepEqual(JSON.parse(JSON.stringify(c.retryJellyfin)),{id:'m1',force:true});
  assert.equal(messages.length,1);
});
