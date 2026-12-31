import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { pushStore } from './helpers/pushStore.mjs'

const { formatOnlineText, diffOnlineState, resolveOnlineSince, summarizeOfflineSession, hasPendingBattle } = pushStore
const silent = { debug () {}, info () {}, warn () {}, error () {}, mark () {} }
const read = rel => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

function extractMethod (source, name) {
  const match = source.match(new RegExp(`  async ${name}\\s*\\([^]*?\\n  }\\n`))
  assert.ok(match, `must find complete host ${name} method`)
  return match[0]
}

function loadWithGroupNick () {
  const source = read('utils/groupNick.js').match(/export function withGroupNick[^]*?\n}/)
  assert.ok(source, 'must find withGroupNick')
  return new Function(`${source[0].replace(/^export /, '')}; return withGroupNick`)()
}

const withGroupNick = loadWithGroupNick()
const gameSource = read('apps/gameRecordPush.js')
const reportSource = read('apps/battleReport.js')

test('gameRecordPush.send 多群逐群构造文案并复用图片', async () => {
  const sent = []
  const image = { kind: 'image' }
  const groups = {
    g1: { id: 'g1', sendMsg: async message => sent.push({ id: 'g1', message }) },
    g2: { id: 'g2', sendMsg: async message => sent.push({ id: 'g2', message }) }
  }
  const host = vm.runInNewContext(`({${extractMethod(gameSource, 'send')}})`, {
    subGroups: sub => sub.groups,
    logger: silent,
    getLocalImage: async () => '',
    segment: { image: value => value },
    pickGroupSafe: id => groups[id]
  })

  const ok = await host.send('user', { groups: ['g1', 'g2'] }, async (groupId, group) => `${groupId}:${group.id}`, { image })
  assert.equal(ok, true)
  assert.deepEqual(sent.map(item => item.id), ['g1', 'g2'])
  assert.equal(sent[0].message[0], image)
  assert.equal(sent[1].message[0], image)
  assert.equal(sent[0].message[1], 'g1:g1')
  assert.equal(sent[1].message[1], 'g2:g2')
})

test('checkBattle 按每个目标群自己的群名片构造战绩文案', async () => {
  const sent = []
  const groups = { g1: { id: 'g1' }, g2: { id: 'g2' } }
  const host = vm.runInNewContext(`({${extractMethod(gameSource, 'checkBattle')}})`, {
    logger: silent,
    mergeSubState: () => {},
    pickNewBattles: () => [{ gameSeq: 'new', dtEventTime: 200, heroIcon: 'icon' }],
    isFlagOn: () => false,
    readConfig: () => ({ watchHintEnabled: true }),
    formatGamingText: () => '',
    streakMilestone: () => ({ text: '', key: 'win:3' }),
    calcStreak: () => ({ type: 'win', count: 3 }),
    withGroupNick
  })
  host.renderDetail = async () => null
  host.resolveDisplayName = async () => '游戏名'
  host.groupNickOf = async (qq, groupId) => groupId === 'g1' ? '甲群名片' : '乙群名片'
  host.buildBattleMessage = (fresh, list, heroMap, hasImage, name) => `战绩:${name}`
  host.send = async (qq, sub, text) => {
    for (const groupId of ['g1', 'g2']) {
      sent.push(typeof text === 'function' ? await text(groupId, groups[groupId]) : text)
    }
    return true
  }

  const sub = { campId: 'camp', lastGameSeq: 'old', lastGameTime: '100', lastGamingStart: '0' }
  await host.checkBattle('user', sub, 'camp', {
    list: [{ gameSeq: 'new', dtEventTime: 200, heroIcon: 'icon' }],
    isGaming: false
  }, {})
  assert.deepEqual(sent, ['战绩:游戏名（甲群名片）', '战绩:游戏名（乙群名片）'])
})

test('checkOnline 按每个目标群自己的群名片构造上下线文案', async () => {
  const sent = []
  const groups = { g1: { id: 'g1' }, g2: { id: 'g2' } }
  const host = vm.runInNewContext(`({${extractMethod(gameSource, 'checkOnline')}})`, {
    Date,
    diffOnlineState,
    resolveOnlineSince: () => 100,
    summarizeOfflineSession: () => null,
    formatOnlineText,
    hasPendingBattle: () => false,
    withGroupNick,
    mergeSubState: () => {}
  })
  host.resolveDisplayName = async () => '游戏名'
  host.groupNickOf = async (qq, groupId) => groupId === 'g1' ? '甲群名片' : '乙群名片'
  host.send = async (qq, sub, text) => {
    for (const groupId of ['g1', 'g2']) {
      sent.push(typeof text === 'function' ? await text(groupId, groups[groupId]) : text)
    }
    return true
  }

  await host.checkOnline('user', { campId: 'camp', battle: true, lastOnlineState: '0', onlineSince: '' }, { list: [] }, {
    gameOnline: 1,
    onlineTime: 100,
    roleName: ''
  }, 'camp')
  assert.match(sent[0], /游戏名（甲群名片）/)
  assert.match(sent[1], /游戏名（乙群名片）/)
  assert.doesNotMatch(sent[0], /乙群名片/)
  assert.doesNotMatch(sent[1], /甲群名片/)
})

