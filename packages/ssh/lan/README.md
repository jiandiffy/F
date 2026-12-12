# 在局域网使用另一台电脑的 F

两台电脑都要安装带有 `f lan` 的 F，并在 F 里登录同一个 ChatGPT 账号、选择同一工作区。双方的 IPv4 地址须属于同一个私有子网。F 只连接你指定的设备，不扫描网络，也不上传项目、画板或登录凭据。

## 首次连接

1. 在接收端检查系统 SSH 服务。Windows 11 使用 [OpenSSH Server](https://learn.microsoft.com/windows-server/administration/openssh/openssh_install_firstuse)，Ubuntu 24.04 使用 [OpenSSH Server](https://documentation.ubuntu.com/server/how-to/security/openssh-server/)，macOS 使用[远程登录](https://support.apple.com/zh-cn/guide/mac-help/mchlp1066/27/mac/27)。仅向信任的局域网和系统用户开放 SSH。
2. 在发送端用系统 SSH 登录接收端的同一个系统用户。首次连接先与接收端核对主机指纹，再确认信任。配置密钥或系统 SSH 代理，让 SSH 无需交互即可登录。不要复制私钥或 F 的登录文件。
3. 接收端打开 F → 局域网 → 本机授权 → 开启授权，或在终端运行 `f lan enable`。此操作允许远端使用当前系统用户的权限执行程序。仅在自己的可信设备上启用。
4. 在发送端运行以下命令。把示例地址和用户名换成接收端的，或使用系统 SSH 配置里的别名。第一条检查接收端的非交互式 SSH 能否找到 F，第二条核对局域网和登录账号。

```sh
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes alice@192.168.1.20 f lan status
f lan ping alice@192.168.1.20
```

如需双向通信，两台电脑都要配置接收端并分别允许对方登录。单向调用时，只在接收端开启授权即可。两端均可使用 `f lan status` 检查当前账号的接收状态。

## 消息、任务和程序

假设系统 SSH 别名 `office` 指向接收端。也可写 `alice@192.168.1.20:2222` 来指定端口。

```sh
f lan send office "请看一下项目目录中的报告。"
f lan ask office "列出当前目录的文件，不做修改。"
f lan exec office git --version
```

接收端运行 `f lan inbox` 查看当前账号最近的 50 条消息，或在 F 的「局域网」里打开「收件箱」。消息保存在接收端 F 数据目录的 `applications/ssh/global/lan` 下，按账号区分。

`ask` 和 `exec` 默认在接收端用户的主目录运行。把 `--cwd` 和对端的绝对路径放在主机名后面即可指定目录。下面两条分别以 Ubuntu 和 Windows 为接收端。

```sh
f lan ask office --cwd /home/alice/project "概括 README 的安装步骤。"
f lan exec office --cwd "C:\Users\alice\project" git status --short
```

`ask` 使用接收端的 F 及其模型额度，可能修改文件。运行前确认任务内容和工作目录。`exec` 将程序名和参数分别传递，返回标准输出、错误输出和退出码。管道、重定向等 shell 语法不会自动展开。Windows 请指定可执行程序。系统 SSH 会话通常无法在已登录的桌面显示窗口。需要交互时使用「系统 SSH 终端」，该入口只使用系统 SSH 权限。

## 关闭和排错

- 运行 `f lan disable` 后，F 会拒绝新的远端请求，保留消息。已开始的操作可能继续执行。切换 ChatGPT 账号后需要重新授权，新授权替换旧授权。要撤销系统登录权限，还需在系统中单独撤销 SSH 授权。
- 主机不可达时，检查防火墙、Wi-Fi 客户端隔离和双方子网掩码。此版本只接受 10.0.0.0/8、172.16.0.0/12、192.168.0.0/16 范围内同一子网的地址，拒绝跳板和代理连接。VPN 等虚拟网卡也可能形成子网。
- SSH 失败时，先运行上面的 `ssh` 检查命令。确认接收端非交互登录后的 PATH 能找到 `f`，并检查启动脚本是否输出额外文字。F 使用[严格的主机密钥检查](https://man.openbsd.org/ssh_config#StrictHostKeyChecking)，不自动信任新主机。
- 单次请求最多 64 KiB，程序标准输出和错误输出各限 1 MiB，F 回答限 1 MiB，接收端超时为 5 分钟。超时、断线后先检查对端的执行结果，避免重复操作。
- F 通过系统 OpenSSH 执行固定命令 `f lan serve`。接收端根据 [SSH_CONNECTION](https://man.openbsd.org/ssh#SSH_CONNECTION) 检查地址。双方用一次性随机数比对登录身份，确认后才发送消息或任务。账号比对用于避免连错账号，系统 SSH 的主机密钥和用户授权负责安全认证。持有该系统用户 SSH 登录权限的人仍可直接使用该用户的系统权限。

## 开发验证

在仓库根目录运行 `node --test packages/ssh/lan/lan.test.mjs`。协议测试使用临时账号和进程管道，系统 SSH 只运行 `-G` 检查配置解析。

仅在一次性 GitHub Actions Ubuntu 24.04 虚拟机上，安装 F 的 deb 包后运行 `bash packages/ssh/lan/tests/ubuntu-openssh.sh`。测试通过 sudo 创建两个隔离网络，验证安装后的 CLI 能通过 OpenSSH 传递消息、运行程序及拒绝异号和已撤销的请求。测试账号和签名密钥在临时目录中生成，不连接真实账号或模型。
