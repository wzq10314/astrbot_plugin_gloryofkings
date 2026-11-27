"""Fail-closed runtime adaptations for the November vendor update."""


def replace_once(source, before, after, label):
    if source.count(before) != 1:
        raise ValueError('Upstream compatibility hook changed: ' + label)
    return source.replace(before, after)


def adapt_camp_id_guide(source):
    source = replace_once(source, "import { sendCampMiniapp } from './campMiniappSender.js'\n", '', 'camp card transport')
    source = replace_once(source, "import { CAMP_MINIAPP_URL } from './campMiniappDiag.js'", 
                          "const CAMP_MINIAPP_URL = 'https://m.q.qq.com/a/s/1bacb484aaf1419520802da0b1204504'", 'camp official link')
    declaration = 'export async function replyCampIdGuide(e, hint = CAMP_ID_GUIDE_HINT, replyOptions) {'
    main, sep, rest = source.partition(declaration)
    if not sep or 'const outcome = await sendCampMiniapp(e)' not in rest:
        raise ValueError('Upstream camp guide entry changed')
    return main + declaration + '\n  return e.reply(campIdGuidePayload(hint), replyOptions)\n}\n'


def adapt_render_background(source):
    source = replace_once(source, "if (url.username || url.password) return ''",
                          "if (url.protocol !== 'https:' || url.username || url.password) return ''", 'HTTPS background URL')
    return replace_once(source, '    const filename = path.resolve(basePath, source)\n    const st = fs.statSync(filename)',
                        """    const resources = fs.realpathSync(path.join(basePath, 'resources'))
    const filename = fs.realpathSync(path.resolve(basePath, source))
    const relative = path.relative(resources, filename)
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return ''
    const st = fs.statSync(filename)""", 'local background resource boundary')


def adapt_hero_list_cache(source):
    # The upstream cache keys only on campId and loses the API failure/hidden state.
    # Namespace by auth context and selected role; do not read the older unscoped file.
    source = replace_once(source, "import fs from 'node:fs'", "import fs from 'node:fs'\nimport { createHash } from 'node:crypto'\nimport { writeFileAtomic } from '../utils/safeStore.js'", 'hero cache dependencies')
    source = replace_once(source, "'HeroListCache.json'", "'AstrBotHeroListCache-v1.json'", 'hero cache namespace')
    begin = 'function loadHeroListCache () {'
    end = '/** 元流之子五个分身的缩写展开 */'
    prefix, sep, rest = source.partition(begin)
    _, end_sep, suffix = rest.partition(end)
    if not sep or not end_sep or 'async function getHeroListCached (campId, botUserId)' not in rest:
        raise ValueError('Upstream hero cache hook changed')
    return prefix + """const MAX_CACHED_HERO_LISTS = 1000
const MAX_HERO_CACHE_BYTES = 32 * 1024 * 1024
const freshHeroCacheEntry = (item, now) => Number.isFinite(item?.at) && now >= item.at && now - item.at < HERO_LIST_TTL_MS
const compactHeroList = list => list.slice(0, 300).filter(row =>
  row && typeof row.name === 'string' && row.name.length <= 100).map(row => ({
    name: row.name, heroId: Number(row.heroId) || 0, heroFightPower: Number(row.heroFightPower) || 0
  }))

function loadHeroListCache () {
  if (heroListCacheLoaded) return
  heroListCacheLoaded = true
  try {
    const stat = fs.lstatSync(HERO_LIST_CACHE_FILE)
    if (!stat.isFile() || stat.size > MAX_HERO_CACHE_BYTES) return
    const raw = JSON.parse(fs.readFileSync(HERO_LIST_CACHE_FILE, 'utf8'))
    const now = Date.now()
    for (const [key, item] of Object.entries(raw || {})) {
      if (!/^[a-f0-9]{64}$/.test(key) || !freshHeroCacheEntry(item, now) || !Array.isArray(item.list)) continue
      const list = compactHeroList(item.list)
      if (list.length) heroListCache.set(key, { at: item.at, list })
      if (heroListCache.size >= MAX_CACHED_HERO_LISTS) break
    }
  } catch { /* An absent or invalid cache is not successful data. */ }
}

function scheduleSaveHeroListCache () {
  if (heroListSaveTimer) return
  heroListSaveTimer = setTimeout(() => {
    heroListSaveTimer = null
    try {
      const now = Date.now()
      for (const [key, item] of heroListCache) if (!freshHeroCacheEntry(item, now)) heroListCache.delete(key)
      const data = JSON.stringify(Object.fromEntries(heroListCache))
      if (Buffer.byteLength(data) <= MAX_HERO_CACHE_BYTES) writeFileAtomic(HERO_LIST_CACHE_FILE, data, true)
    } catch { logger.error('[英雄战力排名] 本地缓存写入失败') }
  }, 2000)
  heroListSaveTimer.unref?.()
}

async function getHeroListCached (campId, botUserId, roleId) {
  const key = createHash('sha256').update(JSON.stringify([String(campId), String(botUserId || ''), String(roleId)])).digest('hex')
  loadHeroListCache()
  const hit = heroListCache.get(key)
  if (freshHeroCacheEntry(hit, Date.now())) return { list: hit.list }
  if (hit) heroListCache.delete(key)

  const res = await ApiService.getGameHeroList(campId, botUserId)
  if (Number(res?.returnCode) === -10107) return { hidden: true }
  if ((res?.returnCode != null && Number(res.returnCode) !== 0) || !Array.isArray(res?.data?.heroList)) return { queryFailed: true }
  const list = compactHeroList(res.data.heroList)
  if (list.length) {
    if (heroListCache.size >= MAX_CACHED_HERO_LISTS) heroListCache.delete(heroListCache.keys().next().value)
    heroListCache.set(key, { at: Date.now(), list })
    scheduleSaveHeroListCache()
  }
  return { list }
}

""" + end + suffix


