# 一桌的中转

想让电脑和手机上的聊天同步，要有一个小地方替你存消息：你在外面用手机时，电脑可能关着。这个小地方就叫中转，放在你自己的 Cloudflare 上，免费额度够一个人用。

- **只给你自己用**：第一台连上的设备把它占下来，别人拿到地址也进不去。一桌里没有内置任何人的地址，每个人用自己的。
- **它看不到内容**：聊天和文件在你的设备上先加密再放上去，钥匙只在二维码里，不经过中转。
- **登录信息不放上去**：账号、Cookie、代理设置都不同步，每台设备上的号还是各自登录。
- **不搭也能用一桌**，只是两边不同步。

## 搭一个，照着点就行

先把电脑和手机上的一桌都更新到 0.1.13 或更新。再要有一个 GitHub 账号和一个 [Cloudflare](https://dash.cloudflare.com/sign-up) 账号，都是免费的。

1. 点这个按钮：

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/EthanFang8/yizhuo/tree/main/relay)

2. 登录 Cloudflare，会看到一页要填的东西。第一项 Git account 选你的 GitHub；还没连过就点「New GitHub connection」，照 GitHub 的提示点同意，它会在你的 GitHub 里存一份中转的代码。
3. 名字应该已经填好 `yizhuo-relay`，别的都不用改。点页面最下面写着 Deploy 的按钮，等几分钟，看到成功就行。
4. 找网址：在 Cloudflare 左边点「Workers & Pages」→「yizhuo-relay」→「Settings」→「Domains & Routes」，`workers.dev` 那一行就是，像 `yizhuo-relay.你的名字.workers.dev`。复制下来，用浏览器打开，看到 `{"yizhuoRelay":1,"taken":false}` 就是搭好了。刚搭好时可能要等一两分钟才打得开。
5. 打开电脑上的一桌，点左下角的「连手机」，把网址贴进去，点「开始」，会出来一个二维码。
6. 手机上的一桌点右上角加号，选「连电脑」，扫这个码。扫不了就在电脑上点「复制连接码」发给自己，贴到手机的「扫不了？贴连接码」里。两边都显示「两边都有了，新消息自动同步」就连好了。

搭好后尽快连上，先连的人占下它。

## 会不会超出免费额度

Cloudflare 免费版每天有 10 万次请求、10 万行写入，一共能存 5GB。两台设备整天开着，等消息大约用掉 7 千次请求。回答写完了才整条传一次，不会一个字一个字地传。

真用完了，一桌会写明，第二天早上 8 点（北京时间）以后自动接着同步，聊天不会丢。如果你的 Cloudflare 上还跑着别的用到 Durable Objects 的程序，额度是一起算的。

图片和文件最多放 4GB，满了从最早的开始清，原文件还在发出它的那台设备上。单个超过 30MB 的不放上去。

## 遇到问题

- **说「已经有人在用了」**：这个中转被另一套设备占着。是你自己以前连的，就用那台设备上的「再连一台设备」。那台设备没了，就在 Cloudflare 里把 `yizhuo-relay` 删掉，再搭一次。
- **手机丢了，或者二维码给别人看到了**：在电脑的「连手机」里点「全部断开，并清空中转」，再重新开始，旧的二维码就作废了。
- **打不开 workers.dev 的网址**：有些地区的网络连不上它。可以在 Cloudflare 里给这个 Worker 绑一个你自己的域名，再填那个域名。

## 不用 Cloudflare

有一台一直开着的电脑或服务器，装好 Node.js 22.13 以上，在这个文件夹里运行：

```
node server.mjs 8787 relay.db
```

在家里的同一个网络下，填 `http://那台电脑的局域网地址:8787`。要在外面也能用，得有 `https://` 开头的地址。

---

## English

To sync chats between your computer and phone, Yizhuo needs a small relay that holds messages while the other device is off. It runs on your own Cloudflare account, and the free plan is enough for one person. The first device to connect owns it and nobody else can use it. Everything is encrypted on your device first, so the relay can't read it. Sign-ins are never uploaded.

1. You need free GitHub and Cloudflare accounts. Press the Deploy to Cloudflare button above.
2. Sign in. Under Git account choose your GitHub, or "New GitHub connection" the first time. Keep the default names and press the Deploy button at the bottom.
3. Find the address under Workers & Pages, yizhuo-relay, Settings, Domains & Routes. It looks like `yizhuo-relay.your-name.workers.dev`. Opening it should show `{"yizhuoRelay":1,"taken":false}`.
4. In Yizhuo on your computer, choose "Link phone" at the top right, paste the address and press Start. On your phone, tap +, choose "Link computer" and scan the QR code.

If you lose a phone, choose "Disconnect all and clear the relay" on your computer and start again. To run it without Cloudflare, use `node server.mjs 8787 relay.db` with Node.js 22.13 or later.
