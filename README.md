# 一桌

把你的 AI 账号拉进一个群里聊的软件，有 Windows 版，还有 Mac、安卓和 iPhone 的测试版。支持 Muse、ChatGPT（Dot）、小豆、Claude 和 Grok，每个账号单独登录。

一桌是在开源软件的基础上改出来的，许可证和出处见 [NOTICE](NOTICE)。

## 下载安装

到 [Releases](https://github.com/EthanFang8/yizhuo/releases) 下载最新版，还在试用阶段。

- **Windows**：下载 `yizhuo_…_x64-setup.exe`，双击安装。安装包没有代码签名，Windows 可能会弹出提醒。
- **Mac（测试版）**：下载 `yizhuo_…_mac.dmg`，打开后把「一桌」拖进「应用程序」。需要 macOS 14 或更新，Intel 和苹果芯片都能用。
- **安卓（测试版）**：用手机下载 `yizhuo_…_android.apk`，点开安装。需要安卓 7 或更新的 64 位手机。
- **iPhone（测试版）**：下载 `yizhuo_…_ios_unsigned.ipa`，要在电脑上用自己的 Apple 账号签名才能装，免费账号每 7 天要重签一次。

手机的安装步骤写在每一版的下载页里。

Mac 第一次打开会被系统拦下，因为一桌没有购买苹果的开发者签名。放行一次就好：

1. 双击「一桌」，系统说无法验证时点「完成」。
2. 打开「系统设置 → 隐私与安全性」，拉到最下面，点「仍要打开」，输入开机密码。

从 0.1.4 起，有新版时右上角会出现按钮，点了才更新。手机上点了会打开下载页，要自己装。

## 能做什么

- **群聊**：打字就发，输入 `@` 选谁来回答。没 `@` 人时由排第一的成员先接，它可以再 `@` 别人帮忙，不会所有账号一起耗额度。
- **审批**：哪个账号在等你点头，名字旁边会标「等审批」。可以在群里直接批，也可以点进它的主聊天处理，批完回群里。
- **总结**：一轮答完后，点输入框上方的「总结」，请一个成员把大家的回答收成几句，只耗它一个的额度。总结发在群里，下一轮大家都看得到。
- **常用话**：把常发的话存起来，点一下填进输入框，不会直接发。
- **文件**：一次最多 6 个。Muse 单个最大 200MB，手机上和其他成员最大 50MB。谁收不到，加文件时会写明。
- **Claude**：走你电脑上已经装好、登录好的 [Claude Code](https://code.claude.com/docs/en/quickstart)。`@` 它才回答，每次都用你自己的 Claude 额度。它在这里只能聊天，看不到也动不了电脑上的文件。没装或没登录时，软件里会写怎么做。手机上没有 Claude。
- **Grok（测试）**：走你电脑上装好的官方[命令行版 Grok](https://docs.x.ai/build/overview)，现在只支持 1.0 版。`@` 它才回答，每次都用你自己的 Grok 额度，哪档会员能用以官方说明为准。它同样只能聊天，动不了电脑上的文件，也看不了图片。装法写在软件里，登录点一下按钮就行。它不带你在 Grokbot 里的记忆。手机上没有 Grok。真账号和 Mac 都还没试过。
- **单独登录**：每个账号的登录互相隔开，也能单独打开自己的主聊天。
- **三种语言**：简体中文、繁體中文、English，在「设置 → 常规 → 界面语言」里换。

## 使用前要知道

- **账号有风险**：Muse 没有公开的接口，这里走的是非官方方式。平台改动可能让它失效，账号也可能因此受限，请先用不重要的账号试。
- **登录信息存在你自己的电脑或手机上**：没有额外加密，电脑和手机之间不会同步，不要把数据文件夹发给别人（Windows 在 `%APPDATA%\com.ethanfang.yizhuo`，Mac 在 `~/Library/Application Support/com.ethanfang.yizhuo`）。
- **不收集数据**：一桌没有自己的服务器，只会到 GitHub 上查有没有新版。你发的消息会直接发给对应的 AI 平台。
- **没有从属关系**：这是个人项目，和各家 AI 平台、原软件的作者都没有从属关系。

## 遇到问题

在「设置 → 关于与反馈」里看版本号、导出日志，再到 [Issues](https://github.com/EthanFang8/yizhuo/issues) 写一下。Issues 是公开的，请不要贴 Cookie、密码或聊天隐私。

## 现在没有的

- 并行、评审、指挥官这几种群聊方式，只有接力一种
- 其他平台、API 和 Claude、Grok 以外的命令行成员
- 代理池、笔记本、工作流、电脑控制、MCP、微信 / QQ 通道
- 云端账号、账号同步和备份

仓库里还有一些相关的代码，只是没有放出入口。

## 自己打包

需要 Node.js 22 和 Rust。Windows 还要 Visual Studio C++ 生成工具，Mac 还要 Xcode 命令行工具。

```bash
npm ci
# Windows
npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis
# Mac（Intel 和苹果芯片通用）
npm run tauri -- build --target universal-apple-darwin --bundles app
```

安卓和 iPhone 的打包步骤见 [mobile.yml](.github/workflows/mobile.yml)。

## 许可证

[Apache-2.0](LICENSE)。许可证和出处见 [NOTICE](NOTICE)。
