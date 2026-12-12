# Windows 11 和 Ubuntu 24.04 版 F

从 [GitHub Release](https://github.com/jiandiffy/F/releases/tag/v2026.12.13) 下载对应安装包。每个包都带有 Node 和 F 的运行依赖。此版本未做发行商签名，请从项目发布页下载并核对 SHA-256。

| 系统 | 文件 | 安装 |
| --- | --- | --- |
| Windows 11 x64 | `F-Windows-11-x64-Setup.exe` | 双击安装，在开始菜单打开 F，重新打开终端后可以使用 `f` |
| Ubuntu 24.04 amd64 | `F-Ubuntu-24.04-amd64.deb` | 在下载目录运行 `sudo apt install ./F-Ubuntu-24.04-amd64.deb`，在应用列表打开 F |
| macOS Apple 芯片 | `F-CLI-macOS-arm64.pkg` | 在已有 F 桌面版的电脑上安装配套命令行，使用 `/usr/local/bin/f` |

Windows 和 Ubuntu 版支持 ChatGPT 登录、本机项目、对话续聊、流式回复、停止任务、每条对话独立的 Excalidraw 画板、系统终端和局域网 SSH。macOS 原生版的其他模型、浏览器、邮件、论文、版本和多 Agent 等插件尚未移植。桌面端首次运行会建立一个空项目，也可以选择已有目录。发送任务前关闭当前画板以保存编辑。

[配置局域网 SSH](../../packages/ssh/lan/README.md) 后可从「局域网」发送消息、调用另一台电脑的 F 或运行程序。SSH 仍由操作系统管理。安装 F 不会开启远程登录、改写 SSH 密钥或修改防火墙。请只给可信的系统用户授权。项目、聊天记录、凭据和画板均保留在各自电脑上。

## 本地数据

Windows 默认使用 `%LOCALAPPDATA%\F`，Ubuntu 使用 `$XDG_DATA_HOME/F` 或 `~/.local/share/F`，macOS 继续使用 `~/Library/Application Support/F`。桌面端和命令行共用当前系统用户的 `agent/auth.json`。项目索引在 `desktop/projects.json`，对话摘要与画板在 `boards/<项目名与路径哈希>/conversations/<boardID>/`，Pi 保留原始会话。安装包不会复制开发机的登录或项目数据。

## 构建和验证

用 Node 24、Python 3 和 Git 在原生系统上运行 [F installers](../../.github/workflows/portable.yml)。工作流按锁文件安装依赖，构建 Cordis 与画板，运行 SSH、项目、OAuth 和离线对话检查，再分别使用 Inno Setup 和 dpkg-deb 打包。安装后用 `--self-check` 验证独立空目录下的窗口、对话、授权状态和画板。Ubuntu 另用两个隔离的网络命名空间测试系统 OpenSSH。

macOS 开发可在已有 F 依赖和画板资源的源码目录运行 `python3 ui/desktop/tests/check.py portable`。在 `ui/portable` 安装锁定依赖并执行 `node node_modules/electron/install.js` 后，可用 `npm run check:desktop` 验证界面。在 Apple 芯片上从仓库根目录执行 `python3 ui/portable/build/stage.py` 生成配套 CLI 安装包。
