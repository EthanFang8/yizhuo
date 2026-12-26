**这一版改了什么**

修好手机上没有头像和额度，再加一个「群发」。

- 修好：电脑上看得到 Muse 的头像，手机上还是名字的首字。电脑以前有时只记下头像的网址，没有传过去；现在会先取成图片再传。**电脑要更新到 0.1.16**，手机是 0.1.15 或更新的就行，不用重新扫码。
- 修好：iPhone 上的 Muse 没有额度进度条。现在由电脑把每个号用了多少、哪天重置告诉手机，不会多问 Muse 一次。电脑关着时，手机上写明是多久前的数据。**电脑和手机都要更新到 0.1.16**，不用重新扫码。
- 群发：点聊天页的加号，勾选几个号，写一句话，每个号在自己的私聊里回答。隔几秒发一个，发到第几个看得到，中途能停。没发成的会写明原因，点一下只补这些，已经发出去的不重发。
- 在群里长按头像就能 @ 那个号，电脑上点右键。点一下照旧打开它的私聊。
- 私聊顶上有了那个号的头像。
- 修好：设置里的「导出日志」点了没反应。日志里也写明每个头像走到了哪一步，不带名字、完整网址和登录信息。
- 修好：有些旧的安卓手机上，删掉一个号会把语言这类设置一起清掉。

群发会让每个号各用掉一点额度。

**English**

Fixes missing avatars and usage on the phone, and adds Send to many.

- Fixed: Muse avatars showed on the computer but the phone still had the first letter of the name. The computer sometimes kept only the picture's web address and never sent it. It now fetches the picture first. **Update the computer to 0.1.16**. A phone on 0.1.15 or later is fine, and there's no need to scan again.
- Fixed: Muse accounts on iPhone had no usage bar. The computer now tells the phone how much each account has used and when it resets, without asking Muse again. If the computer is off, the phone shows how old the numbers are. **Update both the computer and the phone to 0.1.16**. No need to scan again.
- Send to many: tap + on the Chats page, pick accounts and write one message. Each one answers in its own chat. Messages go out a few seconds apart, you can see the progress and stop at any time. Anything that wasn't sent shows why, and one tap sends only those.
- Press and hold an avatar in a group to @ that account (right-click on a computer). A tap still opens its own chat.
- Private chats now show the account's avatar at the top.
- Fixed: "Export logs" in Settings did nothing. Logs now also show how far each avatar got, without names, full addresses or sign-in details.
- Fixed: on some older Android phones, removing an account also cleared settings such as the language.

Send to many uses a little of each account's allowance.

**怎么装**

1. 下载下面的 `yizhuo_0.1.16_x64-setup.exe`，双击安装。已经装了 0.1.4 或更新的，点右上角或左边窄栏下面的「有新版」就能更新，账号和聊天都会保留。
2. 安装包没有代码签名，Windows 可能会弹出提醒。文件的校验值在 `SHA256.txt` 里。
3. 打开后点搜索框旁边的 `+` 加账号，再建一个群。

0.1.3 和更早的版本没有更新按钮，这次要手动装，以后就能在软件里更新。

**试用前请知道**

- 先用不重要的账号试。Muse 走的是非官方方式，账号可能因此受限。
- 登录信息存在你自己的电脑或手机上，没有额外加密，不要把数据文件夹发给别人。
- 一桌会到 GitHub 上查有没有新版，不会带上你的账号和聊天。

**遇到问题**

在软件的「设置 → 关于与反馈」里导出日志，再到 [Issues](https://github.com/EthanFang8/yizhuo/issues) 写一下出了什么事。

许可证和出处见 [NOTICE](https://github.com/EthanFang8/yizhuo/blob/main/NOTICE)。
