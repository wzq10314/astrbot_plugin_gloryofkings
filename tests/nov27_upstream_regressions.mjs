import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const root=path.resolve(process.argv[2]);
const read=rel=>fs.readFileSync(path.join(root,rel),'utf8');
const before=(source,a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i);assert.ok(i>=0&&j>i);return source.slice(i,j)};
const tests=[];
async function check(label,test){try{await test();tests.push({label,passed:true})}catch(error){tests.push({label,passed:false,error:error.message})}}
const logger={warn(){},error(){},debug(){}};
const source=before(read('apps/heroPowerRank.js'),'const HERO_LIST_TTL_MS','/** 元流之子');
const hero={name:'FixtureHero',heroId:1,heroFightPower:100,unused:'private fixture field'};
function cacheHarness({fetch=async()=>({returnCode:0,data:{heroList:[hero]}}),existing=''}={}){
  let clock=1700000000000,saved=existing,calls=0;
  const timers=[];
  const module=new Function('PluginData','path','fs','Buffer','Date','logger','setTimeout','writeFileAtomic','ApiService','createHash',source+';return {getHeroListCached,heroListCache}');
  const value=module('/fixture',path,{lstatSync:()=>({isFile:()=>true,size:Buffer.byteLength(saved)}),readFileSync:()=>saved},Buffer,{now:()=>clock},logger,
    fn=>{timers.push(fn);return {unref(){}}},(_,text,privateMode)=>{assert.equal(privateMode,true);saved=text},{getGameHeroList:(...args)=>{calls++;return fetch(...args)}},createHash);
  return {...value,time:ms=>{clock+=ms},calls:()=>calls,save:()=>{while(timers.length)timers.shift()();return saved}};
}
await check('successful lists are reused on repeat, only ranking fields stored',async()=>{
  const h=cacheHarness();const a=await h.getHeroListCached('c1','u1','r1');
  assert.deepEqual(a.list,[{name:hero.name,heroId:1,heroFightPower:100}]);
  assert.deepEqual(await h.getHeroListCached('c1','u1','r1'),a);assert.equal(h.calls(),1);
  const saved=h.save();assert.ok(!saved.includes('private fixture field'));assert.equal(Object.keys(JSON.parse(saved)).length,1);
});
await check('camp ID, auth scope, and selected role independently partition disk data',async()=>{
  const h=cacheHarness();for(const args of [['a','x','r'],['b','x','r'],['a','y','r'],['a','x','s']]) await h.getHeroListCached(...args);
  assert.equal(h.calls(),4);const raw=h.save();assert.equal(Object.keys(JSON.parse(raw)).length,4);
  assert.ok(Object.keys(JSON.parse(raw)).every(k=>/^[a-f0-9]{64}$/.test(k)));
});
await check('same-scoped data survives restart, then expires after 24 hours',async()=>{
  const a=cacheHarness();await a.getHeroListCached('a','x','r');const b=cacheHarness({existing:a.save()});
  await b.getHeroListCached('a','x','r');assert.equal(b.calls(),0);
  b.time(24*60*60*1000);await b.getHeroListCached('a','x','r');assert.equal(b.calls(),1);
});
await check('unscoped cache entries are not loaded',async()=>{
  const h=cacheHarness({existing:JSON.stringify({a:{at:1700000000000,list:[hero]}})});
  await h.getHeroListCached('a','x','r');assert.equal(h.calls(),1);
});
for(const [label,res,expected] of [
 ['privacy restriction',{returnCode:-10107},{hidden:true}],['endpoint failure',{returnCode:-32002,data:{heroList:[hero]}},{queryFailed:true}],
 ['wrong shape',{returnCode:0,data:{heroList:{}}},{queryFailed:true}],['legitimate empty page',{returnCode:0,data:{heroList:[]}},{list:[]}]
]) await check(label+' does not persist or short-circuit future data',async()=>{
  const h=cacheHarness({fetch:async()=>res});assert.deepEqual(await h.getHeroListCached('c','u','r'),expected);
  assert.deepEqual(await h.getHeroListCached('c','u','r'),expected);assert.equal(h.calls(),2);assert.equal(h.save(),'');
});

