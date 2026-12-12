#!/usr/bin/env python3
"""Compile and exercise Gmail UI contracts with isolated preferences and no real mail."""
from pathlib import Path
from native_fixture import compile_fixture
import os
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='f-gmail-native-') as directory:
    work = Path(directory)
    binary = work/'GmailTests'
    compile_fixture(work, binary, 'gmail')
    subprocess.run([str(binary)], check=True, timeout=30, env=dict(os.environ, F_GMAIL_TEST_ROOT=str(work)))
