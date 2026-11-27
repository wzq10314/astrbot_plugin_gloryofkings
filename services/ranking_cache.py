"""Exact upstream hooks for honest ranking scope, cached failures and retry cooldowns."""


def _once(source: str, before: str, after: str, name: str) -> str:
    if source.count(before) != 1:
        raise ValueError('Upstream ranking health hook changed: ' + name)
    return source.replace(before, after)


def adapt_rank_cache(source: str) -> str:
    source = _once(source, "    signature: String(snapshot.signature || '')",
                   """    signature: String(snapshot.signature || ''),
    targetSignature: String(snapshot.targetSignature || ''),
    failedCount: Math.max(0, Number(snapshot.failedCount) || 0),
    hiddenCount: Math.max(0, Number(snapshot.hiddenCount) || 0),
    attemptedCount: Math.max(0, Number(snapshot.attemptedCount) || 0)""", 'read cache metadata')
    before = """  const snapshot = readSnapshot()
  const fresh = Date.now() - snapshot.updatedAt < ttl
  // 名单签名没变才吃缓存：隐藏主页/采集失败的号不会进 entries，不能拿「缺人」当重采依据，
  // 否则只要名单里有隐藏号，每次排位都会全量重采
  const sameRoster = signature === null || String(snapshot.signature || '') === String(signature)

  if (!force && fresh && sameRoster && Object.keys(snapshot.entries).length) {
    return { ...snapshot, fromCache: true, failed: 0 }
  }

  // 同一个营地ID可能被多人绑定，去重后只拉一次
  const targets = dedupeTargets()

  // 共享库补进来的号：本机没绑过才加，归属 QQ 只用于回显和「认自己」
  for (const [campId, qq] of extraTargets || []) {
    if (!campId || targets.has(campId)) continue
    targets.set(String(campId), String(qq || ''))
  }
"""
    after = """  const snapshot = readSnapshot()
  const targets = dedupeTargets()
  for (const [campId, qq] of extraTargets || []) {
    if (!campId || targets.has(String(campId))) continue
    targets.set(String(campId), String(qq || ''))
  }
  // AstrBot: a local refresh must not masquerade as a full shared-roster snapshot.
  // Compare the actual requested target set, not successful rows (hidden profiles
  // are legitimate omissions). Old snapshots rebuild once to acquire this key.
  const targetSignature = JSON.stringify([...targets.keys()].map(String).sort())
  const sameTargets = snapshot.targetSignature === targetSignature
  const sameRoster = signature === null || String(snapshot.signature || '') === String(signature)
  const cacheTtl = snapshot.failedCount > 0 ? Math.min(ttl, 5 * 60 * 1000) : ttl
  const fresh = Date.now() - snapshot.updatedAt < cacheTtl
  if (!force && fresh && sameRoster && sameTargets &&
      (Object.keys(snapshot.entries).length || snapshot.failedCount > 0)) {
    return { ...snapshot, fromCache: true, failed: snapshot.failedCount, hidden: snapshot.hiddenCount }
  }
"""
    source = _once(source, before, after, 'scope aware cache')
    return _once(source, "    signature: signature === null ? String(snapshot.signature || '') : String(signature)",
                 """    signature: signature === null ? '' : String(signature),
    targetSignature,
    failedCount: failed,
    hiddenCount: hidden,
    attemptedCount: targets.size""", 'save cache metadata')


def adapt_rank_status(source: str) -> str:
    source = _once(source, '    let rosterSignature = null', """    let rosterSignature = null
    let sharedComplete = false
    let shareWarning = '共享库未就绪，本次仅显示本机可用账号，不代表完整总排名。'""", 'global health state')
    source = _once(source, """      if (roster.ok && roster.campIds.length) {
        for (const campId of roster.campIds) extraTargets.set(String(campId), '')
        rosterSignature = roster.campIds.slice().sort().join(',')
      } else {
        extraTargets = await fetchSharedCampIds(bindings)
      }""", """      if (roster.ok) {
        sharedComplete = true
        shareWarning = ''
        for (const campId of roster.campIds) extraTargets.set(String(campId), '')
        rosterSignature = roster.campIds.slice().sort().join(',')
      } else {
        shareWarning = '共享名单本次获取失败，以下仅为本机及已知账号的可用排名，不代表完整总排名。'
        extraTargets = await fetchSharedCampIds(bindings)
      }""", 'roster failure status')
    source = _once(source, """      signature: rosterSignature,
      scope: '全库',
      isGlobal: true,
      title: `全库${type === 'peak' ? '巅峰分' : '排位'}排行榜`""", """      signature: rosterSignature,
      shareWarning,
      scope: sharedComplete ? '全库' : '可用账号',
      isGlobal: true,
      title: `${sharedComplete ? '全库' : '可用账号'}${type === 'peak' ? '巅峰分' : '排位'}排行榜`""", 'truthful rank title')
    source = _once(source, 'async render(e, { type, force, bindings, extraTargets = null, signature = null, scope, title, isGlobal = false })',
                   "async render(e, { type, force, bindings, extraTargets = null, signature = null, shareWarning = '', scope, title, isGlobal = false })", 'render health input')
    source = _once(source, '    if (!bindings.length && !extraTargets.size) {',
                   '    if (!bindings.length && !extraTargets.size) {\n      if (shareWarning) await e.reply(shareWarning)', 'empty degraded rank warning')
    source = _once(source, '    const needFetch = force || Date.now() - readSnapshot().updatedAt >= SNAPSHOT_TTL',
                   """    const previous = readSnapshot()
    const targetSignature = JSON.stringify([...new Set([
      ...getAllBindings().map(item => String(item.campId)),
      ...(extraTargets ? [...extraTargets.keys()].map(String) : [])
    ])].sort())
    const cacheTtl = previous.failedCount > 0 ? Math.min(SNAPSHOT_TTL, 5 * 60 * 1000) : SNAPSHOT_TTL
    const needFetch = force || previous.targetSignature !== targetSignature ||
      Date.now() - previous.updatedAt >= cacheTtl""", 'refresh waiting notice')
    anchor = '    // campId -> [botUserId, ...]，同一个ID被多人绑定时**全部记下**（用于回显归属 + 认自己）'
    return _once(source, anchor, """    if (shareWarning) await e.reply(shareWarning)
    if (snapshot.failed > 0) {
      await e.reply(`本次有 ${snapshot.failed} 个账号资料未读取成功，排名可能不完整或包含旧数据；可在原命令后加“刷新”重查。`)
    }

""" + anchor, 'partial data warning')


