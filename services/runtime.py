"""Materialize the pinned upstream without mixing account state into plugin updates."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import yaml
from .dec10_compat import adapt_exchange_command, adapt_exchange_verification
from .pm2_compat import adapt_pm2
from .ranking_cache import adapt_rank_cache, adapt_rank_status, adapt_hero_rank_status
from .nov27_compat import (adapt_camp_id_guide, adapt_render_background, adapt_hero_list_cache,
                          adapt_endpoint_cache, adapt_private_cache_writes)


def adapt_roster_upload_consent(source: str) -> str:
    """Keep vendor sources exact; bulk sharing needs an independent owner opt-in."""
    anchor = "export async function uploadLocalBindings (force = false) {\n  const cfg = readShareConfig()"
    replacement = """export async function uploadLocalBindings (force = false) {
  // AstrBot: individual opt-in sharing must not silently become full-roster sharing.
  if (Config.getDefOrConfig('config')?.shareRosterUploadEnabled !== true) {
    return { ok: false, skipped: true, message: '未启用全量绑定上报' }
  }
  const cfg = readShareConfig()"""
    if source.count(anchor) != 1:
        raise ValueError('Upstream roster upload consent hook changed')
    return source.replace(anchor, replacement)


def adapt_group_nick_cache(source: str) -> str:
    """Yunzai uses string IDs here; the OneBot bridge caches numeric group IDs."""
    before = "const cached = globalThis.Bot?.gml?.get?.(groupId)"
    after = r"""const numericId = /^\d+$/.test(String(groupId)) ? Number(groupId) : NaN
  const cached = globalThis.Bot?.gml?.get?.(groupId) ||
    (Number.isSafeInteger(numericId) ? globalThis.Bot?.gml?.get?.(numericId) : null)"""
    if source.count(before) != 1:
        raise ValueError('Upstream group nickname cache hook changed')
    return source.replace(before, after)


def adapt_rank_reset_snapshot(source: str) -> str:
    """Only neutralize contradictory same-name snapshots with no known switch result."""
    anchor = """export function formatStarChange (session = {}) {
  const { jobFrom, jobTo, starFrom, starTo, jobNumFrom, jobNumTo } = session
"""
    dependency = "import { rankBand, isRankJump } from './rankTrend.js'"
    marker = '// AstrBot: a non-king tier cannot carry more than five segment stars.'
    if source.count(anchor) != 1 or source.count(dependency) != 1 or marker in source:
        raise ValueError('Upstream rank reset snapshot hook changed')
    guard = """  // AstrBot: a non-king tier cannot carry more than five segment stars.
  // With no cross-tier win/loss signal, a large ID jump is an ambiguous snapshot,
  // not evidence of promotion. Preserve all normal and explicitly decided cases.
  const astrbotSwitchWin = toInt(session.jobSwitchWin)
  const astrbotBandFrom = rankBand(jobFrom)
  const astrbotBandTo = rankBand(jobTo)
  const astrbotNumFrom = toInt(jobNumFrom)
  const astrbotNumTo = toInt(jobNumTo)
  const astrbotConflictingStars =
    (astrbotBandFrom > 0 && astrbotBandFrom < 7 && toInt(starFrom) > 5) ||
    (astrbotBandTo > 0 && astrbotBandTo < 7 && toInt(starTo) > 5)
  if (jobFrom && jobFrom === jobTo && astrbotNumFrom && astrbotNumTo &&
      astrbotNumFrom !== astrbotNumTo && astrbotSwitchWin !== 1 && astrbotSwitchWin !== 2 &&
      astrbotConflictingStars && isRankJump(
        { band: astrbotBandFrom, jobNum: astrbotNumFrom },
        { band: astrbotBandTo, jobNum: astrbotNumTo })) {
    return { text: `段位记录跳变：${jobFrom} ${starFrom} → ${starTo}星（待核对）`, icon: '', tone: 'flat' }
  }
"""
    return source.replace(anchor, anchor + guard)


def adapt_deploy_errors(source: str, helper: Path) -> str:
    """Replace network diagnostics only in the runtime copy; upstream stays exact."""
    replacements = (
        ("""    // 原始错误进日志，别丢 —— 用户看到的是一句人话，排查靠的是这行
    logger?.warn?.(`[deploy] 请求 ${base} 失败：${error?.name} ${error?.message} code=${error?.cause?.code || '-'}`)
    return { ok: false, message: describeNetError(error, base) }""",
         """    // AstrBot: only fixed descriptions and a parsed host may leave this boundary.
    return { ok: false, message: describeNetError(error, base) }""", 'metadata failure'),
        ("""    // 下载阶段超时通常是网络慢或包太大，和「连不上」是两回事，文案分开
    logger?.warn?.(`[deploy] 下载 ${name} 失败：${error?.name} ${error?.message} code=${error?.cause?.code || '-'}`)
    const msg = error?.name === 'TimeoutError'
      ? '下载超时（网络慢或包太大，重试一次）'
      : describeNetError(error, base).replace(/^连不上分发服务/, '下载中断')
    return { ok: false, message: msg }""",
         """    return { ok: false, message: describeNetError(error, base, 'download') }""", 'download failure'),
    )
    for before, after, name in replacements:
        if source.count(before) != 1:
            raise ValueError('Upstream deployment error hook changed: ' + name)
        source = source.replace(before, after)
    # The upstream function is removed, including its raw-message fallback and HTTP advice.
    pattern = (r'^function describeNetError \(error, base\) \{\n.*?^\}'
               r'(?=\n\n/\*\*\n \* 下载代码包到内存。)')
    source, count = re.subn(pattern, '', source, flags=re.MULTILINE | re.DOTALL)
    if count != 1:
        raise ValueError('Upstream deployment error hook changed: network classifier')
    return (f'import {{describeDeployNetworkError as describeNetError}} from '
            f'{json.dumps(helper.resolve().as_uri())};\n' + source)


def adapt_camp_im_photos(source: str) -> str:
    """An avatar-only fallback must not consume a message containing real photos."""
    before = 'if (!pic && image) pic = segment.image(image)'
    after = 'if (!pic && image && !photos.length) pic = segment.image(image)'
    if source.count(before) != 1:
        raise ValueError('Upstream camp image fallback hook changed')
    return source.replace(before, after)


def adapt_private_receipts(source: str) -> str:
    """Recognize only the official bridge's completed-send marker, never fake IDs."""
    before = '(result.retcode === undefined || result.retcode === 0) && pickMessageId(result))'
    after = """(result.retcode === undefined || result.retcode === 0) &&
    (pickMessageId(result) || (api?.adapter?.name === 'QQOfficial' &&
      result._astrbot_send_completed === true)))"""
    if (source.count(before) != 1 or source.count('isConfirmedReceipt(result)') != 2 or
            source.count('export function isConfirmedReceipt (result)') != 1):
        raise ValueError('Upstream private receipt hook changed')
    return (source.replace(before, after)
            .replace('function isConfirmedReceipt (result)', 'function isConfirmedReceipt (result, api)')
            .replace('isConfirmedReceipt(result)', 'isConfirmedReceipt(result, api)'))



def adapt_sign_report_fallback(source: str) -> str:
    """Keep private reports private unless the owner enables common-group fallback."""
    anchor = "        if (!target?.groupId) {\n          // 私聊失败只转到号主的一个随机共同群"
    receipt = 'const receipt = await group.sendMsg([segment.at(owner), image || textFallback])'
    if (source.count(anchor) != 1 or source.count(receipt) != 1 or
            source.count('isConfirmedReceipt(receipt)') != 1):
        raise ValueError('Upstream sign report delivery hook changed')
    gate = """        if (!target?.groupId && Config.getDefOrConfig('config')?.signPrivateFallbackToGroup !== true) {
          logger.warn(`[${PluginName}] 签到私聊报告未确认送达，未开启转群，本轮停止投递`)
          continue
        }
"""
    return source.replace(anchor, gate + anchor).replace(
        'isConfirmedReceipt(receipt)', 'isConfirmedReceipt(receipt, bot)')


def adapt_sign_common_group_membership(source: str) -> str:
    """Never treat a stale cached membership as permission to publish a report."""
    before = """      let members = cache?.get?.(groupId) || cache?.get?.(String(groupId)) || cache?.get?.(normalizeId(groupId))
      if (!members?.size || typeof members.has !== 'function') {
        const group = pickGroupSafe(groupId, sender)
        members = await group?.getMemberMap?.()
      }"""
    after = """      // AstrBot: confirm current membership immediately before group delivery.
      // Old cached presence is not proof that the recipient is still in this group.
      const group = pickGroupSafe(groupId, sender)
      const members = await group?.getMemberMap?.()"""
    if source.count(before) != 1:
        raise ValueError('Upstream common-group membership hook changed')
    return source.replace(before, after)


def prepare_runtime(engine: Path, destination: Path, settings: dict, host_blacklist=()):
    source = engine / 'upstream'
    target = destination / 'plugins/GloryOfKings-Plugin'
    destination.mkdir(parents=True, exist_ok=True)
    manifest = json.loads((engine.parent / 'UPSTREAM.json').read_text(encoding='utf-8'))
    # Only repository-tracked files are copied. data, user config and downloaded servers survive.
    previous_file = destination / 'upstream-files.json'
    previous = json.loads(previous_file.read_text(encoding='utf-8')) if previous_file.exists() else []
    for relative, digest in manifest['files'].items():
        src, dst = source / relative, target / relative
        if src.resolve().is_relative_to(source.resolve()) is False:
            raise ValueError('Invalid upstream path')
        if hashlib.sha256(src.read_bytes()).hexdigest() != digest:
            raise ValueError('Bundled upstream integrity mismatch: ' + relative)
        dst.parent.mkdir(parents=True, exist_ok=True)
        if not dst.exists() or hashlib.sha256(dst.read_bytes()).hexdigest() != digest:
            shutil.copy2(src, dst)
    for relative in set(previous) - set(manifest['files']):
        path = (target / relative).resolve()
        if not path.is_relative_to(target.resolve()) or relative.startswith(('data/', 'config/config/', 'server/', 'server-im/')):
            raise ValueError('Invalid stale source path')
        path.unlink(missing_ok=True)
    previous_file.write_text(json.dumps(list(manifest['files'])), encoding='utf-8')
    pm2 = target / 'utils/pm2.js'
    pm2.write_text(adapt_pm2(pm2.read_text(encoding='utf-8')), encoding='utf-8')
    deploy = target / 'utils/deploy.js'
    deploy.write_text(adapt_deploy_errors(deploy.read_text(encoding='utf-8'), engine / 'deploy-errors.mjs'),
                      encoding='utf-8')
    remote = target / 'utils/remoteAccounts.js'
    text = remote.read_text(encoding='utf-8')
    policy = (engine / 'remote-policy.mjs').resolve().as_uri()
    text = (f'import {{approvedRemote, REMOTE_NOTICE}} from {json.dumps(policy)};\n'
            "import AdapterConfig from '../components/Config.js';\n" + text)
    anchor = '  const accounts = usableGlobalAccounts()'
    if text.count(anchor) != 1:
        raise ValueError('Upstream remote account hook changed')
    text = text.replace(anchor, "  if (!approvedRemote(url, AdapterConfig.getConfig('config').remoteAccountAllowedUrls)) return {ok: false, skipped: 'not-approved', error: REMOTE_NOTICE}\n" + anchor)
    text = text.replace("      method: 'POST',", "      method: 'POST',\n      redirect: 'error',")
    text = text.replace('这个服务设了口令，插件连不上（让对方去掉服务端口令）',
                        '服务要求身份验证。请由服务提供者配置兼容的认证接入；不要关闭公网服务的认证。')
    remote.write_text(text, encoding='utf-8')
    for name in ('watchDeploy.js', 'campImDeploy.js'):
        file = target / 'apps' / name
        text = file.read_text(encoding='utf-8')
        anchor = ('    const probe = await probeControl(url)' if name == 'watchDeploy.js'
                  else '    const probe = await probeRemoteStatus(url)')
        if text.count(anchor) != 1:
            raise ValueError('Upstream remote connection hook changed: ' + name)
        text = f'import {{approvedRemote, REMOTE_NOTICE}} from {json.dumps(policy)};\n' + text
        text = text.replace(anchor, "    if (!approvedRemote(url, Config.getConfig('config').remoteAccountAllowedUrls)) return e.reply(REMOTE_NOTICE, shouldQuote())\n" + anchor)
        file.write_text(text, encoding='utf-8')
    for name in ('campIm.js', 'campFriend.js'):
        file = target/'apps'/name
        text = file.read_text(encoding='utf-8')
        anchor = 'return e.reply(client.sendFailureText(res), shouldQuote())'
        if text.count(anchor) != 1:
            raise ValueError('Upstream IM failure hook changed: '+name)
        helper = (engine/'im-errors.mjs').resolve().as_uri()
        text = f'import {{imSendFailure}} from {json.dumps(helper)};\n'+text
        raw_log = ('    logger.warn(`[营地消息] 回复失败：${JSON.stringify(res).slice(0, 200)}`)' if name == 'campIm.js'
                   else "    logger.warn(`[${PluginName}] 营地私聊失败：${res?.error || '(无)'} ${JSON.stringify(res?.raw || {}).slice(0, 200)}`)")
        if text.count(raw_log) != 1:
            raise ValueError('Upstream private IM log hook changed: '+name)
        text = text.replace(raw_log, "    logger.warn('[营地消息] 未确认投递')")
        file.write_text(text.replace(anchor, 'return e.reply(imSendFailure(res), shouldQuote())'), encoding='utf-8')
    for relative, adapter in (
        ('utils/campIdGuide.js', adapt_camp_id_guide),
        ('apps/campCoin.js', lambda s: adapt_exchange_command(s, engine / 'exchange-confirm.mjs')),
        ('utils/campExchange.js', adapt_exchange_verification),
        ('components/RenderTheme.js', adapt_render_background),
        ('utils/api.js', adapt_endpoint_cache),
        ('utils/safeStore.js', adapt_private_cache_writes),
    ):
        adapted = target / relative
        adapted.write_text(adapter(adapted.read_text(encoding='utf-8')), encoding='utf-8')
    # Keep vendored files byte-exact; apply explicit adapter hooks only to runtime copies.
    for name in ('campImDeploy.js', 'watchDeploy.js'):
        file = target/'apps'/name
        text = file.read_text(encoding='utf-8')
        anchor = '      const startup = restarting'
        if text.count(anchor) != 1:
            raise ValueError('Upstream deployment hook changed: '+name)
        hook = """      await e.reply('正在自动检查并安装服务依赖，请稍候…', shouldQuote())
      const prepared = await gok.call('server_dependencies', {directory: SERVER_DIR})
      if (!prepared.ok) throw new Error(prepared.message)

"""
        if name == 'campImDeploy.js':
            upstream_hook = "      const nodeDependencies = await ensureDependencies({ needWs: true, nodeDir: SERVER_DIR, cfg: cfg(), logger })\n      if (!nodeDependencies.ok) throw new Error(nodeDependencies.messages.join('；'))"
            if text.count(upstream_hook) != 1:
                raise ValueError('Upstream IM dependency hook changed')
            text = text.replace(upstream_hook, '')
        file.write_text(text.replace(anchor, hook+anchor), encoding='utf-8')
    # These two upstream commands change one bot-wide cron, not just this user.
    sign_file = target / 'apps/signIn.js'
    sign = adapt_sign_report_fallback(sign_file.read_text(encoding='utf-8'))
    fallback_file = target / 'utils/signReportFallback.js'
    fallback_file.write_text(adapt_sign_common_group_membership(
        fallback_file.read_text(encoding='utf-8')), encoding='utf-8')
    for method in ('enableAuto', 'disableAuto'):
        anchor = "fnc: '" + method + "'"
        if sign.count(anchor) != 1:
            raise ValueError('Upstream sign cron hook changed: ' + method)
        sign = sign.replace(anchor, anchor + ", permission: 'master'")
    sign = sign.replace('锅巴面板 → 王者荣耀 → 营地签到', 'AstrBot 插件配置 → campSignCron')
    sign_file.write_text(sign, encoding='utf-8')
    im_push = target / 'utils/campImPush.js'
    im_push.write_text(adapt_camp_im_photos(im_push.read_text(encoding='utf-8')),
                       encoding='utf-8')
    private_msg = target / 'utils/privateMsg.js'
    private_msg.write_text(adapt_private_receipts(private_msg.read_text(encoding='utf-8')),
                          encoding='utf-8')
    share_store = target / 'utils/shareStore.js'
    share_store.write_text(adapt_roster_upload_consent(share_store.read_text(encoding='utf-8')),
                           encoding='utf-8')
    for relative, adapter in (
        ('utils/rankStore.js', adapt_rank_cache),
        ('apps/rankList.js', adapt_rank_status),
        ('apps/heroPowerRank.js', lambda s: adapt_hero_rank_status(adapt_hero_list_cache(s))),
    ):
        rank_file = target / relative
        rank_temp = rank_file.with_name(rank_file.name + '.astrbot-tmp')
        rank_temp.write_text(adapter(rank_file.read_text(encoding='utf-8')), encoding='utf-8')
        rank_temp.replace(rank_file)
    push_store = target / 'utils/pushStore.js'
    push_temp = push_store.with_name(push_store.name + '.astrbot-tmp')
    push_temp.write_text(adapt_rank_reset_snapshot(push_store.read_text(encoding='utf-8')),
                         encoding='utf-8')
    push_temp.replace(push_store)
    group_nick = target / 'utils/groupNick.js'
    group_nick.write_text(adapt_group_nick_cache(group_nick.read_text(encoding='utf-8')),
                          encoding='utf-8')
    help_file = target / 'apps/help.js'
    help_source = help_file.read_text(encoding='utf-8')
    for command in ('#开启王者自动签到', '#关闭王者自动签到'):
        anchor = "{ cmd: '" + command + "',"
        if help_source.count(anchor) != 1:
            raise ValueError('Upstream sign help hook changed: ' + command)
        help_source = help_source.replace(anchor, "{ ownerOnly: true, cmd: '" + command + "',")
    help_source = help_source.replace('每天 7:30 也会自动签', '管理员启用后每天 7:30 自动签')
    for label in ('微信', 'QQ'):
        help_source = help_source.replace(label + '扫码登录，自动绑定', label + '扫码登录（私聊），自动绑定')
    help_file.write_text(help_source, encoding='utf-8')
    (destination / 'package.json').write_text('{"type":"module"}', encoding='utf-8')
    # npm dependencies are resolved by loader.mjs for upstream imports.
    for relative, text in {
        'lib/puppeteer/puppeteer.js': f'export {{default}} from {json.dumps((engine / "renderer.mjs").resolve().as_uri())};',
        'lib/common/common.js': 'export default {sleep:ms=>new Promise(r=>setTimeout(r,ms)),makeForwardMsg:async(e,rows)=>({type:"forward",rows:rows.map(message=>({message}))})};',
        'lib/plugins/loader.js': 'export default globalThis.gokTaskLoader;',
        'plugins/other/update.js': '''export class update extends plugin {
          async update(){return this.e.reply(await gok.call('upstream',{}))}
          getPlugin(){return true}
          async getLog(){return await gok.call('upstream',{})}
        }''',
    }.items():
        file = destination / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding='utf-8')
    (target / 'data/user_settings').mkdir(parents=True, exist_ok=True)
    for name, initial in {'UserData.yaml': {}, 'GameRecordPush.yaml': {'pushList': {}},
                          'user_settings.yaml': {}, 'gameStatsPushSettings.yaml': {}}.items():
        file=target/'data'/name
        if not file.exists(): file.write_text(yaml.safe_dump(initial),encoding='utf-8')
    defaults = yaml.safe_load((source / 'config/default_config/config.yaml').read_text(encoding='utf-8'))
    defaults['remoteAccountAllowedUrls'] = []
    defaults['signPrivateFallbackToGroup'] = False
    # New scheduled/social actions are opt-in in AstrBot; existing explicit values survive.
    defaults['campSignCron'] = ''
    defaults['campSignAutoTask'] = False
    # New cross-bot contact sharing is opt-in; never populate the author's endpoint.
    defaults['distUrl'] = ''
    defaults['teamUpEnabled'] = False
    defaults['teamBroadcastGroups'] = []
    defaults['shareRosterUploadEnabled'] = False
    template = yaml.safe_load((target / 'config/default_config/config.yaml').read_text(encoding='utf-8'))
    template['distUrl'] = ''
    template['teamUpEnabled'] = False
    template['teamBroadcastGroups'] = []
    template['shareRosterUploadEnabled'] = False
    template['signPrivateFallbackToGroup'] = False
    (target / 'config/default_config/config.yaml').write_text(
        yaml.safe_dump(template, allow_unicode=True, sort_keys=False), encoding='utf-8')
    config_file = target / 'config/config/config.yaml'
    config_file.parent.mkdir(parents=True, exist_ok=True)
    current = yaml.safe_load(config_file.read_text(encoding='utf-8')) if config_file.exists() else {}
    prior_ui_file = destination / 'last-ui-settings.json'
    prior_ui = json.loads(prior_ui_file.read_text(encoding='utf-8')) if prior_ui_file.exists() else {}
    # Preserve command-side changes when unchanged WebUI defaults are replayed at reload.
    ui = {key: settings.get(key, value) for key, value in defaults.items()}
    for key, value in ui.items():
        if key not in current or key not in prior_ui or value != prior_ui[key]:
            current[key] = value
    config_file.write_text(yaml.safe_dump(current, allow_unicode=True, sort_keys=False), encoding='utf-8')
    auth = yaml.safe_load((source/'config/default_config/auth.yaml').read_text(encoding='utf-8'))
    for key, value in auth.items():
        supplied = settings.get('auth_'+key, value)
        if isinstance(value, dict) and isinstance(supplied, str): supplied=json.loads(supplied)
        auth[key]=supplied
    (config_file.parent/'auth.yaml').write_text(yaml.safe_dump(auth,allow_unicode=True),encoding='utf-8')
    prior_ui_file.write_text(json.dumps(ui, ensure_ascii=False), encoding='utf-8')
    host_file = destination / 'config/config/other.yaml'
    host_file.parent.mkdir(parents=True, exist_ok=True)
    host_file.write_text(yaml.safe_dump({'blackUser': list(host_blacklist)}), encoding='utf-8')
    return target
