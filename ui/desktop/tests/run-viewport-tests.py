#!/usr/bin/env python3
"""Real WebKit per-conversation viewport persistence, using temporary front-end output."""
from pathlib import Path
from native_fixture import compile_fixture
import os
import plistlib
import subprocess
import tempfile
import uuid

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='f-viewport-') as temporary:
    work = Path(temporary).resolve()
    bundle = work/'ViewportTests.app/Contents'
    (bundle/'MacOS').mkdir(parents=True)
    resources = bundle/'Resources'
    resources.mkdir()
    for item in (root/'Resources').iterdir():
        if item.name != 'whiteboard':
            (resources/item.name).symlink_to(item, target_is_directory=item.is_dir())
    node = root.parents[1]/'runtime/node/bin/node'
    subprocess.run([str(node), str(root/'tests/whiteboard-bridge-regression.mjs')], check=True)
    subprocess.run([str(node), str(root.parents[1]/'packages/excalidraw/web/node_modules/vite/bin/vite.js'), 'build',
        '--configLoader', 'runner', '--outDir', str(resources/'whiteboard')], cwd=root.parents[1]/'packages/excalidraw/web', check=True)
    (bundle/'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'local.f.viewport.'+uuid.uuid4().hex,
        'CFBundleExecutable': 'ViewportTests', 'CFBundlePackageType': 'APPL'}))
    binary = bundle/'MacOS/ViewportTests'
    compile_fixture(work, binary, 'viewport')
    subprocess.run([str(binary)], check=True, timeout=80, env=dict(os.environ, F_VIEWPORT_ROOT=str(work)))
