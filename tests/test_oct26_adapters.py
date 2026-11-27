"""Offline update boundaries: credentials, sharing, persisted state and source pins."""
import hashlib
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
commands = importlib.import_module(ROOT.name + '.services.tool_commands')
PIN = '5a317228312f1b0c11e3c925aec66cec29a8c7da'


class October26Adapters(unittest.TestCase):
    def test_all_pinned_sources_match_manifest(self):
        manifest = json.loads((ROOT / 'UPSTREAM.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['commit'], PIN)
        self.assertFalse(manifest.get('patches'))
        for relative, digest in manifest['files'].items():
            with self.subTest(path=relative):
                self.assertFalse(relative.startswith(('config/config/', 'data/', 'server/', 'server-im/')))
                self.assertEqual(hashlib.sha256((ROOT / 'engine/upstream' / relative).read_bytes()).hexdigest(), digest)

    def test_token_import_is_private_and_blocked_from_llm(self):
        for text in ('#王者添加tk', '#王者添加TK 123456 abcdefghijklmnop', '#王者添加tk 123456 abcdefghijklmnop'):
            with self.subTest(command=text):
                self.assertTrue(commands.private_only(text))
                with self.assertRaises(ValueError):
                    commands.normalize(text)
        for text in ('#排位总排名', '#妲己总排名', '#营地QQ全局登录', '#营地wx全局登录'):
            self.assertEqual(commands.normalize(text), text)
        self.assertTrue(commands.private_only('#王者添加tk 123456\nabcdefghijklmnop'))
        self.assertEqual(commands.PRIVATE_NOTICE, '营地好友、消息和隐私功能仅限私聊，请私聊机器人操作。')
        self.assertIn('登录态导入', commands.TOKEN_IMPORT_NOTICE)
        self.assertTrue(commands.TOKEN_IMPORT_RULE.search('#王者添加tk 123456\nabcdefghijklmnop'))

    def test_route_replacement_removes_renew_but_keeps_scan_login(self):
        routes = json.loads((ROOT / 'routes.json').read_text(encoding='utf-8'))
        self.assertEqual(len(routes), 47)
        self.assertEqual(sum(len(a['rules']) for a in routes), 126)
        self.assertNotIn('campRenew.js', {a['file'] for a in routes})
        self.assertFalse((ROOT / 'engine/upstream/apps/campRenew.js').exists())
        schema = json.loads((ROOT / '_conf_schema.json').read_text(encoding='utf-8'))
        self.assertNotIn('campRenewCron', schema)
        account = next(a for a in routes if a['file'] == 'accountManager.js')
        self.assertIn('addCampToken', {r['fnc'] for r in account['rules']})
        self.assertIn('营地QQ全局登录', json.dumps(account, ensure_ascii=False))
        self.assertIn('营地wx全局登录', json.dumps(account, ensure_ascii=False))

    def test_nickname_adaptation_is_runtime_only_and_rejects_drift(self):
        source = (ROOT / 'engine/upstream/utils/groupNick.js').read_text(encoding='utf-8')
        self.assertNotIn('numericId', source)
        adapted = runtime.adapt_group_nick_cache(source)
        self.assertIn('Number.isSafeInteger(numericId)', adapted)
        self.assertIn('gml?.get?.(numericId)', adapted)
        with self.assertRaises(ValueError):
            runtime.adapt_group_nick_cache(source.replace('const cached =', 'const oldCached ='))

    def test_runtime_upgrade_preserves_accounts_cache_config_and_services(self):
        with tempfile.TemporaryDirectory(prefix='gok-oct26-preservation-') as temp:
            destination = Path(temp)
            target = destination / 'plugins/GloryOfKings-Plugin'
            sentinels = {
                'data/auth_pool.json': b'fixture-account-state',
                'data/RankSnapshot.json': b'fixture-ranking-cache',
                'data/BattleArchive.json': b'fixture-battle-cache',
                'server/package.json': b'fixture-watch-service',
                'server-im/package.json': b'fixture-im-service',
                'node_modules/.preserved': b'fixture-dependencies',
            }
            for relative, content in sentinels.items():
                file = target / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(content)
            private = target / 'config/config/config.yaml'
            private.parent.mkdir(parents=True, exist_ok=True)
            private.write_text(yaml.safe_dump({'privateFixture': 'retained', 'shareEnabled': True,
                                             'shareRosterUploadEnabled': True}), encoding='utf-8')
            stale = target / 'apps/campRenew.js'
            stale.parent.mkdir(parents=True, exist_ok=True)
            stale.write_text('old renewal source fixture', encoding='utf-8')
            (destination / 'upstream-files.json').write_text(json.dumps(['apps/campRenew.js']), encoding='utf-8')
            runtime.prepare_runtime(ROOT / 'engine', destination, {})
            self.assertFalse(stale.exists())
            for relative, content in sentinels.items():
                self.assertEqual((target / relative).read_bytes(), content)
            current = yaml.safe_load(private.read_text(encoding='utf-8'))
            self.assertEqual(current['privateFixture'], 'retained')
            # Existing explicit settings survive reloads after their UI snapshot is stored.
            current.update(shareEnabled=True, shareRosterUploadEnabled=True)
            private.write_text(yaml.safe_dump(current), encoding='utf-8')
            runtime.prepare_runtime(ROOT / 'engine', destination, {})
            restored = yaml.safe_load(private.read_text(encoding='utf-8'))
            self.assertIs(restored['shareEnabled'], True)
            self.assertIs(restored['shareRosterUploadEnabled'], True)
            self.assertIn('Number.isSafeInteger(numericId)', (target / 'utils/groupNick.js').read_text(encoding='utf-8'))
            self.assertIn('astrbotConflictingStars', (target / 'utils/pushStore.js').read_text(encoding='utf-8'))
            self.assertIn('shareRosterUploadEnabled !== true', (target / 'utils/shareStore.js').read_text(encoding='utf-8'))

    def test_rank_reset_snapshot_hook_is_exact_and_runtime_only(self):
        source = (ROOT / 'engine/upstream/utils/pushStore.js').read_text(encoding='utf-8')
        self.assertNotIn('astrbotConflictingStars', source)
        adapted = runtime.adapt_rank_reset_snapshot(source)
        self.assertIn('astrbotConflictingStars', adapted)
        self.assertIn('段位记录跳变', adapted)
        for drift in (source.replace('export function formatStarChange (', 'export function changedFormatStarChange ('),
                      source.replace("import { rankBand, isRankJump }", "import { rankBand }"), adapted):
            with self.subTest(drift=drift[:20]):
                with self.assertRaises(ValueError):
                    runtime.adapt_rank_reset_snapshot(drift)

    def test_shared_roster_and_hero_ranking_survive(self):
        source = ROOT / 'engine/upstream'
        for relative in ('apps/rankList.js', 'apps/heroPowerRank.js'):
            text = (source / relative).read_text(encoding='utf-8')
            self.assertIn('await fetchSharedRoster()', text)
            self.assertIn('roster.campIds', text)
        share = (source / 'utils/shareStore.js').read_text(encoding='utf-8')
        self.assertIn('/api/v1/roster', share)
        self.assertIn('headers: shareHeaders(cfg.token)', share)
        schema = json.loads((ROOT / '_conf_schema.json').read_text(encoding='utf-8'))
        self.assertIs(schema['shareRosterUploadEnabled']['default'], False)


if __name__ == '__main__':
    unittest.main()
