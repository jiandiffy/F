#!/usr/bin/env python3
"""Test the native file panel against a disposable project; no real user files."""
from pathlib import Path
from native_fixture import compile_fixture
import os
import sys
import json
import plistlib
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='f-file-tests-') as temporary:
    work = Path(temporary).resolve()
    grid = root / 'Resources/file-grid.py'
    csv = work / '范围.csv'
    csv.write_text('列,内容\n1,"a,b"\n' + ('2,行\n' * 500), encoding='utf-8-sig')
    sheet = json.loads(subprocess.check_output([sys.executable, '-I', '-B', grid, csv, '0']))
    assert sheet['rows'][1] == ['1', 'a,b'] and len(sheet['rows']) == 500 and sheet['truncated']
    python = root.parents[1] / 'runtime/office/.venv/bin/python3'
    if python.is_file():
        xlsx = work / 'sheet.xlsx'
        subprocess.run([python, '-I', '-B', '-c',
                        "import sys,openpyxl; book=openpyxl.Workbook(); sheet=book.create_sheet('结果'); "
                        "sheet.append([1,2,'=A1+B1']); book.save(sys.argv[1])", xlsx], check=True)
        book = json.loads(subprocess.check_output([python, '-I', '-B', grid, xlsx, '1']))
        assert book['sheets'][1] == '结果' and book['rows'] == [['1','2','=A1+B1']]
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
