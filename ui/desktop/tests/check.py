#!/usr/bin/env python3
"""Run focused development checks without building, installing or restarting F."""
import argparse
import json
import runpy
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parents[2]
NODE = ROOT / 'runtime/node/bin/node'
HARNESS = ROOT / 'runtime/harness/tests'
NATIVE = ('queue', 'plugin', 'history-navigation', 'file-browser', 'whiteboard', 'viewport',
          'project-stress', 'project-mutation', 'paper-media', 'browser', 'gmail', 'daily-paper',
          'provider-login', 'versions', 'update')
TOPICS = {
    'portable': ('portable',),
    'agent-scope': ('agent-tools', 'unit/aios-bus.test.mjs', 'unit/aios-control.test.mjs',
                    'unit/aios-child-relay-sdk.test.mjs', 'unit/aios-hmr-sdk.test.mjs',
                    'unit/aios-maintenance-integration.test.mjs'),
    'file-leases': ('unit/aios-leases.test.mjs', 'unit/whiteboard-leases.test.mjs'),
    'scheduler': ('unit/task-scheduler.test.mjs', 'scheduled-commands'),
    'input': ('queue',), 'history': ('history-navigation',), 'board': ('viewport',),
    'chat': ('queue', 'paper-media'), 'files': ('file-browser',),
    **({'blender': ('blender',)} if (ROOT / 'packages/blender/agent').is_dir() else {}),
    'harness': ('harness',), 'swift': ('swift',),
    'checks': ('checks',), 'docs': ('docs',), 'codex': ('codex',),
}
PACKAGES = {
    'excalidraw': 'board', 'blender': 'blender', 'daily-papers': 'daily-paper',
    'browser': 'browser', 'gmail': 'gmail', 'versions': 'versions',
    'side-agent': 'plugin', 'ssh': 'plugin', 'terminal': 'plugin',
}


def changed(current=None, target=None):
    """Compare with the last installed snapshot, falling back to Git for an initial checkout."""
    support = Path.home() / 'Library/Application Support/F'
    updates = support / 'updates'
    try:
        update = json.loads((updates / 'last-resume.json').read_text())['id']
        if not update or any(c not in '0123456789abcdef-' for c in update):
            raise ValueError('Invalid update id')
        baseline = json.loads((support / 'maintenance/test-baselines' / (update + '.json')).read_text())
        result = json.loads((updates / update / 'result.json').read_text())
        release = runpy.run_path(str(TESTS.parent / 'scripts/prepare-update.py'))
        app = target or TESTS.parent / 'F.app'
        if (result['success'] and baseline['id'] == update and baseline['root'] == str(ROOT)
                and baseline['artifactSHA256'] == release['helper'].digest_tree(app)):
            if current is None:
                current = {}
                release['source_digest'](current)
            previous = baseline['files']
            return sorted(p for p in previous.keys() | current.keys() if previous.get(p) != current.get(p))
    except (OSError, ValueError, KeyError, TypeError):
        # A new checkout or a rolled-back installation has no matching snapshot.
        pass
    return git_changes()


def git_changes():
    """Include staged, unstaged, deleted and new files without parsing quoted Git names."""
    files = set()
    for args in [('diff', '--no-renames', '--name-only', '-z', 'HEAD'),
                 ('ls-files', '--others', '--exclude-standard', '-z')]:
        result = subprocess.check_output(['git', *args], cwd=ROOT)
        files.update(os.fsdecode(name) for name in result.split(b'\0') if name)
    return sorted(files)


