// Worker-local only. Restarting discards approvals; no tokens or private messages are stored.
export function createExchangeApprovals(now=Date.now) {
  const pending=new Map(), active=new Set();
  const key=(e,camp)=>JSON.stringify([String(e.self_id??''),String(e.user_id),String(e.group_id??''),String(camp)]);
  function fingerprint(view,g) {
    if (!g || !g.pkgId || !g.gameId || !view.activityId || !Number.isSafeInteger(g.price) || g.price<=0 ||
        !Number.isSafeInteger(view.coin) || view.coin<g.price ||
        !Number.isSafeInteger(g.requestPos) || g.requestPos<0 ||
        view.gifts.filter(x=>x.gameId===g.gameId && x.pkgId===g.pkgId).length!==1) return null;
    return JSON.stringify([view.activityId,g.gameId,g.pkgId,g.name,g.price,g.requestPos,g.no,g.pos]);
  }
  return {
    fingerprint,
    preview(e,camp,stamp) {
      const k=key(e,camp); pending.delete(k);
      for(const [id,v] of pending) if(v.until<=now())pending.delete(id);
      if(!stamp)return false;
      if(pending.size>=1024) pending.delete(pending.keys().next().value);
      pending.set(k,{stamp,until:now()+90000});return true;
    },
    take(e,camp,stamp) {
      const k=key(e,camp),v=pending.get(k);pending.delete(k);
      if(!stamp||!v||v.until<=now()||v.stamp!==stamp||active.has(camp))return false;
      active.add(camp);return true;
    },
    finish(camp){active.delete(camp);}
  };
}
