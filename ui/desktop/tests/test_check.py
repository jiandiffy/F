"""The fast path may run local tests, never a release or a real desktop input session."""
import ast
from pathlib import Path
import unittest

import check


class CheckTests(unittest.TestCase):
    def test_attachment_changes_run_one_native_binary(self):
        paths = ['ui/desktop/Core/UI/Composer.swift', 'ui/desktop/Core/UI/AttachmentStrip.swift',
                 'ui/desktop/Core/Agent/PromptAttachments.swift', 'ui/desktop/tests/attachment-regression.swift']
        self.assertEqual(check.plan(paths), (['queue'], []))
        self.assertEqual(check.plan(['chat', 'input', 'ui/desktop/Resources/conversation.js']),
                         (['queue', 'paper-media'], []))

    def test_blender_and_web(self):
        self.assertEqual(check.plan(['packages/blender/agent/render.mjs', 'packages/excalidraw/web/src/toolbar.jsx']),
                         (['blender', 'viewport'], []))
        installed = (check.ROOT / 'packages/blender/agent').is_dir()
        self.assertEqual('blender' in check.TOPICS, installed)
        if installed:
            self.assertEqual(check.plan(['blender', 'harness']), (['harness'], []))
            self.assertEqual(check.plan(['blender', 'runtime/harness/tests/blender.test.mjs']), (['blender'], []))
        else:
            self.assertEqual(check.plan(['blender', 'harness']), (['harness'], ['blender']))

    def test_codex_runs_offline_login_and_tool_fixtures(self):
        paths = ['runtime/agent/scripts/provider-auth.mjs', 'runtime/agent/scripts/gpt-catalog.mjs',
                 'runtime/harness/src/codex/turn.mjs', 'runtime/agent/adapters/sources.ts']
        self.assertEqual(check.plan(paths), (['codex'], []))
        self.assertEqual([Path(p).name for p in check.command('codex')[2:]], ['provider-auth.test.mjs', 'codex.test.mjs'])

    def test_auto_selection_excludes_stress_and_unrelated_agent_suites(self):
        paths = ['ui/desktop/Core/RootView.swift', 'ui/desktop/Core/UI/GlobalComposer.swift',
                 'runtime/harness/src/core/kernel.mjs']
        self.assertEqual(check.plan(paths), (['history-navigation', 'queue', 'unit/kernel.test.mjs'], []))
        self.assertEqual(check.plan(['project-stress']), (['project-stress'], []))

    def test_agent_scope_includes_sdk_and_cross_board_leases_without_pressure_runs(self):
        suites, unknown = check.plan(['packages/agent-bus/agent/control.mjs', 'packages/agent-bus/agent/leases.mjs',
                                      'runtime/concurrency/leases.mjs', 'packages/task-scheduler/agent/index.mjs'])
        self.assertEqual(unknown, [])
        self.assertIn('agent-tools', suites)
        self.assertIn('unit/aios-control.test.mjs', suites)
        self.assertIn('unit/whiteboard-leases.test.mjs', suites)
        self.assertIn('scheduled-commands', suites)
        self.assertEqual(suites.count('unit/aios-leases.test.mjs'), 1)
        self.assertNotIn('unit/aios-adversarial.test.mjs', suites)
        self.assertIn('--test-name-pattern=', check.command('agent-tools')[2])

    def test_unknown_topic_is_reported(self):
        self.assertEqual(check.plan(['typo']), ([], ['typo']))
        with self.assertRaises(ValueError):
            check.command('prepare-update')

    def test_local_targets_resolve_without_release_commands(self):
        for suite in (*check.TOPICS, *check.NATIVE):
            names, unknown = check.plan([suite])
            self.assertFalse(unknown)
            for name in names:
                command = check.command(name)
                for arg in command:
                    self.assertNotIn(Path(arg).name, ('test-cbi.mjs', 'prepare-update.py', 'run-computer-use-tests.py'))
                    if arg.endswith(('.py', '.mjs', '.swift')):
                        self.assertTrue(Path(arg).is_file(), arg)

    def test_swift_matches_release_deployment_target(self):
        args = check.command('swift')
        self.assertTrue(args[args.index('-target') + 1].endswith('-apple-macos11.0'))

    def test_python_runners_parse(self):
        for file in check.TESTS.glob('*.py'):
            ast.parse(file.read_text(), filename=str(file))


if __name__ == '__main__':
    unittest.main()
