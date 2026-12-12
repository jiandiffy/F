#!/usr/bin/env python3
"""Compile the actual app source with an isolated whiteboard regression entry point."""
from pathlib import Path
from native_fixture import compile_fixture
import subprocess
import tempfile
import plistlib
import os

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix="f-whiteboard-tests-") as directory:
    work = Path(directory)
    bundle = work / "WhiteboardTests.app/Contents"
    (bundle / "MacOS").mkdir(parents=True)
    (bundle / "Resources").symlink_to(root / "Resources", target_is_directory=True)
    agent = work / "agent"
    (agent / "sessions").mkdir(parents=True)
    (agent / "settings.json").write_text('{"defaultModel":"test-default","defaultThinkingLevel":"medium"}')
    (bundle / "Info.plist").write_bytes(plistlib.dumps({
        "CFBundleIdentifier": "local.f.whiteboard-tests",
        "CFBundleExecutable": "WhiteboardTests", "CFBundlePackageType": "APPL",
        "PiAgentDir": str(agent),
    }))
    binary = bundle / "MacOS/WhiteboardTests"
    compile_fixture(work, binary, 'project-export', 'whiteboard')
    subprocess.run([str(binary)], check=True, timeout=90, env=dict(os.environ, F_TEST_ROOT=str(work)))
