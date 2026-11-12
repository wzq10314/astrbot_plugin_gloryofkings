import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root=path.resolve(process.argv[2]);
const read=p=>fs.readFileSync(path.join(root,p),'utf8').replaceAll('\r\n','\n');
const slice=(s,a,b)=>{const start=s.indexOf(a),end=s.indexOf(b,start);assert.ok(start>=0&&end>start,a);return s.slice(start,end);};
const results=[];
async function test(name,fn){try{await fn();results.push({name,ok:true});}catch(e){results.push({name,ok:false,error:e.message});}}
const quiet={warn(){},error(){},debug(){}};

// Executed real QR method; storage, transport and timer are in-memory boundaries.
const qrMethod=slice(read('apps/accountManager.js'),'  async #beginScanLogin(', '\n  async wechatGlobalScanLogin(').replace('#beginScanLogin','beginScanLogin');
function qrHarness({fail=0,throwOn=0}={}){
 const calls={reply:[],recall:[],closed:0,timers:[]};const pending=new Map();
 const instance=new Function('logger','segment','pendingWechatLoginMap','LOGIN_QR_RECALL_SECONDS','LOGIN_BUSY_HINT','setTimeout','calls',`
 class Harness { #pendingLogin(){return null;} async #recallMessage(e,id){if(id)calls.recall.push(id);} ${qrMethod} } return new Harness();
 `)(quiet,{image:file=>({type:'image',data:{file}})},pending,90,'busy',fn=>{calls.timers.push(fn);return 1;},calls);
 const event={reply:async(value,quote)=>{calls.reply.push({value,quote});if(calls.reply.length===throwOn)throw Error('offline-send');return calls.reply.length===fail?false:{message_id:'m'+calls.reply.length};}};
 return {calls,pending,run:()=>instance.beginScanLogin(event,'owner',{createSession:async()=>({qrcodeBuffer:new Uint8Array([1,2,3]),close:async()=>{calls.closed++;}}),logTag:'test',qrPromptLines:['scan','now'],qrFailReply:()=>'',closeSessionOnReplyFail:true})};
}
await test('QR prompt and image are separate, Uint8Array becomes valid base64',async()=>{const h=qrHarness();assert.ok(await h.run());assert.equal(h.calls.reply.length,2);assert.equal(h.calls.reply[0].value,'scannow');assert.equal(h.calls.reply[1].value.data.file,'base64://AQID');assert.equal(h.calls.reply[1].quote,false);assert.equal(h.pending.get('owner').qrPromptMessageId,'m1');});
await test('failed QR prompt never sends image and closes browser',async()=>{const h=qrHarness({fail:1});assert.equal(await h.run(),null);assert.equal(h.calls.reply.length,1);assert.equal(h.calls.closed,1);assert.equal(h.pending.size,0);});
await test('failed QR image retracts prompt, creates no pending session',async()=>{const h=qrHarness({fail:2});assert.equal(await h.run(),null);assert.deepEqual(h.calls.recall,['m1']);assert.equal(h.calls.closed,1);assert.equal(h.pending.size,0);});
await test('QR transport exception closes browser and retracts prompt',async()=>{const h=qrHarness({throwOn:2});assert.equal(await h.run(),null);assert.deepEqual(h.calls.recall,['m1']);assert.equal(h.calls.closed,1);});
await test('QR expiry retracts both independent messages',async()=>{const h=qrHarness();await h.run();h.calls.timers[0]();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(h.calls.recall,['m2','m1']);assert.equal(h.pending.get('owner').qrMessageId,'');assert.equal(h.pending.get('owner').qrPromptMessageId,'');});

// Run the upstream browser-side QR transcoder with synthetic DOM canvas/image.
const qrSource=read('utils/qqLogin.js');
const evaluate=slice(qrSource,'    let qrcodeBuffer = await page.evaluate(async () => {','\n    if (typeof qrcodeBuffer');
async function encodeQr(canvasMode){const calls=[];const canvas={width:160,height:160,getContext:()=>({fillRect(...x){calls.push(['white',...x]);},drawImage(...x){calls.push(['draw',x.length]);},set fillStyle(v){calls.push(['fill',v]);}}),toDataURL:(type,quality)=>{calls.push(['encode',type,quality]);return 'data:image/jpeg;base64,AQID';}};const element=canvasMode?{...canvas,tagName:'CANVAS'}:{tagName:'IMG',src:'https://fixture.invalid/qr'};class ImageFixture{naturalWidth=160;naturalHeight=160;set src(value){queueMicrotask(()=>this.onload());}};const page={evaluate:fn=>fn()};const fn=new Function('page','document','Image','fetch','URL',`return (async()=>{${evaluate};return qrcodeBuffer;})();`);const data=await fn(page,{querySelector:()=>element,createElement:()=>canvas},ImageFixture,async()=>({ok:true,blob:async()=>({})}),{createObjectURL:()=> 'blob:fixture',revokeObjectURL:x=>calls.push(['revoke',x])});return {data,calls};}
await test('canvas QR is normalized to white-background JPEG',async()=>{const r=await encodeQr(true);assert.equal(r.data,'data:image/jpeg;base64,AQID');assert.ok(r.calls.some(x=>x[0]==='fill'&&x[1]==='#fff'));assert.ok(r.calls.some(x=>x[0]==='encode'&&x[1]==='image/jpeg'&&x[2]===1));});
await test('image QR decode normalizes JPEG and releases object URL',async()=>{const r=await encodeQr(false);assert.equal(r.data,'data:image/jpeg;base64,AQID');assert.ok(r.calls.some(x=>x[0]==='revoke'));});

