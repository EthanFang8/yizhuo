**这一版改了什么**

- 一轮答完后，输入框上方会出现「总结」。点一下，请一个成员把大家的回答收成几句，只耗它一个的额度，可以换人。
- 加了「常用话」：常发的话存起来，点一下填进输入框，不会直接发。
- 加文件时会写明谁收不到。谁都收不到的大文件不让加。
- 群里发长文档，ChatGPT、小豆和 Claude 以前只看得到前 1500 字，现在能看到更多，每份最多约 3.6 万字。
- 修了 Windows 上的安装毛病：以前一桌和叠号装在同一个文件夹，装一桌时选「先卸载」会把叠号卸掉。现在一桌会自己搬到单独的文件夹，不碰叠号，账号和聊天都还在。叠号要是已经被卸掉了，更新完一桌再装一次叠号就好。

**English**

- When a round of answers is done, "Sum up" appears above the input box. One member you choose sums up everyone's answers, using only its own quota.
- "Saved lines": keep lines you often send and click to fill them in. They aren't sent until you send them.
- When you add a file, Yizhuo tells you which members won't get it. Files too large for everyone can't be added.
- ChatGPT, Xiaodou and Claude used to see only the first 1,500 characters of a long document in a group. They now see up to about 36,000 per document.
- Fixed a Windows installer problem: Yizhuo shared a folder with Diehao, so choosing "Uninstall before installing" removed Diehao. Yizhuo now moves to its own folder and leaves Diehao alone. Your accounts and chats stay. If Diehao was removed, update Yizhuo first, then install Diehao again.

**怎么装**

1. 下载下面的 `yizhuo_0.1.8_x64-setup.exe`，双击安装。已经装了 0.1.4 或更新的，点右上角的「有新版」就能更新，账号和聊天都会保留。
2. 安装包没有代码签名，Windows 可能会弹出提醒。文件的校验值在 `SHA256.txt` 里。
3. 打开后点左上角的 `+` 加账号，再建一个群。

0.1.3 和更早的版本没有更新按钮，这次要手动装，以后就能在软件里更新。

**试用前请知道**

- 先用不重要的账号试。Muse 走的是非官方方式，账号可能因此受限。
- 登录信息存在你自己的电脑或手机上，没有额外加密，不要把数据文件夹发给别人。
- 一桌会到 GitHub 上查有没有新版，不会带上你的账号和聊天。

**遇到问题**

在软件的「设置 → 关于与反馈」里导出日志，再到 [Issues](https://github.com/EthanFang8/yizhuo/issues) 写一下出了什么事。

一桌由 ldjx7 的开源软件[叠号](https://github.com/ldjx7/multi-agent-account-manager)精简而来，按 Apache-2.0 许可证发布。
