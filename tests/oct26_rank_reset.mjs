import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath,pathToFileURL} from 'node:url';

const canonical=path.resolve(fileURLToPath(new URL('../engine/upstream/',import.meta.url)));
const runtime=path.resolve(process.argv[2] || canonical);
const rank=await import(pathToFileURL(path.join(canonical,'utils/rankTrend.js')));
function load(root){
  const source=fs.readFileSync(path.join(root,'utils/pushStore.js'),'utf8');
  const integer=source.match(/const toInt = value => \{[\s\S]*?\n\}/)?.[0];
  assert.ok(integer,'integer helper boundary changed');
  const a=source.indexOf('export function formatStarChange (');
  const b=source.indexOf('export function formatScoreDelta (',a);
  const c=source.indexOf('const SMALL_RANK_ROMAN =');
  const d=source.indexOf('export function formatDuration (',c);
  assert.ok(a>=0&&b>a&&c>=0&&d>c,'pure source boundary changed');
  return new Function('rankBand','isRankJump',`${integer}\n${source.slice(c,d).replaceAll('export ','')}\n${source.slice(a,b).replaceAll('export ','')}\nreturn formatStarChange;`)(rank.rankBand,rank.isRankJump);
}
const original=load(canonical), adapted=load(runtime), results=[];
const session=o=>({jobFrom:'至尊星耀I',jobTo:'至尊星耀I',starFrom:94,starTo:0,jobNumFrom:26,jobNumTo:16,...o});
function test(name,fn){try{fn();results.push({name,ok:true});}catch(error){results.push({name,ok:false,error:String(error.message)});}}
const unchanged=(name,input)=>test(name,()=>assert.deepEqual(adapted(input),original(input)));
test('unmodified upstream still reproduces the94to0 false promotion',()=>assert.equal(original(session({})).tone,'up'));
test('ambiguous94to0 jump is neutral and asks for verification',()=>{
  const out=adapted(session({}));assert.equal(out.tone,'flat');assert.equal(out.icon,'');
  assert.match(out.text,/记录跳变/);assert.match(out.text,/待核对/);assert.doesNotMatch(out.text,/升段|掉段/);
});
test('contradictory large stars at the ending snapshot are also neutral',()=>assert.equal(adapted(session({starFrom:0,starTo:94})).tone,'flat'));
test('unknown switch result is not fabricated as a decisive win',()=>assert.equal(adapted(session({jobSwitchWin:'unknown'})).tone,'flat'));
unchanged('explicit switch win preserves newest upstream behavior',session({jobSwitchWin:1}));
unchanged('explicit switch loss preserves newest upstream behavior',session({jobSwitchWin:2}));
unchanged('numeric-string decisive result is preserved',session({jobSwitchWin:'1'}));
unchanged('normal5to1 crossing preserves full new tier names',session({starFrom:5,starTo:1}));
unchanged('normal diamond-to-star crossing is unchanged',session({jobFrom:'至尊星耀V',jobTo:'至尊星耀V',starFrom:5,starTo:1,jobNumFrom:15,jobNumTo:22}));
unchanged('different actual tier names preserve major-tier loss',session({jobFrom:'最强王者',jobTo:'至尊星耀V',starFrom:94,starTo:0,jobNumFrom:16,jobNumTo:22}));
unchanged('a one-step tier change is not mistaken for a reset',session({jobNumFrom:25,jobNumTo:26}));
unchanged('same tier identifiers are not intercepted',session({jobNumFrom:26,jobNumTo:26}));
unchanged('king-tier cumulative stars are legitimate',session({jobFrom:'最强王者',jobTo:'最强王者'}));
unchanged('missing identifiers preserve the original fallback',session({jobNumFrom:0}));
unchanged('absent tier name still returns null',session({jobFrom:''}));
const report={passed:results.filter(r=>r.ok).length,failed:results.filter(r=>!r.ok).length,results,
  realExternalRequests:0,upstreamSourcesModified:false};
console.log(JSON.stringify(report));
if(report.failed)process.exitCode=1;
