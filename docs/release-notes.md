**这一版改了什么**

手机连电脑，扫一下就行，不用再搭中转。

- 同一个 WiFi 直接连：电脑上点左下角的「连手机」，手机点右上角加号里的「连电脑」扫码，电脑上核对设备名字和四位数，点「连接」。不用任何账号。
- 登录一起带过去：Muse、小豆、ChatGPT 的号不用在手机上一个个重新登录。只在这个 WiFi 里加密传给那台手机，不上网，也不放进中转。带了哪些号会列出来，不想带就去掉那个勾。
- 连上以后，电脑开着一桌、手机连着家里的 WiFi 就自动同步，在外面发的回家后补上。
- 在外面也要同步的，照旧用自己的中转，在「连手机」窗口的「不在同一个 WiFi 也要同步」里。走中转只同步聊天，不带登录。
- 刚装好时，聊天列表会写明下一步做什么：还没加号、号没登录、快捷键被占用，都直接告诉你去哪里弄。
- 安卓：换壁纸颜色之类的情况下，系统会把一桌的窗口重开，以前这时按返回会闪退，修好了。

Claude 和 Grok 只能在电脑上用，手机上看得到它们说的话。个别号可能会要你在手机上再登录一次，ChatGPT 过几天也会，在手机上登录就好。电脑弹窗问要不要允许一桌联网、手机问要不要允许访问本地网络，都点「允许」。

**English**

Link your phone with one scan. No relay needed.

- Same Wi-Fi: choose "Link phone" at the bottom left on your computer. On your phone, tap +, choose "Link computer" and scan the code. Check the device name and the four digits on the computer, then click "Connect". No account needed.
- Sign-ins come along: no need to sign in to Muse, Xiaodou and ChatGPT one by one on the phone. They are sent encrypted over this Wi-Fi only, never over the internet and never to a relay. You see which accounts moved, and you can untick the box to leave them out.
- Once linked, chats sync by themselves while Yizhuo is open on the computer and the phone is on your home Wi-Fi. What you send while out catches up when you're back.
- To sync away from home, use your own relay as before, under "Sync away from this Wi-Fi too" in the "Link phone" window. A relay carries chats only, never sign-ins.
- First-run hints: the chat list now tells you what to do next when there are no accounts, nobody is signed in, or a shortcut is taken.
- Android: pressing Back no longer crashes the app after the system rebuilds its window, for example when the wallpaper colors change.

Claude and Grok only work on the computer, but you can read what they said on the phone. An account may ask you to sign in once more on the phone, and ChatGPT will after a few days. If the computer asks to allow Yizhuo on the network, or the phone asks for local network access, choose "Allow".

**怎么装**

1. 下载下面的 `yizhuo_0.1.14_x64-setup.exe`，双击安装。已经装了 0.1.4 或更新的，点右上角或左边窄栏下面的「有新版」就能更新，账号和聊天都会保留。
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
