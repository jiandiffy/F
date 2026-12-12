#!/usr/bin/env python3
"""Test the native file panel against a disposable project; no real user files."""
from pathlib import Path
from native_fixture import compile_fixture
import os
import plistlib
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='f-file-tests-') as temporary:
    work = Path(temporary).resolve()
    bundle = work / 'FileTests.app/Contents'
    (bundle / 'MacOS').mkdir(parents=True)
    (bundle / 'Resources').symlink_to(root / 'Resources', target_is_directory=True)
    (bundle / 'Info.plist').write_bytes(plistlib.dumps({
        'CFBundleIdentifier': 'local.f.file-tests', 'CFBundleExecutable': 'FileTests',
        'CFBundlePackageType': 'APPL',
    }))
    binary = bundle / 'MacOS/FileTests'
    compile_fixture(work, binary, 'file-browser', debug=bool(os.environ.get('F_FILE_TEST_DEBUG')))
    subprocess.run([str(binary)], check=True, timeout=90,
                   env=dict(os.environ, F_FILE_TEST_ROOT=str(work)))
