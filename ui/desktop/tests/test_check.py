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
        self.assertEqual(check.plan(['blender', 'harness']), (['harness'], []))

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

    def test_python_runners_parse(self):
        for file in check.TESTS.glob('*.py'):
            ast.parse(file.read_text(), filename=str(file))


if __name__ == '__main__':
    unittest.main()