def adapt_endpoint_cache(source):
    source = replace_once(source, "import fs from 'node:fs'", "import fs from 'node:fs'\nimport { writeFileAtomic } from './safeStore.js'", 'endpoint cache atomic helper')
    source = replace_once(source, "      const raw = JSON.parse(fs.readFileSync(ENDPOINT_COOLDOWN_FILE, 'utf8'))", """      const stat = fs.lstatSync(ENDPOINT_COOLDOWN_FILE)
      if (!stat.isFile() || stat.size > 65536) return
      const raw = JSON.parse(fs.readFileSync(ENDPOINT_COOLDOWN_FILE, 'utf8'))""", 'endpoint cache read bound')
    source = replace_once(source, '        if (Number(until) > now) this.#endpointCooldownUntil.set(key, Number(until))', """        if (/^\\/[a-z0-9_/.-]{1,160}$/i.test(key) && Number.isFinite(until) && until > now) {
          this.#endpointCooldownUntil.set(key, Math.min(until, now + ENDPOINT_RATE_LIMIT_SILENCE_MS))
        }""", 'endpoint cache entry bounds')
    return replace_once(source, "      fs.writeFileSync(ENDPOINT_COOLDOWN_FILE, JSON.stringify(Object.fromEntries(this.#endpointCooldownUntil)), 'utf8')", """      const now = Date.now()
      for (const [key, until] of this.#endpointCooldownUntil) if (until <= now) this.#endpointCooldownUntil.delete(key)
      writeFileAtomic(ENDPOINT_COOLDOWN_FILE, JSON.stringify(Object.fromEntries(this.#endpointCooldownUntil)), true)""", 'endpoint cache atomic save')


def adapt_private_cache_writes(source):
    source = replace_once(source, "import fs from 'node:fs'", "import fs from 'node:fs'\nimport { randomUUID } from 'node:crypto'", 'private write nonce')
    source = replace_once(source, 'export function writeFileAtomic (filePath, content) {',
                          'export function writeFileAtomic (filePath, content, privateMode = false) {', 'private write option')
    source = replace_once(source, '  const tmpFile = `${filePath}.${process.pid}.tmp`',
                          '  const tmpFile = `${filePath}.${privateMode ? randomUUID() : process.pid}.tmp`', 'private temp filename')
    return replace_once(source, "    fs.writeFileSync(tmpFile, content, 'utf8')",
                        "    fs.writeFileSync(tmpFile, content, privateMode ? {encoding:'utf8', mode:0o600, flag:'wx'} : 'utf8')", 'private cache mode')
