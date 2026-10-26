import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL,fileURLToPath} from 'node:url';

// Execute the actual business function bodies without importing API/storage modules.
// This test never starts a bot, contacts a service, reads config, or uses accounts.
const args=process.argv.slice(2);
const root=path.resolve(args.find(x=>!x.startsWith('--')) || fileURLToPath(new URL('../engine/upstream/',import.meta.url)));
const observeMiss=args.includes('--expect-upstream-numeric-miss');
const read=relative=>fs.readFileSync(path.join(root,relative),'utf8');
function between(source,start,end){
  const a=source.indexOf(start),b=source.indexOf(end,a);
  assert.ok(a>=0 && b>a,`source extraction boundary changed: ${start}`);
  return source.slice(a,b);
}
const rank=await import(pathToFileURL(path.join(root,'utils/rankTrend.js')).href);
const pushSource=read('utils/pushStore.js');
const intSource=pushSource.match(/const toInt = value => \{[\s\S]*?\n\}/)?.[0];
assert.ok(intSource,'actual integer helper extraction boundary changed');
const pushPure=between(pushSource,'const SMALL_RANK_ROMAN =','export function formatDuration (');
const sessionPure=between(pushSource,'export function formatStarChange (','export function formatScoreDelta (');
const push=new Function('rankBand','isRankJump',`
  ${intSource}
  ${pushPure.replaceAll('export ','')}
  ${sessionPure.replaceAll('export ','')}
  return {resolvePrevRankName,resolveBattleRankName,describeCrossBandNames,
    describeCrossBandChange,describeCrossBandDropNames,describeCrossBandDrop,
    formatScoreChange,formatStarChange};
`)(rank.rankBand,rank.isRankJump);
const cleanSource=between(read('utils/rankStore.js'),'const INVISIBLE_RE =','export function normalizeName(');
const groupSource=read('utils/groupNick.js').replace("import { cleanName } from './rankStore.js'",cleanSource.replaceAll('export ',''));
function groupModule(){return new Function(groupSource.replaceAll('export ','')+'\nreturn {getMemberMap,getNickMap,nickOf,withGroupNick,clearNickCache};')()}
const results=[];
async function test(name,fn){try{await fn();results.push({name,ok:true});}catch(error){results.push({name,ok:false,error:String(error?.message || error)});}}
const item=o=>({roleJobName:'至尊星耀I',roleJob:26,stars:1,gameresult:1,...o});
const prev=o=>({roleJobName:'至尊星耀I',roleJob:25,stars:5,...o});