def adapt_hero_rank_status(source: str) -> str:
    source = _once(source, '    if (!roleId) return null', """    if (Number(profile?.returnCode) === -10107) return null
    if (!roleId) return { queryFailed: true }""", 'missing profile failure')
    source = _once(source, '    const heroList = await getHeroListCached(campId, botUserId)', """    const cached = await getHeroListCached(campId, botUserId, roleId)
    if (cached.hidden) return null
    if (cached.queryFailed) return { queryFailed: true }
    const heroList = cached.list""", 'hero list failure')
    source = _once(source, """    logger.debug?.(`[英雄战力排名] 查 ${campId} 失败: ${error.message}`)
    return null""", """    logger.debug?.(`[英雄战力排名] 查 ${campId} 失败: ${error.message}`)
    return { queryFailed: true }""", 'profile failure tracking')
    source = _once(source, '  const targets = new Map(dedupeTargets())', """  const targets = new Map(dedupeTargets())
  let shareWarning = '共享名单本次未取得，以下只包含本机及可用共享战力数据，不代表完整总排名。'""", 'hero roster state')
    source = _once(source, '    if (roster.ok) {\n      for (const campId', "    if (roster.ok) {\n      shareWarning = ''\n      for (const campId", 'hero roster success')
    source = _once(source, '  const rows = []\n  const CONCURRENCY', '  const rows = []\n  let failed = 0\n  const CONCURRENCY', 'hero failure count')
    source = _once(source, """    for (const row of results) if (row) rows.push(row)
  }
  return rows""", """    for (const row of results) {
      if (row?.queryFailed) failed += 1
      else if (row) rows.push(row)
    }
  }
  return { rows, shareWarning, failed }""", 'hero scan result')
    source = _once(source, 'export async function collectRows (heroName) {', 'export async function collectRows (heroName, { force = false } = {}) {', 'hero refresh option')
    source = _once(source, '  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.rows', '  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.rows', 'hero refresh cache bypass')
    source = _once(source, '  const rows = await scanBindings(heroName)', """  const scan = await scanBindings(heroName)
  const rows = scan.rows
  const notices = scan.shareWarning ? [scan.shareWarning] : []
  if (scan.failed) notices.push(`本次有 ${scan.failed} 个账号资料未读取成功，英雄排名可能不完整；可在原命令后加“刷新”重查。`)""", 'hero scan notices')
    source = _once(source, """        })
      }
    }
  }

  // 同一个人可能既被现查到""", """        })
      }
    } else {
      notices.push('共享战力榜本次未取得，以下按可查询到的营地公开资料排序。')
    }
  }

  // 同一个人可能既被现查到""", 'shared hero rank failure')
    source = _once(source, '  const result = merged.slice(0, MAX_ROWS)', """  const result = merged.slice(0, MAX_ROWS)
  Object.defineProperty(result, 'rankingNotices', { value: notices })""", 'hero result health metadata')
    source = _once(source, "reg: '^#(?!排位总排名|巅峰总排名)(.+?)\\\\s*总排名$'", "reg: '^#(?!排位总排名|巅峰总排名)(.+?)\\\\s*总排名\\\\s*(刷新)?$'", 'hero refresh route')
    source = _once(source, ".replace(/\\s*总排名\\s*$/, '')", ".replace(/\\s*总排名\\s*(?:刷新)?$/, '')", 'hero refresh parse')
    source = _once(source, '      rows = await collectRows(heroName)', "      rows = await collectRows(heroName, { force: /总排名\\s*刷新$/.test(e.msg) })", 'hero refresh execution')
    source = _once(source, '    if (!rows.length) {', """    for (const notice of rows.rankingNotices || []) await e.reply(notice, shouldQuote())
    if (!rows.length) {""", 'hero notices before render')
    return source
