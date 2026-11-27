"""New upstream receipt and private-fallback boundary; no live accounts or messages."""
import importlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parent))
runtime = importlib.import_module(ROOT.name + '.services.runtime')


class November12Adapters(unittest.TestCase):
    def test_private_fallback_default_is_off_and_schema_is_visible(self):
        schema = json.loads((ROOT / '_conf_schema.json').read_text('utf-8'))
        self.assertIs(schema['signPrivateFallbackToGroup']['default'], False)
        self.assertEqual(schema['signPrivateFallbackToGroup']['type'], 'bool')
        self.assertIn('群成员可见', schema['signPrivateFallbackToGroup']['hint'])
        for enabled in (False, True):
            with self.subTest(enabled=enabled), tempfile.TemporaryDirectory() as tmp:
                runtime.prepare_runtime(ROOT/'engine', Path(tmp), {'signPrivateFallbackToGroup': enabled})
                p = Path(tmp)/'plugins/GloryOfKings-Plugin/config/config/config.yaml'
                self.assertIs(yaml.safe_load(p.read_text('utf-8'))['signPrivateFallbackToGroup'], enabled)

    def test_unknown_signin_drift_fails_before_replacement(self):
        source = (ROOT/'engine/upstream/apps/signIn.js').read_text('utf-8')
        for broken in ('', source*2, source.replace('isConfirmedReceipt(receipt)', 'unknownReceipt(receipt)')):
            with self.subTest(broken=broken[:30]):
                with self.assertRaises(ValueError):
                    runtime.adapt_sign_report_fallback(broken)

    def test_vendor_sources_remain_exact_and_runtime_calls_actual_bot(self):
        p = ROOT/'engine/upstream/apps/signIn.js'
        raw = p.read_bytes()
        adapted = runtime.adapt_sign_report_fallback(raw.decode('utf-8'))
        self.assertIn('isConfirmedReceipt(receipt, bot)', adapted)
        self.assertIn('signPrivateFallbackToGroup !== true', adapted)
        self.assertNotIn('signPrivateFallbackToGroup', raw.decode('utf-8'))
        self.assertEqual(p.read_bytes(), raw)

    def test_registered_and_displayed_versions_agree(self):
        version = yaml.safe_load((ROOT/'metadata.yaml').read_text('utf-8'))['version']
        self.assertIn(f"'王者营地全功能核心 AstrBot 适配', '{version.removeprefix('v')}')", (ROOT/'main.py').read_text('utf-8'))

if __name__ == '__main__':
    unittest.main()
