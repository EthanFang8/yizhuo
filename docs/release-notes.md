**这一版改了什么**

- 电脑和手机的聊天能同步了：电脑上点右上角的「连手机」，手机点右上角加号里的「连电脑」，扫一下二维码。群聊和私聊两边都有，以前聊的也会带过去。
- 新消息自动过来。手机锁屏、电脑关着时错过的，打开就补齐。
- 一句话只由发出的那台去问，另一台显示结果，不会重复耗额度。那边正在回答时，这边也看得到。
- 只同步聊天、群和群公告。账号和登录信息不传，两边的号各自登录。同一个号会自动对上，对不上的会写明在哪台设备上，也可以自己点一下对上。
- 同步要用一个自己的中转，放在你自己的 Cloudflare 上，免费额度够一个人用。「连手机」的窗口里有教程，照着点几下就能搭好。内容先加密再放上去，中转看不到，别人也用不了你的。不搭也能照常用一桌。

单个超过 30MB 的文件不同步，只在原来那台上看。连手机的二维码等于钥匙，不要发给别人。

**English**

- Chats now sync between your computer and phone. Choose "Link phone" at the top right on your computer. On your phone, tap +, choose "Link computer" and scan the QR code. Group chats, private chats and your earlier messages appear on both.
- New messages arrive by themselves. Anything missed while the phone was locked or the computer was off is filled in when you open Yizhuo.
- Only the device you send from asks the question. The other one shows the answer, so no quota is used twice. You can also see when the other device is still waiting for an answer.
- Only chats, groups and pinned notes are synced. Accounts and sign-ins are never sent, so you sign in on each device. The same account is matched automatically. If it can't be matched, Yizhuo shows which device it's on and you can match it yourself.
- Syncing needs a relay of your own on your Cloudflare account. The free plan is enough for one person. The "Link phone" window has a guide, and setup takes a few clicks. Everything is encrypted before it leaves your device, the relay can't read it, and nobody else can use yours. Yizhuo works as before without it.

Files over 30 MB don't sync. The link QR code is a key to your chats, so don't share it.

**怎么装**

1. 下载下面的 `yizhuo_0.1.12_x64-setup.exe`，双击安装。已经装了 0.1.4 或更新的，点右上角的「有新版」就能更新，账号和聊天都会保留。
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