const api=read('utils/api.js');const rateBody=before(api,'class CampRateLimiter {','class CampRequestSigner {');
function rateHarness(initial='{}'){
  let clock=1700000000000, saved=initial,writes=0;let size;
  const interval=12*3600000;
  const RateLimiter=new Function('fs','Date','logger','ENDPOINT_COOLDOWN_FILE','ENDPOINT_RATE_LIMIT_SILENCE_MS','writeFileAtomic',rateBody+';return CampRateLimiter;')(
    {lstatSync:()=>({isFile:()=>true,size:size??Buffer.byteLength(saved)}),readFileSync:()=>saved},{now:()=>clock},logger,'/fixture/EndpointCooldown.json',interval,
    (_,data,privateMode)=>{assert.equal(privateMode,true);writes++;saved=data});
  return {create:()=>new RateLimiter(),interval,wait:ms=>{clock+=ms},writes:()=>writes,size:v=>{size=v}};
}
await check('12-hour cooldown is endpoint-specific and survives restart',()=>{
  const h=rateHarness();let a=h.create();assert.equal(a.markEndpointRateLimited('/play/h5getherolist'),h.interval);assert.equal(h.writes(),1);
  a=h.create();assert.equal(a.endpointCooldownLeft('/play/h5getherolist'),h.interval);assert.equal(a.endpointCooldownLeft('/other'),0);
  h.wait(h.interval);assert.equal(a.endpointCooldownLeft('/play/h5getherolist'),0);
});
await check('invalid or oversized endpoint disk input is ignored',()=>{
  const h=rateHarness(JSON.stringify({'bad key':1701000000000,'/valid':1701000000000}));const a=h.create();
  assert.equal(a.endpointCooldownLeft('bad key'),0);assert.equal(a.endpointCooldownLeft('/valid'),h.interval);
  h.size(65537);assert.equal(h.create().endpointCooldownLeft('/valid'),0);
});
await check('whole-endpoint backoff exits candidate loop before next account',()=>{
  assert.match(api,/if \(decision\.scope === 'endpoint'\) \{[\s\S]*?markEndpointRateLimited\(endpoint\)[\s\S]*?\nbreak|if \(decision\.scope === 'endpoint'\) \{[\s\S]*?markEndpointRateLimited\(endpoint\)[\s\S]*?\n\s+break/);
  assert.ok(api.indexOf('endpointCooldownLeft(endpoint)')<api.indexOf("decision.scope === 'endpoint'"));
});

const theme=await import(pathToFileURL(path.join(root,'components/RenderTheme.js')));
const store=await import(pathToFileURL(path.join(root,'utils/safeStore.js')));
await check('background clamps blur and permits HTTPS only',()=>{
  assert.match(theme.buildThemeStyle({renderBackgroundBlur:40,renderBackground:'http://fixture.invalid/xx.png'}),/30px;}/);
  assert.equal(theme.resolveBackground('https://u:p@fixture.invalid/x.png',root),'');
  assert.match(theme.buildThemeStyle({renderBackground:'https://fixture.invalid/x.png'}),/url\("https:\/\/fixture\.invalid\/x\.png"\)/);
});
await check('raster assets outside resource directory or SVG are rejected',()=>{
  // Local Windows sandbox allows exact workspace paths, unlike ancestor lstat on `%TEMP%`.
  const tmp=fs.mkdtempSync(path.join(root,'gok-theme-fixture-'));
  try{
    fs.mkdirSync(path.join(tmp,'resources'));
    const png=Buffer.from([137,80,78,71,13,10,26,10]);
    fs.writeFileSync(path.join(tmp,'private.png'),png);fs.writeFileSync(path.join(tmp,'resources','public.png'),png);
    fs.writeFileSync(path.join(tmp,'resources','invalid.svg'),'<svg/>');
    assert.equal(theme.resolveBackground('private.png',tmp),'');assert.equal(theme.resolveBackground('resources/invalid.svg',tmp),'');
    assert.match(theme.resolveBackground('resources/public.png',tmp),/^data:image\/png;base64,/);
  }finally{
    for(const rel of ['private.png','resources/public.png','resources/invalid.svg'])fs.rmSync(path.join(tmp,rel),{force:true});
    if(fs.existsSync(path.join(tmp,'resources')))fs.rmdirSync(path.join(tmp,'resources'));
    fs.rmdirSync(tmp);
  }
});

await check('camp guide delivers one regular reply, not a signed packet',async()=>{
  const source=read('utils/campIdGuide.js');assert.ok(!source.includes('sendCampMiniapp'));
  const fn=new Function('path','PluginPath','segment','Button',source.replace(/^import .*$/gm,'').replaceAll('export ','')+';return replyCampIdGuide;')(
    path,root,{image:file=>({file})},{bind:()=>({type:'binding-button'})});
  const sends=[];await fn({reply:(...args)=>sends.push(args)},'Fixture',false);
  assert.equal(sends.length,1);assert.equal(sends[0][0].length,3);assert.match(sends[0][0][1],/https:\/\/m\.q\.qq\.com\/a\/s\//);
  assert.equal(sends[0][1],false);assert.ok(!fs.existsSync(path.join(root,'resources/miniapp/camp.json')));
});
await check('private cache writer creates fresh file atomically and uses owner-only permissions on Linux',()=>{
  const tmp=fs.mkdtempSync(path.join(root,'gok-private-cache-fixture-'));
  const f=path.join(tmp,'cache.json');
  try{
    store.writeFileAtomic(f,'{"fixture":1}',true);store.writeFileAtomic(f,'{"fixture":2}',true);
    assert.deepEqual(JSON.parse(fs.readFileSync(f,'utf8')),{fixture:2});assert.deepEqual(fs.readdirSync(tmp),['cache.json']);
    if(process.platform!=='win32')assert.equal(fs.statSync(f).mode & 0o777,0o600);
  }finally{fs.rmSync(f,{force:true});fs.rmdirSync(tmp)}
});
const failures=tests.filter(x=>!x.passed);
console.log(JSON.stringify({total:tests.length,passed:tests.length-failures.length,failures,realExternalRequests:0,realMessages:0}));
if(failures.length)process.exitCode=1;
