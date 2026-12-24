**这一版改了什么**

这次更新比较大：界面重新排过，多了分段接力，电脑和手机的聊天能同步。原来的功能和颜色都没变。

- 新界面：聊天列表能看到最后一句话是谁说的、几点说的，额度照旧显示。电脑最左边一条窄栏放聊天、成员、笔记、连手机、设置和新版提醒，手机放在底部。
- 成员单独一页，分好类，能搜，点一个就单独聊。
- 输入框的按钮收到下面一排。点「···」从右边滑出群信息，免打扰、查找、导出、解散群都在里面，「新话题」也搬到这里。
- 右键一条回答（手机上长按），能复制、存笔记、转发、引用。
- 往上翻时来了新消息，会写「几条新消息」，点一下就跳过去。
- 群和单独聊天都能开免打扰，列表上只留一个红点。
- 一次发来三个以上的图片或视频，合成一张卡片，能展开，也能全部保存。
- 分段接力：把分好段的脚本贴进群里，一段一段做视频、图片或文字。谁的额度用完，下一个从断的那段接着做，做好的不重做。点输入框左下角的聊法，选「分段接力」。
- 群里谁的额度用完，换同类、还有额度的号接着答，消息上写明替谁答的。不想要就在「设置 → 常规」里关掉。
- Muse 每周能做的视频到了上限，一桌认得出来，接力和群里都会换下一个还能做的 Muse。到上限的那个照样能聊天、做图。
- 哪个号连不上会标出来，网络恢复后自动重连、把没答的补上。分不清问没问出去的，先停下来让你决定。
- Muse 报「429 Too Many Requests」：群里的 Muse 现在错开着连，碰到了会等一会儿自动再问。没人说话时也不再一直去连。
- 开着「Muse 要权限时自动同意」的，在手机或别处开的活，要在一桌里打开那个号才会自动同意。
- 电脑和手机同步：群聊、私聊和以前聊的，两边都有，一句话只由发出的那台去问。电脑上点左下角的「连手机」，手机点右上角加号里的「连电脑」扫码。只同步聊天和群，账号和登录信息不传，两边的号各自登录。
- 同步要先在你自己的 Cloudflare 上搭一个中转，「连手机」的窗口里有教程，免费额度够一个人用。内容加密后才放上去。不搭也能照常用。

接力时一桌要开着，每段耗一次做它那个号的额度。单个超过 30MB 的文件不同步。连手机的二维码等于钥匙，不要发给别人。

**English**

This is a bigger update: a cleaner layout, relays, and chats that sync between your computer and phone. Colours and existing features stay the same.

- New layout: the chat list shows the last message, who sent it and when. Quotas are still there. A slim bar on the left holds Chat, Members, Notes, Link phone, Settings and update reminders. On phones it's at the bottom.
- Members have their own page, grouped by service and searchable. Tap one to chat privately.
- The message box buttons sit in one row below the text. "···" opens group info on the right, with mute, search, export and disband. "New topic" is there too.
- Right-click a reply, or press and hold on a phone, to copy, save, forward or quote it.
- If new messages arrive while you're reading further up, a button shows how many. Click it to jump there.
- Mute any chat to keep just a red dot in the list.
- Three or more images or videos in one message become a single card that you can expand or save in one go.
- Relay: paste a script split into parts and make videos, images or text one part at a time. When someone runs out of quota, the next account picks up from that part, and finished parts aren't redone. Click the reply style at the bottom left of the message box and choose "Relay".
- When a group member runs out of quota, another account of the same kind answers instead, and the message shows who it stood in for. You can turn this off in Settings, General.
- Yizhuo recognizes when a Muse reaches its weekly video limit, and the next Muse that can still make videos takes over in relays and groups. The one at its limit can still chat and make images.
- Accounts that can't connect are marked. When the network is back they reconnect and fill in missing answers. If it isn't clear whether a question was sent, Yizhuo stops and lets you decide.
- Muse "429 Too Many Requests": Muse accounts now connect a little apart, and Yizhuo waits and asks again by itself. It also no longer keeps connecting while nobody is talking.
- With "Approve Muse permission requests automatically" on, open an account in Yizhuo if its work was started on your phone or elsewhere.
- Sync between computer and phone: group chats, private chats and earlier messages appear on both, and only the device you send from asks the question. Choose "Link phone" at the bottom left on your computer. On your phone, tap +, choose "Link computer" and scan the code. Only chats and groups are synced. Accounts and sign-ins are never sent, so you sign in on each device.
- Syncing needs a relay on your own Cloudflare account. The "Link phone" window has a guide, and the free plan is enough for one person. Everything is encrypted before it leaves your device. Yizhuo works as before without it.

Keep Yizhuo open during a relay. Each part uses the quota of the account that makes it. Files over 30 MB don't sync. The link QR code is a key to your chats, so don't share it.

**怎么装**

1. 下载下面的 `yizhuo_0.1.13_x64-setup.exe`，双击安装。已经装了 0.1.4 或更新的，点右上角或左边窄栏下面的「有新版」就能更新，账号和聊天都会保留。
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
