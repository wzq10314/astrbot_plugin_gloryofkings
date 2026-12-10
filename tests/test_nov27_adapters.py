"""Upstream update boundaries; fixture bot only, no login/account mutations."""
import json
import re
import unittest

import test_bridge as core
import test_main as host

ROOT = core.ROOT


class November27Contracts(unittest.TestCase):
    def test_new_help_routes_admitted_without_changing_rule_count(self):
        routes = json.loads((ROOT/'routes.json').read_text('utf-8'))
        self.assertEqual(sum(len(a['rules']) for a in routes), 126)
        sub = next(r for a in routes if a['file']=='help.js' for r in a['rules'] if r['fnc']=='showSubHelp')
        for text in ('#账号帮助', '#主页帮助', '#排行榜帮助', '#王者公告帮助', '#营地帮助', '#开黑帮助', '#营地观战帮助'):
            self.assertRegex(text, re.compile(sub['reg'], re.I))

    def test_only_session_login_is_newly_private(self):
        for text in ('#营地wx全局登录','#营地QQ全局登录','#营地qq全局登录'):
            self.assertTrue(host.commands.private_only(text))
            self.assertEqual(host.commands.private_notice(text), host.commands.SCAN_LOGIN_NOTICE)
        for text in ('#绑定营地 123456','#王者帮助','#排位总排名','#妲己总排名'):
            self.assertFalse(host.commands.private_only(text))

    def test_no_bundled_signed_card_or_packet_sender(self):
        manifest = json.loads((ROOT/'UPSTREAM.json').read_text('utf-8'))
        required = {
            'resources/miniapp/camp.json', 'utils/campMiniappDiag.js', 'utils/campMiniappSender.js',
            'utils/battleVisibility.js', 'test/battleDelay.test.mjs',
            'utils/qqLoginHttp.js', 'test/qqLoginHttp.test.mjs',
        }
        self.assertTrue(required.issubset(manifest['adapter_exclusions']))
        for rel in manifest['adapter_exclusions']:
            self.assertNotIn(rel, manifest['files'])
            self.assertFalse((ROOT/'engine/upstream'/rel).exists())


class November27Worker(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = core.Integration.asyncSetUp
    asyncTearDown = core.Integration.asyncTearDown
    command = core.Integration.command

    async def test_direct_worker_refuses_group_qr_before_browser(self):
        for text in ('#营地wx全局登录','#营地QQ全局登录'):
            result, calls = await self.command(text, group='987654321', master=True)
            self.assertTrue(result['handled'])
            self.assertEqual(result['messages'], [host.commands.SCAN_LOGIN_NOTICE])
            self.assertEqual([action for action, _ in calls], ['send_group_msg'])