test('groupNickOf 与兜底显示名都读取当前目标群，不会落回首群', async () => {
  const queried = []
  const nickHost = vm.runInNewContext(`({${extractMethod(gameSource, 'groupNickOf')}})`, {
    getNickMap: async (groupId, group) => {
      queried.push({ groupId, group })
      return new Map([['user', groupId === 'g2' ? '乙群名片' : '甲群名片']])
    },
    nickOf: (nickMap, qq) => nickMap?.get(qq) || '',
    pickGroupSafe: id => ({ id })
  })
  const nick = await nickHost.groupNickOf('user', 'g2', { id: 'g2' })
  assert.equal(nick, '乙群名片')
  assert.equal(queried.length, 1)
  assert.equal(queried[0].groupId, 'g2')

  const nameHost = vm.runInNewContext(`({${extractMethod(gameSource, 'resolveDisplayName')}})`, {
    resolveMemberName: async (group, qq) => group?.id || qq,
    pickGroupSafe: id => ({ id })
  })
  assert.equal(await nameHost.resolveDisplayName('user', {}, 'g2', { id: 'g2' }), 'g2')
})

test('个人报告按目标群分别组装群名片和头像', async () => {
  const views = []
  const nickByGroup = {
    g1: new Map([['user', '甲群名片']]),
    g2: new Map([['user', '乙群名片']])
  }
  const loaded = {
    kind: 'daily',
    nowMs: 1000,
    fromSec: 1,
    toSec: 2,
    scopeText: '今日',
    coveredFrom: 0,
    truncated: false,
    report: { count: 1 }
  }
  const host = vm.runInNewContext(`({${extractMethod(reportSource, 'buildViewFromReport')}})`, {
    getNickMap: async groupId => nickByGroup[groupId],
    nickOf: (nickMap, qq) => nickMap?.get(qq) || '',
    withGroupNick,
    buildReportView: (report, opts) => {
      views.push(opts)
      return { roleName: opts.roleName, roleIcon: opts.roleIcon }
    },
    getUserAvatar: async (e, qq, size) => `${e.group_id}.png?${size}`
  })

  const first = await host.buildViewFromReport(loaded, {
    roleName: '游戏名',
    qq: 'user',
    e: { isGroup: true, group_id: 'g1', group: {} }
  })
  const second = await host.buildViewFromReport(loaded, {
    roleName: '游戏名',
    qq: 'user',
    e: { isGroup: true, group_id: 'g2', group: {} }
  })
  assert.equal(first.roleName, '游戏名（甲群名片）')
  assert.equal(second.roleName, '游戏名（乙群名片）')
  assert.equal(first.roleIcon, 'g1.png?100')
  assert.equal(second.roleIcon, 'g2.png?100')
  assert.equal(views.length, 2)
})

test('个人报告定时推送为每个群生成对应图片和文案', async () => {
  const sent = []
  const views = []
  const host = vm.runInNewContext(`({${extractMethod(reportSource, 'pushOne')}})`, {
    LABEL: { daily: '日报' },
    getCurrentId: () => 'camp',
    subGroups: sub => sub.groups,
    pickGroupSafe: id => ({ sendMsg: async message => sent.push({ id, message }) }),
    logger: silent,
    resolveRange: () => ({ scopeText: '今日' }),
    segment: { at: qq => ({ at: qq }) }
  })
  host.loadReport = async () => ({ report: { count: 1 } })
  host.buildViewFromReport = async (loaded, opts) => {
    const card = opts.e.group_id === 'g1' ? '甲群名片' : '乙群名片'
    return { roleName: `游戏名（${card}）`, roleIcon: `${opts.e.group_id}.png`, rangeText: '今日' }
  }
  host.shot = async view => {
    views.push(view)
    return { rendered: view.roleName }
  }

  await host.pushOne('user', { groups: ['g1', 'g2'], roleName: '游戏名', campId: 'camp' }, 'daily')
  assert.equal(sent.length, 2)
  assert.equal(views.length, 2)
  assert.match(sent[0].message[2], /游戏名（甲群名片）/)
  assert.match(sent[1].message[2], /游戏名（乙群名片）/)
  assert.equal(sent[0].message[0].rendered, '游戏名（甲群名片）')
  assert.equal(sent[1].message[0].rendered, '游戏名（乙群名片）')
})