// Actual common-group fallback logic and adapted notification method.
const fallbackSource=read('utils/signReportFallback.js').replace(/^import .*$/m,'').replaceAll('export ','');
const randomCommonGroup=new Function('normalizeId','pickGroupSafe',fallbackSource+';return randomCommonGroup;')(x=>/^\d+$/.test(String(x))?Number(x):x,(id,bot)=>bot.pickGroup(id));
await test('common-group fallback requires real membership',async()=>{const bot={gl:new Map([['100',{}]]),gml:new Map([['100',new Map([['other',{}]])]]),pickGroup(){return {getMemberMap:async()=>this.gml.get('100')};}};assert.equal(await randomCommonGroup('owner',bot),null);bot.gml.get('100').set('owner',{});assert.deepEqual(await randomCommonGroup('owner',bot),{groupId:'100',botId:''});});
await test('numeric member IDs are confirmed with fresh group query',async()=>{const bot={gl:new Map([[100,{}]]),gml:new Map([[100,new Map([[123,{}]])]]),pickGroup(){return {getMemberMap:async()=>this.gml.get(100)};}};assert.equal((await randomCommonGroup('123',bot)).groupId,'100');});
await test('stale positive membership cache never causes group delivery',async()=>{let checked=0;const bot={gl:new Map([['100',{}]]),gml:new Map([['100',new Map([['owner',{}]])]]),pickGroup:()=>({getMemberMap:async()=>{checked++;return new Map([['other',{}]]);}})};assert.equal(await randomCommonGroup('owner',bot),null);assert.equal(checked,1);});
await test('member lookup failure never reuses positive cache',async()=>{const bot={gl:new Map([['100',{}]]),gml:new Map([['100',new Map([['owner',{}]])]]),pickGroup:()=>({getMemberMap:async()=>{throw Error('offline');}})};assert.equal(await randomCommonGroup('owner',bot),null);});
await test('guild entries never receive common-group fallback',async()=>{const bot={gl:new Map([['guild',{guild:true}]]),gml:new Map([['guild',new Map([['owner',{}]])]])};assert.equal(await randomCommonGroup('owner',bot),null);});
await test('missing member cache is checked using correct bot',async()=>{let checked=0;const sender={pickGroup:()=>({getMemberMap:async()=>{checked++;return new Map([['owner',{}]]);}})};const bot={gl:new Map([['group',{bot_id:'b1'}]]),b1:sender};assert.deepEqual(await randomCommonGroup('owner',bot),{groupId:'group',botId:'b1'});assert.equal(checked,1);});
const notifyMethod=slice(read('apps/signIn.js'),'  async #notifyOwners (pairs) {','\n  /**\n   * 把结果发到群里').replace('#notifyOwners','notifyOwners');
function signHarness({enabled=false,target={},privateOk=false,common={groupId:'100'}}={}){const calls={private:0,group:[],lookup:0,master:0};const instance=new Function('groupByOwner','getTarget','Config','logger','PluginName','Bot','randomCommonGroup','sendMaster','signResultText','calls','privateOk',`class H {async #sendToPrivateChat(){calls.private++;return {ok:privateOk};}async #sendToGroup(t){calls.group.push(t.groupId);return {ok:true};}${notifyMethod}}return new H();`)(pairs=>new Map([['owner',pairs]]),()=>target,{getDefOrConfig:()=>({signPrivateFallbackToGroup:enabled})},quiet,'test',{},async()=>{calls.lookup++;return common;},async()=>{calls.master++;},()=>'',calls,privateOk);return {calls,run:()=>instance.notifyOwners([{signed:true}])};}
await test('private-report default does not search or send to groups',async()=>{const h=signHarness();await h.run();assert.equal(h.calls.private,1);assert.equal(h.calls.lookup,0);assert.deepEqual(h.calls.group,[]);});
await test('explicit opt-in falls back to one confirmed group',async()=>{const h=signHarness({enabled:true});await h.run();assert.equal(h.calls.lookup,1);assert.deepEqual(h.calls.group,['100']);});
await test('successful private send never falls back',async()=>{const h=signHarness({enabled:true,privateOk:true});await h.run();assert.equal(h.calls.lookup,0);assert.deepEqual(h.calls.group,[]);});
await test('explicit original group destination is preserved',async()=>{const h=signHarness({target:{groupId:'original'}});await h.run();assert.deepEqual(h.calls.group,['original']);assert.equal(h.calls.private,0);});
await test('opt-in with no confirmed common group sends nowhere else',async()=>{const h=signHarness({enabled:true,common:null});await h.run();assert.deepEqual(h.calls.group,[]);assert.equal(h.calls.master,0);});

