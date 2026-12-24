// Run with node --test tests/player_state.test.cjs. No iOS SDK needed.
// Compile the actual scalar guards, not a second copy of the decision logic.
// Lifecycle/order checks are source contracts, not an iOS event loop.
const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), {execFileSync}=require('node:child_process');
const read=name=>fs.readFileSync(path.join(__dirname,'../Luma',name),'utf8');
const overlay=read('Overlay.m'), main=read('main.m'), swift=read('AetherScreen.swift');
function method(src,name){
 const match=src.match(new RegExp('^- \\(void\\)'+name+'(?=[: {])[^;{\\n]*\\{([\\s\\S]*?)^}', 'm'));
 assert.ok(match,`missing method body: ${name}`);
 return match[1].replace(/\/\/[^\n]*/g,'').replace(/\s/g,'');
}
function order(s,...steps){let i=0;for(const step of steps){const at=s.indexOf(step,i);assert.ok(at>=0,`missing/out of order: ${step}`);i=at+step.length}}
function check(expr,names,rows){
 assert.ok(expr && /^[a-zA-Z0-9_.!&|=()<> ]+$/.test(expr));
 const code=`static int guard(${names.map(n=>'int '+n).join(',')}){return !!(${expr.replaceAll('.','_')});}\nint main(void){\n${rows.map(([result,...args],i)=>`if(guard(${args.join(',')})!=${result}) return ${i+1};`).join('\n')}\nreturn 0;}`;
 const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'luma-state-'));
 try{const exe=path.join(dir,'guard');execFileSync('clang',['-x','c','-std=c11','-Werror','-','-o',exe],{input:code});try{execFileSync(exe)}catch(e){assert.fail(`${expr} failed case ${JSON.stringify(rows[e.status-1])}`)}}finally{fs.rmSync(dir,{recursive:true,force:true})}
}
test('buffering: repeated wait cannot postpone spinner; stop cancels pending show',()=>{
 const s=method(overlay,'setBuffering');order(s,'if(![NSThreadisMainThread])','dispatch_async(dispatch_get_main_queue()', 'return;', 'if(waiting&&self.bufferingShown)return;', 'self.bufferingShown=waiting;', 'cancelPreviousPerformRequestsWithTarget:selfselector:@selector(lumaShowPendingBuffering)', 'if(!waiting){','stopAnimating];return;', 'performSelector:@selector(lumaShowPendingBuffering)withObject:nilafterDelay:0.5');
});
test('buffering: expired delay must not animate after detach or stop',()=>{
 const s=method(overlay,'lumaShowPendingBuffering');check(s.match(/if\((.*?)\)\[self.bufferingSpinnerstartAnimating/)[1],['self_bufferingShown','self_window'],[[0,0,0],[0,0,1],[0,1,0],[1,1,1]])
});
test('position: ignore ticks while scrubbing OR awaiting seek',()=>{
 const s=method(overlay,'updateRemuxPosition');order(s,'return;','self.lastTime=position','self.remuxSlider.value=');check(s.match(/;if\(([^;]+)\)return;/)[1],['self_remuxScrubbing','self_remuxSeekPending'],[[0,0,0],[1,0,1],[1,1,0],[1,1,1]])
});
test('slider: one seek per release, clamp endpoints, reject pending reentry',()=>{
 order(method(overlay,'remuxSliderDown'),'if(self.remuxSeekPending){self.remuxScrubbing=NO;return;}','[selfsetBuffering:NO]','self.remuxScrubbing=YES');
 const s=method(overlay,'remuxSliderUp');order(s,'if(!self.remuxScrubbing)return;','self.remuxScrubbing=NO;', 'MAX(0,MIN(self.remuxDuration,self.remuxSlider.value))','if(self.remuxSeekPending)return;','[selfsetRemuxSeekEnabled:NO]','self.remuxSeekBlock(target)');assert.equal(s.split('self.remuxSeekBlock(').length,2)
});
test('episode queue: last selection replaces previous; consume once, skip current',()=>{
 order(method(main,'switchToEpisode'),'if(self.episodeSwitching||self.switchingInPlace){','self.queuedEpisodeId=itemId;return;','self.episodeSwitching=YES');
 const s=method(main,'finishEpisodeSwitch');order(s,'self.episodeSwitching=NO','next=r.queuedEpisodeId','if(!next.length)return;','r.queuedEpisodeId=nil','if([nextisEqual:r.playbackContext[@"itemId"]])return;','[rswitchToEpisode:next]');
 check(s.match(/if\((.*?)\)return;/)[1],['r','r_stopping','r_episodeSwitching','r_switchingInPlace'],[[0,1,0,0,0],[1,0,0,0,0],[1,1,1,0,0],[1,1,0,1,0],[1,1,0,0,1]])
});
test('AVPlayer: stale completion cannot release another seek',()=>{
 const expr=main.replace(/\s/g,'').match(/if\((!root\|\|root.stopping\|\|root.playerSeekSerial[^;]+)\)return;root.seekingStart=NO/)[1];
 check(expr,['root','root_stopping','root_playerSeekSerial','serial','root_screen_player','player','root_sessionItem','item'],[[0,1,0,2,2,3,3,4,4],[1,1,1,2,2,3,3,4,4],[1,1,0,2,1,3,3,4,4],[1,1,0,2,2,3,5,4,4],[1,1,0,2,2,3,3,4,5]])
});
test('Aether: suppress loading during seek and source replacement',()=>{
 const s=swift.match(/overlay.setBuffering\(state == "loading" (.*)\)/)[1];check('loading '+s,['loading','seekPending','switchingSource'],[[1,1,0,0],[0,0,0,0],[0,1,1,0],[0,1,0,1],[0,1,1,1]])
});
test('drawer: detach old owner before animation, ignore outdated completion',()=>{
 order(method(main,'slide'),'token=++generation','if(!open){','self.userInteractionEnabled=NO','if(self.owner.episodeDrawer==self)self.owner.episodeDrawer=nil','animateWithDuration:', 'if(!open&&token==generation)[selfremoveFromSuperview]')
});
