"""Stage the portable edition from tracked resources and locked dependencies."""
from pathlib import Path
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[3]
UI = ROOT / "ui/portable"
OUT = UI / "out"
VERSION = json.loads((UI / "package.json").read_text())["version"]
WIN = sys.platform == "win32"


def write(file, text, mode=0o644):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(text.encode("utf-8"))
    file.chmod(mode)


def tracked(destination, desktop):
    """Exclude home links, application state, user MCP settings and local signing material."""
    source = ["runtime/desktop", "runtime/agent/adapters", "runtime/agent/extensions",
              "runtime/agent/scripts", "runtime/agent/portable", "runtime/agent/package.json",
              "runtime/harness/src", "runtime/harness/package.json", "packages/*/agent/*",
              "packages/ssh/lan/*.mjs", "workflows/engine", "auth/providers.mjs",
              "auth/*/provider.json", "profiles/*/profile.json", "skills"]
    if desktop:
        source += ["ui/portable/host", "ui/portable/renderer", "ui/portable/tests/smoke.mjs",
                   "ui/desktop/Resources/F-1024.png"]
    files = subprocess.check_output(["git", "ls-files", "-s", "-z", "--", *source], cwd=ROOT)
    for record in files.decode().split("\0"):
        if not record:
            continue
        mode, name = record.split("\t", 1)
        if name.endswith(".test.mjs") or "/tests/" in name and name != "ui/portable/tests/smoke.mjs":
            continue
        if mode.startswith("120000"):
            continue
        src, dst = ROOT / name, destination / name
        if src.resolve() != src:
            raise RuntimeError("Unexpected source link: " + name)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    # The board adapter resolves this compatibility entry at mutation time.
    write(destination / "runtime/harness/src/aios/leases.mjs",
          "export * from '../../../../packages/agent-bus/agent/leases.mjs';\n")
    write(destination / "mcp/configs/servers.json", '{"mcpServers": {}}\n')


def stage(destination, desktop):
    tracked(destination, desktop)
    for folder in ("runtime/harness/dist", "runtime/harness/node_modules", "runtime/agent/node_modules"):
        shutil.copytree(ROOT / folder, destination / folder, ignore=shutil.ignore_patterns(
            ".bin", ".package-lock.json", "@tencent-ai", "pi-codebuddy-sdk", "esbuild", "@esbuild"))
    node = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip())
    bindir = destination / "runtime/node/bin"
    bindir.mkdir(parents=True)
    shutil.copyfile(node, bindir / node.name)
    (bindir / node.name).chmod(0o755)
    license_file = next((folder / "LICENSE" for folder in (node.parent, node.parent.parent)
                         if (folder / "LICENSE").is_file()), None)
    if not license_file:
        raise RuntimeError("Node license missing")
    shutil.copyfile(license_file, bindir.parent / "LICENSE")
    (bindir.parent / "LICENSE").chmod(0o644)
    if desktop:
        board = "ui/desktop/Resources/whiteboard"
        shutil.copytree(ROOT / board, destination / board)
        for package in ("pdf-lib", "@pdf-lib", "tslib", "pako"):
            shutil.copytree(UI / "node_modules" / package, destination / "node_modules" / package)
        write(destination / "package.json", json.dumps({"name": "f-desktop", "productName": "F",
              "main": "ui/portable/host/main.mjs", "version": VERSION, "type": "module"}) + "\n")
    for denied in ("runtime/agent/state", "runtime/agent/codebuddy", "auth/deepseek/deepseek-api.md", ".f"):
        if (destination / denied).exists():
            raise RuntimeError("Unexpected private data: " + denied)
    # Test the actual shipped Node, adapter imports, model runtime and skill files.
    case = "runtime/agent/portable/portable.test.mjs"
    shutil.copy2(ROOT / case, destination / case)
    try:
        subprocess.run([str(bindir / node.name), "--test", case], cwd=destination, check=True, timeout=120)
    finally:
        (destination / case).unlink()


def desktop_app(target):
    dist = UI / "node_modules/electron/dist"
    shutil.copytree(dist, target)
    (target / "resources/default_app.asar").unlink()
    (target / ("electron.exe" if WIN else "electron")).rename(target / ("F.exe" if WIN else "F"))
    stage(target / "resources/app", True)


def unix_cli(root, prefix, location):
    write(root / prefix / "bin/f", '#!/bin/sh\nexec "' + location + '/runtime/node/bin/node" "' +
          location + '/runtime/desktop/cli.mjs" "$@"\n', 0o755)


def check_modes(target):
    """Reject executable or resource replacement by non-owners in a system install."""
    for file in [target, *target.rglob("*")]:
        if file.is_symlink() or file.stat().st_mode & 0o022:
            raise ValueError("Unsafe installation permissions: " + str(file.relative_to(target)))


def ubuntu(root):
    target = root / "opt/f-desktop"
    desktop_app(target)
    (target / "chrome-sandbox").chmod(0o4755)
    unix_cli(root, "usr", "/opt/f-desktop/resources/app")
    write(root / "DEBIAN/control", f"""Package: f-desktop
Version: {VERSION}
Architecture: amd64
Maintainer: jiandiffy <142727806+jiandiffy@users.noreply.github.com>
Section: utils
Priority: optional
Depends: libc6, libgtk-3-0t64, libnss3, libxss1, libasound2t64, libgbm1, libnotify4, libxtst6, libatk-bridge2.0-0t64, libdrm2, libxkbcommon0, libx11-xcb1, libsecret-1-0, openssh-client, xdg-utils
Recommends: fonts-noto-cjk, x-terminal-emulator
Description: F desktop and command line for local projects, boards and SSH
""")
    write(root / "usr/share/applications/f-desktop.desktop", """[Desktop Entry]
Name=F
Type=Application
Exec=/opt/f-desktop/F
Icon=/opt/f-desktop/resources/app/ui/desktop/Resources/F-1024.png
Terminal=false
Categories=Development;Utility;
StartupWMClass=F
""")
    check_modes(root)
    subprocess.run(["dpkg-deb", "--root-owner-group", "-Zxz", "-z4", "--build", str(root),
                    str(OUT / "F-Ubuntu-24.04-amd64.deb")], check=True)


def windows(root):
    target = root / "F"
    desktop_app(target)
    cli = target / "cli"
    cli.mkdir()
    framework = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319"
    subprocess.run([str(framework / "csc.exe"), "/nologo", "/target:exe", "/out:" + str(cli / "f.exe"),
                    str(UI / "build/Cli.cs")], check=True)
    compiler = Path(os.environ["ProgramFiles(x86)"]) / "Inno Setup 6/ISCC.exe"
    subprocess.run([str(compiler), "/Qp", "/DReleaseVersion=" + VERSION, "/DSourceRoot=" + str(target),
                    "/O" + str(OUT), str(UI / "build/install.iss")], check=True)


def mac_cli(root):
    prefix = "usr/local"
    location = "/usr/local/lib/f-desktop"
    stage(root / location[1:], False)
    unix_cli(root, prefix, location)
    subprocess.run(["pkgbuild", "--root", str(root), "--identifier", "com.jiandiffy.f.cli",
                    "--version", VERSION, str(OUT / "F-CLI-macOS-arm64.pkg")], check=True)


if __name__ == "__main__":
    os.chdir(ROOT)
    OUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="f-build-") as tmp:
        {"win32": windows, "linux": ubuntu, "darwin": mac_cli}[sys.platform](Path(tmp))
