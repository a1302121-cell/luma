const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 只替换宿主和 DOM。脚本按随包顺序加载，片单在隔离 iframe 中执行。
function preview(){
  const nodes=new Map(),messages=[],stored=new Map();
  const el=key=>{
    if(!nodes.has(key))nodes.set(key,{
      hidden:true,open:false,innerHTML:'',value:'',textContent:'',scrollTop:0,
      classList:{toggle(){}},addEventListener(){},querySelectorAll(){return []},
      showModal(){this.open=true},focus(){},select(){this.selected=true},
      close(){this.open=false},click(){this.onclick?.()},remove(){}
    });
    return nodes.get(key);
  };
  const context=vm.createContext({
    webkit:{messageHandlers:{luma:{postMessage:m=>messages.push(JSON.parse(JSON.stringify(m)))}}},
    console,document:{querySelector:el,body:el('body'),hidden:false,addEventListener(){}},
    localStorage:{getItem:k=>stored.get(k),setItem:(k,d)=>stored.set(k,d)},
    navigator:{onLine:true},performance:{now:()=>0},URL,setTimeout,clearTimeout,setInterval,clearInterval,
    addEventListener(){},scrollY:0,scrollTo(){}
  });
  context.window=context;
  for(const name of ['catalog','icons','app','playback','discovery'])
    new vm.Script(fs.readFileSync(path.join(__dirname,'../Luma/Web',name+'.js'),'utf8')).runInContext(context);
  return {context,messages};
}

test('片单视图校验入口标识、筛选值和分页能力',()=>{
  const {context:c}=preview();
  const entry={entries:[{id:'picks',title:'短片精选',type:'video'},{id:'timeline',title:'光影年表',type:'video'}],
    searchable:true,entryId:'picks',filters:[{name:'genre',title:'类型',global:true,value:'all',
    options:[{title:'全部类型',value:'all'},{title:'科幻',value:'科幻'}]}],pageable:true,pageSize:4};
  const list={op:'list',page:1,view:1};
  assert.equal(c.validJourneyView(entry,list),true);
  assert.equal(c.validJourneyView(entry,{op:'search',keyword:'春',page:1,view:1}),true);
  assert.equal(c.validJourneyView({entries:[],searchable:false}, {op:'inspect'}),true);
  assert.equal(c.validJourneyView({...entry,entryId:'other'},{...list,entryId:'other'}),false);
  assert.equal(c.validJourneyView({...entry,filters:[{...entry.filters[0],options:[]}]},list),false);
  assert.equal(c.validJourneyView({...entry,filters:null},list),false);
  assert.equal(c.validJourneyView({...entry,entries:[{id:'x',title:'',type:'video'}]},list),false);
  assert.equal(c.validJourneyView(null,list),false);
});
