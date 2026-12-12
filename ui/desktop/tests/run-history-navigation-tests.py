#!/usr/bin/env python3
"""Isolated real WebKit history, branch replay, shortcut and project-row checks."""
from pathlib import Path
from native_fixture import compile_fixture
import json
import os
import plistlib
import subprocess
import tempfile
import uuid

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='f-history-navigation-') as temporary:
    work = Path(temporary).resolve()
    agent = work/'agent'
    (agent/'sessions').mkdir(parents=True)
    (agent/'settings.json').write_text(json.dumps({'defaultModel': 'test-model', 'defaultThinkingLevel': 'high'}))
    fake = work/'fake-rpc.py'
    fake.write_text((root/'tests/fake-queue-rpc.py').read_text())
    fake.chmod(0o755)
    bundle = work/'HistoryTests.app/Contents'
    (bundle/'MacOS').mkdir(parents=True)
    (bundle/'Resources').symlink_to(root/'Resources', target_is_directory=True)
    (bundle/'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'local.f.history.'+uuid.uuid4().hex,
        'CFBundleExecutable': 'HistoryTests', 'CFBundlePackageType': 'APPL', 'PiAgentDir': str(agent), 'PiCLIPath': str(fake)}))
    binary = bundle/'MacOS/HistoryTests'
    compile_fixture(work, binary, 'history-navigation')
    subprocess.run([str(binary)], check=True, timeout=60, env=dict(os.environ, F_HISTORY_ROOT=str(work), F_QUEUE_TEST_LOG=str(work/'rpc.jsonl')))
