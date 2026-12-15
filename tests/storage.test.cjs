const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const script=new vm.Script(require('node:fs').readFileSync(require('node:path').join(__dirname,'../Luma/Web/engine/shim.js'),'utf8'));
function open(db,override){
 const ctx=vm.createContext({__lumaCallSync(method,json){
  if(override)return JSON.stringify(override);
  const {key,value,namespace='local'}=JSON.parse(json);
  if(!db.has(namespace))db.set(namespace,new Map());
  const table=db.get(namespace);
  switch(method.split('.')[1]){
   case 'getItem':return JSON.stringify({value:table.get(key)??null});
   case 'setItem':table.set(key,value);break;
   case 'keys':return JSON.stringify({value:[...table.keys()]});
   case 'removeItem':table.delete(key);break;
   case 'clear':table.clear();break;
   default:throw Error(method);
  }
  return '{"value":true}';
 }});
 script.runInContext(ctx);return ctx.Widget;
}
test('存储跨上下文还原 JSON 类型并兼容旧文件',()=>{
 const db=new Map([['local',new Map([['old','"abc"']])]]),a=open(db).storage;
 assert.equal(a.get('old'),'abc');assert.equal(a.get('absent'),null);
 for(const x of [null,0,false,'true','{"k":1}',{a:[1,2]},'中文']){
  a.set('new',x);assert.deepEqual(structuredClone(open(db).storage.get('new')),x);
 }
 assert.deepEqual(Array.from(a.keys()),['old','new']);a.remove('old');assert.equal(a.get('old'),null);
 a.clear();assert.equal(a.keys().length,0);
});
test('不同缓存命名空间互不干扰，存储错误可捕获',()=>{
 const db=new Map(),cache=open(db).sharedCache;
 cache.set('A','key',3);assert.equal(cache.get('B','key'),null);assert.equal(open(db).sharedCache.get('A','key'),3);
 assert.deepEqual(Array.from(cache.keys('A')),['key']);cache.remove('A','key');assert.equal(cache.keys('A').length,0);
 assert.throws(()=>open(db,{error:'写入失败'}).storage.set('x',1),/写入失败/);
 assert.throws(()=>open(db,{value:'bad'}).storage.get('x'),/无法解析/);
});