def topic(path):
    if path.startswith(('packages/ssh/lan/', 'runtime/desktop/', 'runtime/agent/portable/', 'ui/portable/')) or path == '.github/workflows/portable.yml':
        return 'portable'
    if path.endswith('.md'):
        return 'docs'
    if path in ('runtime/concurrency/leases.mjs', 'packages/agent-bus/agent/leases.mjs'):
        return 'file-leases'
    if path.startswith('packages/agent-bus/agent/') and Path(path).stem in ('bus', 'control', 'tasks', 'index'):
        return 'agent-scope'
    if path.startswith('packages/blender/agent/') or path == 'runtime/harness/tests/blender.test.mjs':
        return 'blender'
    if path.startswith('packages/task-scheduler/agent/'):
        return 'scheduler'
    if path == 'ui/desktop/Resources/file-grid.py':
        return 'files'
    if path.startswith('ui/desktop/Plugins/'):
        return 'plugin'
    if path.startswith(('runtime/harness/src/codex/', 'runtime/harness/tests/codex.', 'runtime/agent/scripts/codex-',
                        'runtime/agent/scripts/gpt-catalog.', 'runtime/agent/scripts/provider-auth.', 'runtime/agent/adapters/sources.')):
        return 'codex'
    if path.startswith('runtime/agent/') and 'provider' in path:
        return 'provider-login'
    if path == 'runtime/harness/tests/helpers.mjs':
        return 'unit/subagent'
    if path.startswith('runtime/harness/tests/') and path.endswith('.test.mjs'):
        return 'unit/' + Path(path).name
    if path.startswith('packages/') and '/agent/' in path:
        package = path.split('/')[1]
        area = {'agent-bus': 'aios', 'side-agent': 'subagent', 'data-base': 'datasets',
                'browser-use': 'browser', 'excalidraw': 'whiteboard'}.get(package, package)
        return 'unit/' + area if list(HARNESS.glob(area + '*.test.mjs')) else 'unit/kernel'
    if path.startswith('workflows/'):
        return 'unit/workflow'
    if path.startswith('packages/'):
        package = path.split('/')[1]
        if package == 'blender' and '/desktop/' in path:
            return 'plugin'
        return PACKAGES.get(package, 'swift' if path.endswith('.swift') else 'unit/kernel')
    if path.startswith(('runtime/harness/', 'runtime/agent/')):
        if 'maintenance' in path:
            return 'unit/maintenance'
        if 'plugin-hmr' in path:
            return 'unit/plugin-hmr'
        if 'whiteboard' in path:
            return 'unit/whiteboard'
        if 'codebuddy' in path:
            return 'provider-bridge'
        return 'unit/kernel'
    if path.startswith('runtime/recovery/') or path.endswith(('prepare-update.py', 'update-helper.py')):
        return 'update'
    if path.startswith('ui/desktop/Resources/conversation.'):
        return 'paper-media'
    name = Path(path).stem
    if path.startswith('ui/desktop/tests/'):
        if name in ('check', 'test_check', 'run-computer-use-tests'):
            # Real desktop input is reserved for a signed app in prepare-update.
            return 'checks'
        if name == 'project-export-regression':
            return 'whiteboard'
        if name == 'whiteboard-bridge-regression':
            return 'viewport'
        if name == 'remote-agent-regression':
            return 'plugin'
        if name in ('attachment-regression', 'native_fixture', 'fake-queue-rpc'):
            return 'queue'
        if name in ('run-project-stress-tests', 'project-stress-regression'):
            return 'history-navigation'
        for suite in NATIVE:
            if name in ('run-' + suite + '-tests', suite + '-regression'):
                return suite
    if path.endswith('.swift'):
        if name in ('Composer', 'AttachmentStrip', 'PromptQueue', 'PromptAttachments', 'TaskInbox', 'ConversationView'):
            return 'input'
        if name in ('RootView', 'GlobalComposer'):
            return 'history-navigation' if name == 'RootView' else 'queue'
        if name in ('ChatHistory', 'Sidebar'):
            return 'history'
        if '/Files/' in path:
            return 'files'
        return 'swift'
    return None


def plan(targets):
    suites, unknown = [], []
    for target in targets:
        name = target if target in TOPICS or target in NATIVE else topic(target)
        if not name:
            unknown.append(target)
            continue
        if name.startswith('unit/') and not name.endswith('.test.mjs'):
            cases = sorted(HARNESS.glob(name[5:] + '*.test.mjs'))
            names = ['unit/' + case.name for case in cases]
        else:
            names = TOPICS.get(name, (name,))
        for suite in names:
            if suite not in suites:
                suites.append(suite)
    # These suites already compile the complete Swift source in native_fixture.
    if 'swift' in suites and any(name in suites for name in ('queue', 'plugin', 'project-stress', 'history-navigation')):
        suites.remove('swift')
    if 'harness' in suites and 'blender' in suites:
        suites.remove('blender')
    return suites, unknown


