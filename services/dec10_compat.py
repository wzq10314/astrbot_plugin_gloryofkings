"""Keep a confirmation tied to one preview, account and conversation."""
import json
from pathlib import Path

def replace_once(src, old, new):
    if src.count(old) != 1:
        raise ValueError('Upstream exchange hook changed: ' + old[:55])
    return src.replace(old, new)

def adapt_exchange_command(source: str, helper: Path) -> str:
    source = f'import {{createExchangeApprovals}} from {json.dumps(helper.resolve().as_uri())};\nconst exchangeApprovals = createExchangeApprovals();\n' + source
    source = replace_once(source, 'view = parseExchange((await apiService.getCampExchange(campId))?.data)', """const offered = await apiService.getCampExchange(campId)
      if (!offered?.data || (offered.returnCode != null && Number(offered.returnCode) !== 0)) throw Error('目录未确认')
      view = parseExchange(offered.data)""")
    source = replace_once(source, '    if (!confirmed) {', """    const stamp = exchangeApprovals.fingerprint(view, gift)
    if (!confirmed && !exchangeApprovals.preview(e, campId, stamp)) {
      return e.reply('商品或目录无法唯一核对，请在营地 App 查看，本次未兑换。', shouldQuote())
    }
    if (!confirmed) {""")
    source = replace_once(source, '    // ⑤ 真兑', """    if (!exchangeApprovals.take(e, campId, stamp)) {
      return e.reply('确认不存在、已过期，或目录发生变化。请在同一会话先发 #营地兑换 编号 重新预览。', shouldQuote())
    }
    try {
    // ⑤ 真兑""")
    source = replace_once(source, '    let res\n', """    // Query again after role lookup, immediately before submitting the single write.
    let fresh
    try {
      const catalog = await apiService.getCampExchange(campId)
      if (!catalog?.data || (catalog.returnCode != null && Number(catalog.returnCode) !== 0)) throw Error('目录未确认')
      fresh = parseExchange(catalog.data)
      const selected = numberGifts(groupByCycle(fresh.gifts)).flatMap(group => group.gifts).find(g => g.no === gift.no)
      if (exchangeApprovals.fingerprint(fresh, selected) !== stamp || !canExchange(selected, fresh.coin).ok) throw Error('目录已变化')
      Object.assign(gift, selected); view = fresh
    } catch {
      return e.reply('提交前目录核对失败或商品已变化；本次未兑换，请重新预览。', shouldQuote())
    }
    let res
""")
    source = replace_once(source, '  }\n\n  /**\n   * 出兑换清单的图', '    } finally { exchangeApprovals.finish(campId) }\n  }\n\n  /**\n   * 出兑换清单的图')
    return source

def adapt_exchange_verification(s: str) -> str:
    return replace_once(s, 'const current = after.gifts.find(', """const duplicates = after.gifts.filter(item => item.gameId === gift.gameId && item.pkgId === gift.pkgId)
    if (duplicates.length !== 1 || duplicates[0].price !== gift.price) return unknown
    const current = after.gifts.find(""")
