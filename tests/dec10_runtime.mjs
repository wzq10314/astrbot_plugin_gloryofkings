import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createExchangeApprovals} from '../engine/exchange-confirm.mjs';
const root=process.env.GOK_DEC10_RUNTIME;
assert.ok(root,'Run via tests/run_dec10.py');
const mod=relative=>import(pathToFileURL(path.join(root,relative)));
const ex=await mod('utils/campExchange.js');
const {createBattleHistoryPages}=await mod('utils/battleHistoryPages.js');
const read=rel=>fs.readFileSync(path.join(root,rel),'utf8').replaceAll('\r\n','\n');
const raw={exchangePos:'1',gameId:'20001',sPackageId:'p',sPackageName:'A',currency:10,userLeft:2,itemLeft:4};
const snap=(gifts=[raw],coin=100)=>({userCurrencyCnt:coin,exchangeInfo:{exchangeId:'activity',giftList:gifts}});
const second={...raw,exchangePos:'2',sPackageId:'q',sPackageName:'B'};
const hidden={returnCode:0,data:{invisible:true,list:[]}};
function harness(snapshots,{fail=false}={}) {
  let reads=0,writes=0,positions=[]; const replies=[];
  const apiService={getCampExchange:async()=>({data:snapshots[Math.min(reads++,snapshots.length-1)]}),
    getRoleList:async()=>({gameList:[{gameId:'20001',roles:[{isMain:true,roleId:'fixture',roleName:'role'}]}]}),
    exchangeCampGift:async(id,body)=>{assert.equal(id,'100');writes++;positions.push(body.exchangePos);if(fail)throw Error('timeout');return {returnCode:0};},
    formatUserFacingError:e=>e.message};
  const deps={...ex,createExchangeApprovals,logger:{info(){},warn(){}},apiService,plugin:class{},
    authStore:{listGlobalAccountsByOwner:()=>[{userId:'100',nickname:'fixture'}],getCurrentCampUserId:()=>'100'},
    shouldQuote:()=>false,AT_HEAD:'^',AT_TAIL:'$'};
  const code=read('apps/campCoin.js').replace(/^import .*\n/gm,'').replace('export class CampCoin','class CampCoin').replace(/export default CampCoin;?/,'');
  const App=new Function(...Object.keys(deps),code+'\nreturn CampCoin')(...Object.values(deps));
  return {stats:()=>({reads,writes,positions}),replies,send:async(confirmed,group='g')=>
    new App().exchange({user_id:'u',group_id:group,msg:'#营地兑换 1'+(confirmed?' 确认':''),reply:async msg=>{replies.push(msg);return true;}})};
}
test('confirmation requires preview; catalog read alone cannot spend; second confirm is inert',async()=>{
  const h=harness([snap()]);await h.send(true);assert.equal(h.stats().writes,0);
  await h.send(false);assert.equal(h.stats().writes,0);await h.send(true);await h.send(true);
  assert.deepEqual(h.stats().positions,['0']);
});
test('wrong chat, changed price, reordered original indices or ambiguous package stops write',async()=>{
  for(const changed of [snap([second,raw]),snap([{...raw,currency:20}]),snap([raw,{...raw,exchangePos:'2'}])]){
    const h=harness([snap([raw,second]),changed]);await h.send(false);await h.send(true);assert.equal(h.stats().writes,0);
  }
  const h=harness([snap()]);await h.send(false);await h.send(true,'other');assert.equal(h.stats().writes,0);
});
test('reorder while checking the bound role stops final submit',async()=>{
  const h=harness([snap([raw,second]),snap([raw,second]),snap([second,raw])]);
  await h.send(false);await h.send(true);assert.equal(h.stats().writes,0);assert.match(h.replies.at(-1),/本次未兑换/);
});
test('timeout performs one read-only check and cannot be replayed; quota and balance must agree',async()=>{
  for(const [post,ok] of [[snap([{...raw,userLeft:1}],90),true],[snap([raw],90),false],[snap([{...raw,userLeft:1}],100),false],
      [snap([{...raw,userLeft:1},{...raw,userLeft:1}],90),false]]){
    const h=harness([snap(),snap(),snap(),post],{fail:true});await h.send(false);await h.send(true);
    assert.equal(h.stats().writes,1);assert.equal(h.stats().reads,4);
    assert.equal(/换好了/.test(h.replies.at(-1)),ok);await h.send(true);assert.equal(h.stats().writes,1);
  }
});
test('history cache is caller-scoped; first page is always fresh and hidden pages are not cached',async()=>{
  let calls=0,deny=false;const cache=createBattleHistoryPages({fetchPage:async()=>{calls++;return deny?hidden:{returnCode:0,data:{list:[{gameSeq:'test'}]}}}});
  const opt={option:0,lastTime:42};await cache.get('x','one',opt);await cache.get('x','one',opt);assert.equal(calls,1);
  await cache.get('x','two',opt);assert.equal(calls,2);deny=true;for(let i=0;i<2;i++)assert.equal((await cache.get('x','one',{option:0,lastTime:0})).data.invisible,true);
  await cache.get('y','two',opt);await cache.get('y','two',opt);assert.equal(calls,6);
  assert.doesNotMatch(read('utils/api.js'),/next-observer|createBattleVisibilityRouter/);
});