await test('same-band promotion reconstructs the previous small tier',()=>{
  assert.deepEqual(push.formatScoreChange(item({}),prev({})),{text:'至尊星耀II 5星 → 至尊星耀I 1星（升段）',tone:'up'});
});
await test('promoted king uses the new rank even when API name lags',()=>{
  assert.equal(push.resolveBattleRankName(item({roleJob:16}),prev({roleJob:26,stars:4})),'最强王者');
  assert.equal(push.formatScoreChange(item({roleJob:16}),prev({roleJob:26,stars:4})).text,'段位 至尊星耀I → 最强王者（1星）');
});
await test('king title is not guessed from roleJob16 alone',()=>{
  assert.equal(push.resolveBattleRankName(item({roleJobName:'永恒钻石IV',roleJob:16,stars:12}),prev({roleJobName:'永恒钻石IV',stars:14})),'永恒钻石IV');
});
await test('cross-band promotion with current endpoint name is complete',()=>{
  const r=push.formatScoreChange(item({roleJobName:'至尊星耀V',roleJob:22,stars:1}),prev({roleJobName:'至尊星耀V',roleJob:15}));
  assert.deepEqual(r,{text:'段位 永恒钻石I → 至尊星耀V（1星）',tone:'up'});
});
await test('cross-band loss with stale name is never called star gain',()=>{
  const r=push.formatScoreChange(item({roleJobName:'至尊星耀V',roleJob:15,stars:4,gameresult:2}),prev({roleJobName:'至尊星耀V',roleJob:22,stars:0}));
  assert.deepEqual(r,{text:'段位 至尊星耀V → 永恒钻石I（4星）',tone:'down'});
});
await test('loss with increased stars and absent tier identifiers means demotion',()=>{
  const r=push.formatScoreChange(item({roleJob:0,stars:4,gameresult:2}),prev({roleJob:0,stars:0}));
  assert.equal(r.tone,'down');assert.match(r.text,/掉段/);
});
await test('same stars on a loss are neutral (star protection)',()=>{
  assert.equal(push.formatScoreChange(item({gameresult:2}),prev({roleJob:26,stars:1})).tone,'flat');
});
await test('peak score is considered only when its value changes',()=>{
  assert.equal(push.formatScoreChange(item({oldMasterMatchScore:1800,newMasterMatchScore:1812}),prev({})).text,'巅峰分 1800 → 1812 (+12)');
  assert.match(push.formatScoreChange(item({oldMasterMatchScore:1800,newMasterMatchScore:1800}),prev({})).text,/至尊星耀/);
});
await test('session promotion followed by wins keeps upward direction',()=>{
  const r=push.formatStarChange({jobFrom:'至尊星耀I',jobTo:'至尊星耀I',starFrom:3,starTo:4,jobNumFrom:26,jobNumTo:16,jobSwitchWin:1});
  assert.deepEqual(r,{text:'段位 至尊星耀I → 最强王者（4星）',icon:'📈',tone:'up'});
});
await test('session small-tier promotion with larger ending stars remains up',()=>{
  const r=push.formatStarChange({jobFrom:'至尊星耀I',jobTo:'至尊星耀I',starFrom:1,starTo:4,jobNumFrom:25,jobNumTo:26,jobSwitchWin:1});
  assert.equal(r.tone,'up');assert.match(r.text,/至尊星耀II 1星 → 至尊星耀I 4星/);
});
await test('different displayed rank names classify major-tier loss as down',()=>{
  assert.equal(push.formatStarChange({jobFrom:'最强王者',jobTo:'至尊星耀V',starFrom:0,starTo:4,jobNumFrom:16,jobNumTo:22}).tone,'down');
});
await test('same-tier star totals expose exact net-star field',()=>{
  assert.equal(push.formatStarChange({jobFrom:'最强王者',jobTo:'最强王者',starFrom:1,starTo:3,jobNumFrom:16,jobNumTo:16}).stars,2);
  assert.equal(push.formatStarChange({jobFrom:'最强王者',jobTo:'最强王者',starFrom:0,starTo:0,jobNumFrom:16,jobNumTo:16}).stars,0);
});
await test('all major-tier boundaries use a continuous star scale',()=>{
  for(const [name,stars,total] of [['倔强青铜III',0,0],['倔强青铜I',3,9],['秩序白银III',0,9],['秩序白银I',3,18],['荣耀黄金IV',0,18],['荣耀黄金I',4,34],['尊贵铂金IV',0,34],['尊贵铂金I',4,50],['永恒钻石V',0,50],['永恒钻石I',5,75],['至尊星耀V',0,75],['至尊星耀I',4,99],['最强王者',1,101]])assert.equal(rank.rankStarTotal(name,stars),total,name);
});
await test('cross-band progress is stars not an arbitrary tier ordinal',()=>{
  assert.equal(rank.rankStarTotal('最强王者',1)-rank.rankStarTotal('至尊星耀I',4),2);
  assert.equal(rank.rankStarTotal('永恒钻石I',4)-rank.rankStarTotal('至尊星耀V',0),-1);
});
await test('unknown/incomplete rank names do not produce fabricated totals',()=>{
  for(const n of ['未知','钻石','倔强青铜V','荣耀黄金V'])assert.equal(rank.rankStarTotal(n,3),null,n);
});
await test('live OneBot numeric member map yields card-first cleaned string lookup',async()=>{
  const g=groupModule(); const n=await g.getNickMap('9001',{getMemberMap:async()=>new Map([[1001,{card:'\uE001队\u200B长',nickname:'QQ昵称'}],[1002,{card:'',nickname:'备用昵称'}]])});
  assert.equal(g.nickOf(n,1001),'队长');assert.equal(g.nickOf(n,'1002'),'备用昵称');
});
await test('string-key official member map and fallback preserve opaque IDs',async()=>{
  const g=groupModule();globalThis.Bot={gml:new Map([['group-opaque',new Map([['user-opaque',{card:'群名片'}]])]])};
  const n=await g.getNickMap('group-opaque');assert.equal(g.nickOf(n,'user-opaque'),'群名片');
});
await test(observeMiss?'upstream defect observed: numeric Bot.gml fallback is missed':'numeric OneBot Bot.gml survives member-query failure',async()=>{
  const g=groupModule();globalThis.Bot={gml:new Map([[9002,new Map([[1001,{card:'缓存名片'}]])]])};
  const n=await g.getNickMap('9002',{getMemberMap:async()=>{throw Error('offline test')}});
  if(observeMiss)assert.equal(n,null);else assert.equal(g.nickOf(n,1001),'缓存名片');
});
await test('array member-list fallback supports both user_id and userId',async()=>{
  const g=groupModule();const n=await g.getNickMap('9003',{getMemberList:async()=>[{user_id:1,card:'甲'},{userId:'2',nickname:'乙'}]});
  assert.equal(g.nickOf(n,1),'甲');assert.equal(g.nickOf(n,2),'乙');
});
await test('nickname cache is scoped per group and refreshable',async()=>{
  const g=groupModule();let calls=0;const group={getMemberMap:async()=>{calls++;return new Map([[1,{card:'群'+calls}]])}};
  assert.equal(g.nickOf(await g.getNickMap('9004',group),1),'群1');
  assert.equal(g.nickOf(await g.getNickMap('9004',group),1),'群1');assert.equal(calls,1);
  assert.equal(g.nickOf(await g.getNickMap('9005',group),1),'群2');
  g.clearNickCache();assert.equal(g.nickOf(await g.getNickMap('9004',group),1),'群3');
});
await test('nickname decoration truncates Unicode code points and deduplicates',()=>{
  const g=groupModule();assert.equal(g.withGroupNick('游戏名','😀一二三四五六'),'游戏名（😀一二三四五…）');
  assert.equal(g.withGroupNick('游戏名','游戏名'),'游戏名');assert.equal(g.withGroupNick('游戏名',''),'游戏名');
});

