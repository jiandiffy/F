#!/usr/bin/env python3
"""Run the real native login terminal against an isolated credential fixture."""
from pathlib import Path
from native_fixture import compile_fixture
import json
import os
import plistlib
import subprocess
import tempfile
import uuid

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='f-provider-login-') as temporary:
    work = Path(temporary).resolve()
    agent = work/'runtime/agent'
    (agent/'bin').mkdir(parents=True)
    (agent/'scripts').mkdir()
    (work/'runtime/node/bin').mkdir(parents=True)
    (work/'runtime/node/bin/node').symlink_to(root.parents[1]/'runtime/node/bin/node')
    (agent/'bin/f').write_text('#!/bin/sh\nexit 0\n')
    (agent/'bin/f').chmod(0o755)
    (work/'data').mkdir()
    (agent/'scripts/provider-auth.mjs').write_text('''import fs from 'node:fs';
import path from 'node:path';
const [action, source] = process.argv.slice(2), file=path.join(process.env.F_USER_DATA_DIRECTORY,source+'.fixture');
if(action==='status'){console.log(JSON.stringify({authenticated:fs.existsSync(file)}));process.exit(0);}
process.stdin.setRawMode(true);process.stdin.resume();console.log('FIXTURE_READY');
process.stdin.on('data',()=>{fs.writeFileSync(file,'fixture');const receipt=process.env.F_LOGIN_RESULT_FILE;fs.mkdirSync(path.dirname(receipt),{recursive:true});fs.writeFileSync(receipt,JSON.stringify({authenticated:true}));process.exit(0);});
''')
    bundle = work/'LoginTests.app/Contents'
    (bundle/'MacOS').mkdir(parents=True)
    (bundle/'Resources').symlink_to(root/'Resources', target_is_directory=True)
    (bundle/'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'local.f.login.'+uuid.uuid4().hex,
        'CFBundleExecutable': 'LoginTests', 'CFBundlePackageType': 'APPL', 'PiCLIPath': str(agent/'bin/f')}))
    binary = bundle/'MacOS/LoginTests'
    compile_fixture(work, binary, 'provider-login')
    subprocess.run([str(binary)], check=True, timeout=60, env=dict(os.environ,
        F_USER_DATA_DIRECTORY=str(work/'data'), PI_CODING_AGENT_DIR=str(work/'data/agent')))