// Actual receipt helper must retain QQ official marker only for that adapter.
const receipts=read('utils/privateMsg.js').replace(/^import .*$/m,'').replaceAll('export ','');
const confirmed=new Function('normalizeId',receipts+';return isConfirmedReceipt;')(String);
await test('OneBot success requires real scalar receipt',()=>{assert.equal(confirmed({message_id:'receipt'},{adapter:{name:'OneBotv11'}}),true);assert.equal(confirmed({status:'ok',retcode:0},{adapter:{name:'OneBotv11'}}),false);assert.equal(confirmed({message_id:'receipt',status:'failed'},{adapter:{name:'OneBotv11'}}),false);});
await test('official marker never authorizes OneBot false success',()=>{const r={_astrbot_send_completed:true};assert.equal(confirmed(r,{adapter:{name:'QQOfficial'}}),true);assert.equal(confirmed(r,{adapter:{name:'OneBotv11'}}),false);});

const onlineSource=slice(read('utils/pushStore.js'),'export async function fetchOnlineState (campId, qq) {','\n/**').replace('export ','');
await test('online-state polling opts into global rotation',async()=>{let args;const fn=new Function('ApiService','logger','CODE_PROFILE_HIDDEN','CODE_USER_NOT_EXIST','FETCH_HIDDEN','toInt',onlineSource+';return fetchOnlineState;')({getProfile:async(...a)=>{args=a;return {returnCode:0,data:{roleList:[{gameOnline:1,roleName:'fixture'}]}};}},quiet,-10107,-30032,Symbol('hidden'),x=>Number(x)||0);const status=await fn('camp-fixture','owner-fixture');assert.deepEqual(args,['camp-fixture','owner-fixture',{selfFirst:false}]);assert.equal(status.gameOnline,1);});

// Execute the actual authentication class with synthetic ownership only.
const authSource=slice(read('utils/api.js'),'\nclass CampAuthSession {','\nclass CampTransport {');
const accounts=[{userId:'111',ownerBotUserId:'owner',token:'fixture',userKey:'fixture'},{userId:'222',ownerBotUserId:'second',token:'fixture',userKey:'fixture'},{userId:'333',ownerBotUserId:'third',token:'fixture',userKey:'fixture'}];
const authStore={getAuthCandidates:()=>accounts.map(auth=>({source:'global',label:'fixture',auth})),listGlobalAccountsByOwner:owner=>accounts.filter(x=>x.ownerBotUserId===owner),getAccount:id=>accounts.find(x=>x.userId===id)};
const AuthSession=new Function('authStore','Config','logger','AuthConfigError','toText','maskValue','maskUserId','isUsableAuth','DEFAULT_PUBLIC_KEY','roleIdToCampId',authSource+';return CampAuthSession;')(authStore,{getDefOrConfig:()=>({gameAreaId:'2'})},quiet,Error,x=>x==null?'':String(x),()=> '[masked]',()=> '[masked]',x=>Boolean(x?.token&&x?.userKey),'fixture-key',new Map());
await test('ordinary self-query still prefers only the owner account',()=>{const session=new AuthSession();for(let i=0;i<3;i++)assert.equal(session.candidates('111','owner')[0].auth.userId,'111');});
await test('explicit global option removes fixed-self priority',()=>{const session=new AuthSession();const firsts=[];for(let i=0;i<3;i++)firsts.push(session.candidates('111','',{selfFirst:false})[0].auth.userId);assert.deepEqual(new Set(firsts),new Set(['111','222','333']));});
await test('other requester cannot gain target-self priority',()=>{const session=new AuthSession();for(let i=0;i<3;i++)assert.ok(session.candidates('111','second').every(x=>x.auth.userId!=='111'));});
await test('account-bound operations retain exact account selection',()=>{const session=new AuthSession();for(let i=0;i<3;i++)assert.deepEqual(session.candidatesForAccount('111').map(x=>x.auth.userId),['111']);assert.deepEqual(session.candidatesForAccount('missing'),[]);});
const failed=results.filter(x=>!x.ok);console.log(JSON.stringify({checks:results.length,passed:results.length-failed.length,failed,networkRequests:0,qqMessages:0}));if(failed.length)process.exitCode=1;