// The hand-import method is tested in its real class method body, with only the
// storage/network boundary replaced. No request can leave this process.
const tokenMethod=between(read('apps/accountManager.js'),'  async addCampToken (e) {','  async showAuthPool(e)');
const sampleToken='test-only-token-12345678901234567890';
function tokenHarness({response={returnCode:0},networkError=null}={}){
  const calls={requests:[],upserts:[],binds:[],writes:0,replies:[]};
  const fetch=async(url,options)=>{calls.requests.push({url,options});if(networkError)throw networkError;return {json:async()=>response};};
  const authStore={upsertAccount:account=>{calls.upserts.push(account);return {nickname:'测试账号'};},bindCampUserId:(owner,id)=>calls.binds.push([owner,id])};
  const writeYamlFile=()=>{calls.writes++;};
  const instance=new Function('fetch','authStore','writeYamlFile','stripAtText',`
    class Harness {
      #loadUserData(id){return {userData:{[id]:{tkPrompted:true}},filePath:'unused-in-memory'};}
      ${tokenMethod}
    }
    return new Harness();
  `)(fetch,authStore,writeYamlFile,value=>String(value));
  const event=override=>({user_id:1001,msg:'#王者添加tk 123456 '+sampleToken,reply:async text=>{calls.replies.push(text);return text;},...override});
  return {calls,run:override=>instance.addCampToken(event(override))};
}
await test('token import in a group rejects without validation or credential mutation',async()=>{
  const t=tokenHarness();await t.run({isGroup:true,group_id:9001});
  assert.equal(t.calls.requests.length,0);assert.equal(t.calls.upserts.length,0);assert.equal(t.calls.binds.length,0);assert.match(t.calls.replies[0],/私聊/);assert.ok(!t.calls.replies[0].includes(sampleToken));
});
await test('token import detects alternate group-event markers',async()=>{
  for(const marker of [{message_type:'group'},{group_id:'9002'}]){const t=tokenHarness();await t.run(marker);assert.equal(t.calls.requests.length,0);assert.equal(t.calls.upserts.length,0);}
});
await test('malformed private token import sends no request',async()=>{
  const t=tokenHarness();await t.run({msg:'#王者添加tk 123456 short'});assert.equal(t.calls.requests.length,0);assert.equal(t.calls.upserts.length,0);assert.match(t.calls.replies[0],/格式/);
});
await test('server-rejected token is never stored or bound',async()=>{
  const t=tokenHarness({response:{returnCode:-30003,returnMsg:'登录态失效'}});await t.run();
  assert.equal(t.calls.requests.length,1);assert.equal(t.calls.upserts.length,0);assert.equal(t.calls.binds.length,0);assert.match(t.calls.replies[0],/无效/);
});
await test('token validation network failure is contained before mutation',async()=>{
  const t=tokenHarness({networkError:Error('offline test')});await t.run();
  assert.equal(t.calls.requests.length,1);assert.equal(t.calls.upserts.length,0);assert.equal(t.calls.binds.length,0);assert.match(t.calls.replies[0],/验证失败/);
});
await test('valid token is owned and bound only by the command sender',async()=>{
  const t=tokenHarness();await t.run({user_id:1009});
  assert.equal(t.calls.requests.length,1);assert.equal(t.calls.requests[0].url,'https://kohcamp.qq.com/user/getcampfriends');assert.equal(t.calls.requests[0].options.method,'POST');
  assert.deepEqual(t.calls.upserts,[{userId:'123456',token:sampleToken,ownerBotUserId:1009,loginPlatform:'app',resetAuthState:true}]);
  assert.deepEqual(t.calls.binds,[[1009,'123456']]);assert.ok(!t.calls.replies[0].includes(sampleToken));
});
const failed=results.filter(r=>!r.ok);console.log(JSON.stringify({root,mode:observeMiss?'observe_upstream_numeric_cache_miss':'strict_adapted_runtime',passed:results.length-failed.length,failed:failed.length,realExternalRequests:0,results},null,2));
if(failed.length)process.exitCode=1;
