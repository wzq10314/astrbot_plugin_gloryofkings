"""Run from any directory: python tests/run_dec10.py (requires Node and PyYAML)."""
import os, sys, tempfile, subprocess
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT.parent))
from importlib import import_module
prepare=import_module(ROOT.name+'.services.runtime').prepare_runtime
with tempfile.TemporaryDirectory(prefix='gok-dec10-') as tmp:
    actual=prepare(ROOT/'engine',Path(tmp),{})
    env=dict(os.environ,GOK_DEC10_RUNTIME=str(actual))
    def run(*args):subprocess.run(['node',*map(str,args)],env=env,check=True)
    run('--test',ROOT/'tests/dec10_runtime.mjs')
    # Verify upstream's unchanged examples separately from strengthened AstrBot confirmation rules.
    vendor=ROOT/'engine/upstream/test'
    run('--experimental-vm-modules','--test',*(vendor/n for n in ('campExchangeResult.test.mjs','campExchangePosition.test.mjs','watchReply.test.mjs','watchMode.test.mjs')))
    # The vendor fixture still expects an old half-label for an explicit, known
    # tier change; the approved AstrBot behavior names both known tiers and shows promotion.
    # Keep the vendored test intact, and run the platform's expectation in this disposable copy.
    vendor_rank=actual/'test/rankStarChange.test.mjs'
    src=vendor_rank.read_text('utf8'); old="assert.equal(r.text, '至尊星耀I 5 → 1星（升段）')"
    assert src.count(old)==1
    rank=actual/'test/astrbot-dec10-rank.test.mjs'
    rank.write_text(src.replace(old,"assert.equal(r.text, '段位 至尊星耀I → 最强王者（1星）'); assert.equal(r.tone, 'up')"),'utf8')
    run('--experimental-loader',(ROOT/'tests/dec10_push_loader.mjs').as_uri(),'--test',actual/'test/offlineSession.test.mjs',rank,
        actual/'test/pendingBattle.test.mjs',actual/'test/multiGroupNickname.test.mjs')
