import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

assert.ok(process.argv[2], 'Pass the adapted runtime plugin directory')
const ROOT = path.resolve(process.argv[2])
const tests = []
async function load(file, modules) {
  const context = vm.createContext({ Date, Map, Set, Number, JSON, String, console,
    logger: { debug() {}, error() {}, warn() {} },
    plugin: class { constructor(props) { Object.assign(this, props) } },
    setTimeout: () => ({ unref() {} })
  })
  const source = new vm.SourceTextModule(fs.readFileSync(path.join(ROOT, file), 'utf8'), { context })
  await source.link(async name => {
    assert.ok(modules[name], 'Unexpected import: ' + name)
    const entry = modules[name]
    return new vm.SyntheticModule(Object.keys(entry), function () {
      for (const [key, value] of Object.entries(entry)) this.setExport(key, value)
    }, { context })
  })
  await source.evaluate()
  return source.namespace
}

async function rankFixture({ ready = true, roster = { ok: true, campIds: ['100001', '100002'] }, failed = 0 } = {}) {
  const state = { images: [], replies: [], options: [] }
  const bindings = [{ campId: '100001', botUserId: 'fixture-user' }]
  const rank = await load('apps/rankList.js', {
    path: { default: path },
    '../utils/uiRender.js': { default: { screenshot: async (_, data) => { state.images.push(data); return 'fixture-image' } } },
    '#utils': { getImgType: () => 'png', readYamlFile: () => ({}), Button: { rank: () => 'fixture-button', bind: () => 'fixture-bind' }, getUserAvatar: () => '', shouldQuote: () => false,
      isShareReady: () => ready, querySharedBind: async () => ({campIds: []}), fetchSharedRoster: async () => roster, uploadLocalBindings: async () => ({skipped:true}) },
    '../utils/rankStore.js': { getAllBindings: () => bindings, SNAPSHOT_TTL: 12 * 3600000, readSnapshot: () => ({ updatedAt: 0, entries: {}, signature: '' }),
      collectRankData: async options => { state.options.push(options); const entries = Object.fromEntries(['100001', ...options.extraTargets?.keys() || []].map(id => [id, {campId:id}])); return { entries, failed, updatedAt: Date.now() } },
      buildRankList: (entries, _, options) => Object.values(entries).filter(row => options.campIds.includes(row.campId)).map((row, i) => ({...row, index:i+1,botUserId:''})) },
    '../utils/groupNick.js': { getNickMap: async () => new Map(), nickOf: () => '', withGroupNick: nick => nick },
    '../utils/parallel.js': { mapConcurrent: async (rows, callback) => { for(const row of rows) await callback(row) } },
    '#components': { PluginData: '/fixture-only' }
  })
  await new rank.RankList().globalRank({ msg: '#排位总排名', user_id:'fixture-user', isGroup:false, reply: async value => state.replies.push(value) })
  return state
}
{
  const state = await rankFixture()
  assert.equal(state.images[0].total, 2)
  assert.equal(state.images[0].scope, '全库')
  assert.equal(state.options[0].extraTargets.size, 2)
  assert.ok(!state.replies.some(x => typeof x === 'string' && x.includes('不代表完整')))
  tests.push({name:'healthy-roster-real-handler-covers-shared-users',passed:true})
}
for (const options of [{ready:false}, {roster:{ok:false,campIds:[]}}]) {
  const state = await rankFixture(options)
  assert.equal(state.images[0].scope, '可用账号')
  assert.ok(state.replies.some(x => typeof x === 'string' && x.includes('不代表完整总排名')))
  tests.push({name:options.ready===false?'disabled-sharing-not-presented-as-full':'failed-sharing-not-presented-as-full',passed:true})
}
{
  const state = await rankFixture({failed:1})
  assert.ok(state.replies.some(x => typeof x === 'string' && x.includes('1 个账号资料未读取成功')))
  tests.push({name:'partial-profile-failure-visible',passed:true})
}

async function heroFixture({ rosterOk = true, sharedOk = true, failId = '', hiddenId = '' } = {}) {
  const state = { replies: [], images: [], calls:0 }
  const modules = {
    '../utils/uiRender.js': { default: { screenshot: async (_, data) => { state.images.push(data); return 'fixture-image' } } },
    'node:path': {default:path}, 'node:crypto': {createHash},
    'node:fs': {default:{lstatSync:()=>{throw new Error('No persisted fixture')}}},
    '#components': {PluginData:'/fixture-only'},
    '../utils/safeStore.js': {writeFileAtomic:()=>{throw Error('Unexpected fixture write')}},
    '../utils/heroPowerColor.js': {heroPowerColor:()=>''},
    '#utils': { getImgType: () => 'png', shouldQuote: () => false, stripAtText: x => x, fetchSharedRoster: async () => ({ ok:rosterOk,campIds:rosterOk?['100001','100002']:[] }), uploadLocalBindings: async () => ({skipped:true}) },
    '../utils/api.js': { default: { getProfile: async id => { state.calls++; if(id===failId) throw new Error('fixture failure');if(id===hiddenId)return{returnCode:-10107};return { data: {targetRoleId:id,roleList:[{roleId:id,roleName:'Fixture '+id}]} } }, getGameHeroList: async () => ({ data: {heroList:[{name:'妲己',heroFightPower:100,heroId:1}]} }) } },
    '../utils/rankStore.js': {dedupeTargets: () => new Map([['100001','fixture-user']])},
    '../utils/heroPowerShare.js': {isHeroPowerReady:()=>true,queryHeroPowerRank:async()=>({ok:sharedOk,list:[]})}
  }
  const mod=await load('apps/heroPowerRank.js',modules)
  const instance=new mod.HeroPowerRank()
  const event=msg=>({msg,reply:async x=>state.replies.push(x)})
  await instance.rank(event('#妲己总排名'))
  return {state,instance,event}
}
{
  const {state,instance,event}=await heroFixture()
  assert.equal(state.images[0].total,2)
  assert.ok(new RegExp(instance.rule[0].reg).test('#妲己总排名 刷新'))
  assert.ok(!new RegExp(instance.rule[0].reg).test('#排位总排名 刷新'))
  const before=state.calls
  await instance.rank(event('#妲己总排名'))
  assert.equal(state.calls,before)
  await instance.rank(event('#妲己总排名 刷新'))
  assert.equal(state.calls,before*2)
  assert.equal(state.images[2].heroName,'妲己')
  tests.push({name:'hero-global-rows-cache-and-explicit-refresh',passed:true})
}
{
  const {state}=await heroFixture({rosterOk:false,sharedOk:false})
  assert.equal(state.images[0].total,1)
  assert.ok(state.replies.some(x=>typeof x==='string'&&x.includes('不代表完整总排名')))
  assert.ok(state.replies.some(x=>typeof x==='string'&&x.includes('共享战力榜本次未取得')))
  tests.push({name:'hero-degraded-source-warnings',passed:true})
}
{
  const {state}=await heroFixture({failId:'100002'})
  assert.equal(state.images[0].total,1)
  assert.ok(state.replies.some(x=>typeof x==='string'&&x.includes('1 个账号资料未读取成功')))
  tests.push({name:'hero-partial-profile-failure-warning',passed:true})
}
{
  const {state}=await heroFixture({hiddenId:'100002'})
  assert.equal(state.images[0].total,1)
  assert.ok(!state.replies.some(x=>typeof x==='string'&&x.includes('资料未读取成功')))
  tests.push({name:'hero-hidden-profile-not-counted-as-network-failure',passed:true})
}
const result={externalRequests:0,realHandlerSource:true,tests}
console.log(JSON.stringify(result))
