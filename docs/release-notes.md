**这一版改了什么**

- 一轮答完后，输入框上方会出现「总结」。点一下，请一个成员把大家的回答收成几句，只耗它一个的额度，可以换人。
- 加了「常用话」：常发的话存起来，点一下填进输入框，不会直接发。
- 加文件时会写明谁收不到。谁都收不到的大文件不让加。
- 群里发长文档，ChatGPT、小豆和 Claude 以前只看得到前 1500 字，现在能看到更多，每份最多约 3.6 万字。
- 群里可以加 Grok 了（测试）。要先在电脑上装官方的命令行版 Grok，用你自己的 Grok 账号登录。官方可能要会员才能用，以官方说明为准。软件里点左上角的 `+`，选「加 Grok（测试）」，照着做就行。它现在只能聊天，看不了图片，只支持官方 1.0 版，手机上没有。还没用真账号试过，Mac 上也没试过。
- 设置里加了「Muse 要权限时自动同意」，默认关着。打开后，有「始终允许」就选它，没有才允许一次。删除、付钱、退出登录、密码这类照样等你点。「始终允许」记在 Muse 那边，关掉开关不会撤回。
- 界面更清爽了：答完的人不再占一行，设置里不常用的收进「更多」，看不懂的话换成了大白话。
- 修了 Windows 上的安装毛病：以前一桌的安装文件夹可能和别的软件共用，选「先卸载」会把那个软件卸掉。现在一桌会自己搬到单独的文件夹，不碰别的软件，账号和聊天都还在。

**English**

- When a round of answers is done, "Sum up" appears above the input box. One member you choose sums up everyone's answers, using only its own quota.
- "Saved lines": keep lines you often send and click to fill them in. They aren't sent until you send them.
- When you add a file, Yizhuo tells you which members won't get it. Files too large for everyone can't be added.
- ChatGPT, Xiaodou and Claude used to see only the first 1,500 characters of a long document in a group. They now see up to about 36,000 per document.
- You can add Grok to a group (test). First install the official Grok command line on your computer and sign in with your own Grok account. xAI may require a paid plan; see the official page. Click `+` at the top left, choose "Add Grok (test)" and follow the steps. It can only chat, can't see images, works only with official version 1.0, and isn't on phones. It hasn't been tried with a real account or on a Mac yet.
- New setting, off by default: "Approve Muse permission requests automatically". It picks "Always allow" when offered, otherwise allows once. Deleting, paying, signing out and passwords still wait for you. Muse remembers "Always allow", so turning the setting off doesn't undo it.
- A cleaner look: members who have finished no longer take up a line, rarely used settings are under "More", and the wording is simpler.
- Fixed a Windows installer problem: Yizhuo could share its folder with another app, and choosing "Uninstall before installing" removed that app. Yizhuo now moves to its own folder and leaves other apps alone. Your accounts and chats stay.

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

许可证和出处见 [NOTICE](https://github.com/EthanFang8/yizhuo/blob/main/NOTICE)。