def command(suite):
    if suite == 'portable':
        return [str(NODE), '--test', str(ROOT / 'packages/ssh/lan/lan.test.mjs'),
                str(ROOT / 'runtime/agent/portable/portable.test.mjs'),
                str(ROOT / 'ui/portable/tests/workspace.test.mjs')]
    if suite.startswith('unit/'):
        case = suite[5:]
        if Path(case).name != case or not case.endswith('.test.mjs'):
            raise ValueError(suite)
        return [str(NODE), '--test', str(HARNESS / case)]
    if suite == 'agent-tools':
        return [str(NODE), '--test', '--test-name-pattern=^(real SDK|deactivation|newly mounted|unloaded tools)',
                str(HARNESS / 'aios-adversarial.test.mjs')]
    if suite == 'scheduled-commands':
        return [str(NODE), '--test', '--test-name-pattern=^two scheduler processes', str(HARNESS / 'framework.test.mjs')]
    if suite == 'provider-bridge':
        return [str(NODE), '--test', str(ROOT / 'runtime/agent/scripts/test-codebuddy-tool-replay.mjs')]
    if suite == 'docs':
        return ['git', 'diff', '--check', 'HEAD', '--', '*.md']
    if suite == 'checks':
        return [sys.executable, '-B', str(TESTS / 'test_check.py')]
    if suite in NATIVE:
        return [sys.executable, '-B', str(TESTS / f'run-{suite}-tests.py')]
    if suite == 'swift':
        desktop = TESTS.parent
        return ['swiftc', '-typecheck', '-target', os.uname().machine + '-apple-macos11.0', str(desktop / 'main.swift'),
                *map(str, sorted((desktop / 'Core').rglob('*.swift'))),
                *map(str, sorted((desktop / 'Plugins').glob('*/*.swift')))]
    if suite == 'codex':
        return [str(NODE), '--test', str(ROOT / 'runtime/agent/scripts/provider-auth.test.mjs'),
                str(HARNESS / 'codex.test.mjs')]
    if suite in ('blender', 'harness'):
        cases = [HARNESS / 'blender.test.mjs'] if suite == 'blender' else sorted(HARNESS.glob('*.test.mjs'))
        return [str(NODE), '--test', *map(str, cases)]
    raise ValueError(suite)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('targets', nargs='*', help='主题或仓库相对路径，默认读取 Git 改动。主题有 ' +
                        ', '.join([*TOPICS, *NATIVE]))
    parser.add_argument('--list', action='store_true', help='只列出将运行的测试')
    args = parser.parse_args()
    suites, unknown = plan(args.targets or changed())
    if unknown:
        print('未匹配测试的文件或主题', ', '.join(unknown), file=sys.stderr)
        if args.targets:
            return 2
    if not suites:
        # A clean checkout needs no work. Unknown targets must never be reported as tested.
        print('没有匹配的测试')
        return 2 if unknown else 0
    print('本轮检查', ' → '.join(suites), flush=True)
    if args.list:
        return 0
    with tempfile.TemporaryDirectory(prefix='f-check-') as directory:
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1')
        env.pop('F_AGENT_ID', None)
        env.pop('F_PROJECT_STORE', None)
        for key in ('F_BOARD_DIR', 'F_CONVERSATION_DIR', 'F_DATA_DIRECTORY', 'F_TASK_DIRECTORY'):
            env[key] = str(Path(directory) / key)
        for suite in suites:
            start = time.monotonic()
            result = subprocess.run(command(suite), cwd=ROOT, env=env)
            print(suite, '通过' if result.returncode == 0 else '失败', f'{time.monotonic() - start:.1f} 秒', flush=True)
            if result.returncode:
                return result.returncode
    return 2 if unknown else 0


if __name__ == '__main__':
    raise SystemExit(main())
