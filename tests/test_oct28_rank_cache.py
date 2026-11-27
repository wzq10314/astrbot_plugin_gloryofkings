"""Offline adapter contract tests; no credentials or external requests."""
import importlib.util
import json
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('ranking_cache_hooks', ROOT / 'services/ranking_cache.py')
HOOKS = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HOOKS)


class RankingHealthTests(unittest.TestCase):
    def test_known_layouts_and_repeated_application_fail_closed(self):
        for relative, function in (
            ('utils/rankStore.js', HOOKS.adapt_rank_cache),
            ('apps/rankList.js', HOOKS.adapt_rank_status),
            ('apps/heroPowerRank.js', HOOKS.adapt_hero_rank_status),
        ):
            with self.subTest(relative=relative):
                source = (ROOT / 'engine/upstream' / relative).read_text('utf-8')
                transformed = function(source)
                self.assertNotEqual(source, transformed)
                with self.assertRaises(ValueError):
                    function(transformed)
                with self.assertRaises(ValueError):
                    function('')

    def test_target_scope_and_failures_persist_without_false_zero(self):
        transformed = HOOKS.adapt_rank_cache((ROOT / 'engine/upstream/utils/rankStore.js').read_text('utf-8'))
        for required in ('targetSignature', 'failedCount: failed', 'hiddenCount: hidden',
                         'attemptedCount: targets.size', 'failed: snapshot.failedCount',
                         'Math.min(ttl, 5 * 60 * 1000)'):
            self.assertIn(required, transformed)
        self.assertNotIn('fromCache: true, failed: 0', transformed)

    def test_hero_refresh_outer_routes_and_llm(self):
        routes = json.loads((ROOT / 'routes.json').read_text('utf-8'))
        rule = next(row for row in routes if row['file'] == 'heroPowerRank.js')['rules'][0]['reg']
        for text in ('#妲己总排名', '#妲己总排名刷新', '#元法总排名 刷新'):
            self.assertRegex(text, rule)
        for text in ('#排位总排名', '#排位总排名 刷新', '#巅峰总排名刷新'):
            self.assertIsNone(re.search(rule, text))
        spec = importlib.util.spec_from_file_location('ranking_tool_commands', ROOT / 'services/tool_commands.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual(module.normalize('妲己总排名 刷新'), '#妲己总排名 刷新')
        self.assertEqual(module.normalize('排位总排名 刷新'), '#排位总排名 刷新')

    def test_hidden_profiles_are_not_reported_as_transport_failures(self):
        transformed = HOOKS.adapt_hero_rank_status((ROOT / 'engine/upstream/apps/heroPowerRank.js').read_text('utf-8'))
        self.assertIn('if (Number(profile?.returnCode) === -10107) return null', transformed)
        self.assertIn('if (cached.hidden) return null', transformed)
        self.assertIn('if (cached.queryFailed) return { queryFailed: true }', transformed)


if __name__ == '__main__':
    unittest.main()
