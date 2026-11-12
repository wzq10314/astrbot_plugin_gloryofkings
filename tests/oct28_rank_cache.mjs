import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

assert.ok(process.argv[2], 'Pass the adapted runtime plugin directory')
async function load(file) {
  const state = { snapshot: {}, bindings: { 'fixture-owner': { ids: ['100001'], current: 0 } }, calls: [], fail: new Set() }
  const context = vm.createContext({ console, Date, logger: { debug() {}, warn() {} } })
  const sources = {
    path: { default: path },
    './fileUtils.js': { readJsonFile: () => structuredClone(state.snapshot), writeJsonFile: (_, data) => { state.snapshot = structuredClone(data) } },
    './safeStore.js': { quarantineCorrupt: () => { throw new Error('Unexpected corrupt data') } },
    './yamlUtils.js': { readYamlFile: () => state.bindings },
    './blackList.js': { isBlackUser: () => false },
    './api.js': { default: { getProfile: async campId => { state.calls.push(campId); if (state.fail.has(campId)) throw new Error('fixture login temporarily unavailable'); return { returnCode: 0, data: { targetRoleId: campId, roleList: [{ roleId: campId, roleName: 'Fixture ' + campId }], head: { mods: [{ modId: 701, name: '最强王者', param1: JSON.stringify({ rankingStar: 2 }) }] } } } } } },
    './parallel.js': { mapConcurrent: async (items, callback) => { for (const item of items) await callback(item) } },
    './hiddenProfiles.js': { isProfileHidden: () => false },
    '#components': { PluginData: '/fixture-only' }
  }
  const mod = new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file })
  await mod.link(async specifier => {
    assert.ok(sources[specifier], 'Unexpected dependency ' + specifier)
    const exports = sources[specifier]
    return new vm.SyntheticModule(Object.keys(exports), function () { for (const [key, value] of Object.entries(exports)) this.setExport(key, value) }, { context })
  })
  await mod.evaluate()
  return { state, rank: mod.namespace }
}

const globalTargets = () => new Map([['100002', ''], ['100003', '']])
const globalOptions = () => ({ extraTargets: globalTargets(), signature: '100001,100002,100003' })
const count = value => Object.keys(value.entries).length
const results = []

const candidate = path.resolve(process.argv[2], 'utils/rankStore.js')
assert.ok(fs.existsSync(candidate), 'Adapted rankStore runtime file must exist')
if (fs.existsSync(candidate)) {
  {
    const { state, rank } = await load(candidate)
    assert.equal(count(await rank.collectRankData(globalOptions())), 3)
    assert.equal(count(await rank.collectRankData({ force: true })), 1)
    const fixed = await rank.collectRankData(globalOptions())
    assert.equal(fixed.fromCache, false)
    assert.equal(count(fixed), 3)
    const before = state.calls.length
    assert.equal((await rank.collectRankData(globalOptions())).fromCache, true)
    assert.equal(state.calls.length, before)
    results.push({ name: 'scope-change-rebuild-and-unchanged-scope-cache', passed: true })
  }
  {
    const { state, rank } = await load(candidate)
    const first = await rank.collectRankData(globalOptions())
    delete state.snapshot.targetSignature
    const second = await rank.collectRankData(globalOptions())
    assert.equal(second.fromCache, false)
    assert.equal(count(first), count(second))
    results.push({ name: 'legacy-snapshot-rebuilt-once', passed: true })
  }
  {
    const { state, rank } = await load(candidate)
    await rank.collectRankData(globalOptions())
    state.bindings['fixture-owner'].ids.push('100004')
    const changed = await rank.collectRankData(globalOptions())
    assert.equal(changed.fromCache, false)
    assert.equal(count(changed), 4)
    results.push({ name: 'new-local-binding-invalidates-global-cache', passed: true })
  }
  {
    const { state, rank } = await load(candidate)
    state.fail.add('100003')
    const partial = await rank.collectRankData(globalOptions())
    assert.equal(partial.failed, 1)
    assert.equal(count(partial), 2)
    // A failed profile must not cause retry on every command while the scope is unchanged.
    const before = state.calls.length
    const cached = await rank.collectRankData(globalOptions())
    assert.equal(cached.fromCache, true)
    assert.equal(cached.failed, 1)
    assert.equal(state.calls.length, before)
    state.snapshot.updatedAt -= 6 * 60 * 1000
    state.fail.clear()
    const recovered = await rank.collectRankData(globalOptions())
    assert.equal(recovered.fromCache, false)
    assert.equal(count(recovered), 3)
    assert.equal(recovered.failed, 0)
    results.push({ name: 'failure-count-preserved-and-recovered-after-five-minute-cooldown', passed: true })
  }
  {
    const { rank } = await load(candidate)
    await rank.collectRankData(globalOptions())
    const local = await rank.collectRankData({})
    assert.equal(local.fromCache, false)
    assert.equal(count(local), 1)
    const more = await rank.collectRankData({ ...globalOptions(), force: true })
    assert.equal(more.fromCache, false)
    assert.equal(count(more), 3)
    results.push({ name: 'explicit-force-rebuild-and-scope-isolation', passed: true })
  }
  {
    const { state, rank } = await load(candidate)
    state.fail = new Set(['100001', '100002', '100003'])
    const failed = await rank.collectRankData(globalOptions())
    assert.equal(failed.failed, 3)
    assert.equal(count(failed), 0)
    const before = state.calls.length
    const cached = await rank.collectRankData(globalOptions())
    assert.equal(cached.fromCache, true)
    assert.equal(cached.failed, 3)
    assert.equal(state.calls.length, before)
    state.fail.clear()
    const refreshed = await rank.collectRankData({ ...globalOptions(), force: true })
    assert.equal(refreshed.fromCache, false)
    assert.equal(count(refreshed), 3)
    results.push({ name: 'total-failure-cooldown-and-explicit-refresh-recovery', passed: true })
  }
}
const output = { realSourceDependencyMockOnly: true, externalRequests: 0, cases: results }
console.log(JSON.stringify(output))
