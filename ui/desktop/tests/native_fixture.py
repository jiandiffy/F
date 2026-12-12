"""Build a native regression executable in the suite's temporary directory."""
from pathlib import Path
import os
import subprocess

DESKTOP = Path(__file__).resolve().parents[1]
ENTRY = '\nlet app = NSApplication.shared\n'


def compile_fixture(work, binary, *cases, inline='', debug=False):
    """Keep extensions in the same Swift file so they can exercise private UI state."""
    main = (DESKTOP / 'main.swift').read_text()
    if main.count(ENTRY) != 1:
        raise RuntimeError('F 的启动入口已变化，请更新测试入口')
    files = [
        *sorted((DESKTOP / 'Core').rglob('*.swift')),
        *sorted((DESKTOP / 'Plugins').glob('*/*.swift')),
        *(DESKTOP / 'tests' / (case + '-regression.swift') for case in cases),
    ]
    source = work / 'main.swift'
    source.write_text('\n'.join([main.split(ENTRY)[0], *(file.read_text() for file in files), inline]))
    # The installed app always uses build.sh's optimized build. These binaries only run assertions.
    flags = ['-O'] if os.environ.get('F_TEST_OPTIMIZE') == '1' and not debug else ['-Onone']
    if debug:
        flags.append('-g')
    subprocess.run(['swiftc', *flags, str(source), '-o', str(binary)], check=True)
