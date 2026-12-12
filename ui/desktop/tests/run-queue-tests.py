#!/usr/bin/env python3
"""Test the real native queue against a deterministic RPC child; no network or real sessions."""
from pathlib import Path
from native_fixture import compile_fixture
import json
import os
import plistlib
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='f-queue-tests-') as temporary:
    work = Path(temporary)
    project = work / 'project'
    project.mkdir()
    agent = work / 'agent'
    (agent / 'sessions').mkdir(parents=True)
    (agent / 'settings.json').write_text(json.dumps({'defaultModel': 'test-model', 'defaultThinkingLevel': 'high'}))
    fake = work / 'fake-rpc.py'
    fake.write_text((root / 'tests/fake-queue-rpc.py').read_text())
    fake.chmod(0o755)
    bundle = work / 'QueueTests.app/Contents'
    (bundle / 'MacOS').mkdir(parents=True)
    (bundle / 'Resources').symlink_to(root / 'Resources', target_is_directory=True)
    (bundle / 'Info.plist').write_bytes(plistlib.dumps({
        'CFBundleIdentifier': 'local.f.queue-tests', 'CFBundleExecutable': 'QueueTests',
        'CFBundlePackageType': 'APPL', 'PiAgentDir': str(agent), 'PiCLIPath': str(fake),
    }))
    binary = bundle / 'MacOS/QueueTests'
    compile_fixture(work, binary, 'attachment', 'queue')
    subprocess.run([str(binary)], check=True, timeout=45,
                   env=dict(os.environ, F_QUEUE_TEST_ROOT=str(work), F_QUEUE_TEST_LOG=str(work / 'rpc.jsonl')))
