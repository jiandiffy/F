# F

F 是一款基于 pi 和 DeepSeek Harness 的 macOS 桌面应用。打开项目文件夹，就可以在对话中处理文件、编辑画板，或让 Agent 修改 F 本身。

点击输入框的回形针，或直接拖入、粘贴图片和文件。发送前可以在文字上方预览并逐个移除，每条消息最多附 6 项。图片随消息发送，普通文件以本机路径提供给 Agent，发送前请保留原文件。SSH 项目仅接收图片附件。

在模型菜单选择 GPT 并登录 ChatGPT。每次登录和每次启动后首次使用 GPT 时，F 会更新该账号的模型清单。也可以在 GPT 菜单点「刷新模型」。更新失败时保留同一账号上次的清单，首次离线使用内置清单。

本机主对话可直接要求 GPT 联网搜索、生成图片，或使用已连接的 ChatGPT 应用。图片保存在当前对话，点击预览可打开原图。应用调用前会显示操作和参数，每次单独确认。可在插件菜单关闭「Codex 工具」。

模型更新和工具需要支持 [App Server](https://developers.openai.com/codex/app-server/) 的本机 Codex CLI。F 会查找 ChatGPT、Codex 的应用包和 Homebrew 安装。可用功能受账号、工作区和客户端版本限制。[生图消耗 Codex 额度](https://developers.openai.com/codex/image-generation/)，不会自动切换到单独计费的 API。

开发时运行 `python3 ui/desktop/tests/check.py input` 可单独检查输入框。其他模块和正式更新流程见[桌面测试](ui/desktop/tests/README.md)。

[EN](README.en.md)

![F 功能演示](ui/demo-hd.webp)
