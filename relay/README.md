# 一桌的中转

**电脑和手机连着同一个 WiFi，就不用看这一页**：电脑上点「连手机」，手机扫一下就同步了，登录也能一起带过去。

在外面也想随时同步，才要搭中转：你用手机时电脑可能关着，得有一个小地方替你存消息。它放在你自己的 Cloudflare 上，免费额度够一个人用。

- **只给你自己用**：第一台连上的设备把它占下来，别人拿到地址也进不去。一桌里没有内置任何人的地址，每个人用自己的。
- **它看不到内容**：聊天和文件在你的设备上先加密再放上去，钥匙只在二维码里，不经过中转。
- **登录信息不放上去**：账号、Cookie、代理设置都不经过中转。想把登录带到手机，要在同一个 WiFi 里扫码。
- **不搭也能用一桌**，只是要等两台回到同一个 WiFi 才同步。

## 搭一个，照着点就行

先把电脑和手机上的一桌都更新到 0.1.14 或更新。再要有一个 GitHub 账号和一个 [Cloudflare](https://dash.cloudflare.com/sign-up) 账号，都是免费的。

1. 登录 GitHub，打开 [EthanFang8/yizhuo](https://github.com/EthanFang8/yizhuo)，点右上角的「Fork」，再点「Create fork」。你的账号下会多一份 `yizhuo`。这一步不能省，Cloudflare 只能连你自己管得了的仓库。
2. 登录 [Cloudflare](https://dash.cloudflare.com)，点左边的「Workers & Pages」，再点「Create application」，选「GitHub」。第一次用要连 GitHub：只勾选刚才那份 `yizhuo`，不用给全部仓库。
3. 在列表里选 `yizhuo`，照这样填，别的不改：
   - 名字：`yizhuo-relay`（要一字不差，不然搭不成）
   - Root directory（根目录，可能收在高级设置里）：`relay`
   - Build command：留空
   - Deploy command：`npx wrangler deploy`
4. 点「Save and Deploy」，等几分钟，看到成功就行。
5. 找网址：点「Workers & Pages」→「yizhuo-relay」→「Settings」→「Domains & Routes」，`workers.dev` 那一行就是，像 `yizhuo-relay.你的名字.workers.dev`。复制下来，用浏览器打开，看到 `{"yizhuoRelay":1,"taken":false}` 就是搭好了。刚搭好时可能要等一两分钟才打得开。
6. 打开电脑上的一桌，点左下角的「连手机」，再点开下面的「不在同一个 WiFi 也要同步」，把网址贴进去，点「开始」。这时中转就归你了，手机可以晚点再连。
7. 手机上的一桌点右上角加号，选「连电脑」，扫电脑上的码：
   - 手机就在旁边、连着同一个 WiFi：扫「连手机」窗口里的那个码，电脑上核对设备名字和四位数，点「连接」。登录会一起带过去。
   - 手机不在同一个 WiFi：在电脑上点开「要连的设备不在同一个 WiFi」，扫那里的码。这个码只带聊天，不带登录。
   - 扫不了：在电脑上点「复制连接码」发给自己，贴到手机的「扫不了？贴连接码」里。

两边都显示「两边都有了，新消息自动同步」就连好了。原来已经用同一个 WiFi 连过的，换成中转以后手机要再扫一次。

搭好后尽快连上，先连的人占下它。

## 会不会超出免费额度

Cloudflare 免费版每天有 10 万次请求、10 万行写入，一共能存 5GB。两台设备整天开着，等消息大约用掉 7 千次请求。回答写完了才整条传一次，不会一个字一个字地传。

真用完了，一桌会写明，第二天早上 8 点（北京时间）以后自动接着同步，聊天不会丢。如果你的 Cloudflare 上还跑着别的用到 Durable Objects 的程序，额度是一起算的。

图片和文件最多放 4GB，满了从最早的开始清，原文件还在发出它的那台设备上。单个超过 30MB 的不放上去。

## 遇到问题

- **Cloudflare 说「无法获取存储库内容」，或者列表里找不到 `yizhuo`**：多半是 Cloudflare 还没拿到这个仓库的授权。先确认你已经照第 1 步分出了自己的一份，连的是你账号下的 `yizhuo`，不是 EthanFang8 的那份。再到 GitHub 的「Settings → Applications」，找到 Cloudflare，点「Configure」，在仓库里加上 `yizhuo`，不用选全部仓库，保存后回 Cloudflare 重新选。重新连过以后，第 3 步填的几项可能会变回默认，要逐项再看一遍。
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

If your computer and phone share a Wi-Fi network, you don't need this page: choose "Link phone" on the computer and scan the code. To sync away from home too, Yizhuo needs a small relay that holds messages while the other device is off. It runs on your own Cloudflare account, and the free plan is enough for one person. The first device to connect owns it and nobody else can use it. Everything is encrypted on your device first, so the relay can't read it. Sign-ins are never uploaded.

1. You need free GitHub and Cloudflare accounts. Open [EthanFang8/yizhuo](https://github.com/EthanFang8/yizhuo) on GitHub and choose Fork, then Create fork.
2. In Cloudflare, go to Workers & Pages, choose Create application, then GitHub. Give it access to your `yizhuo` fork only.
3. Pick `yizhuo` and fill in: name `yizhuo-relay` (it must match exactly), root directory `relay`, build command empty, deploy command `npx wrangler deploy`. Choose Save and Deploy.
4. Find the address under Workers & Pages, yizhuo-relay, Settings, Domains & Routes. It looks like `yizhuo-relay.your-name.workers.dev`. Opening it should show `{"yizhuoRelay":1,"taken":false}`.
5. In Yizhuo on your computer, choose "Link phone" at the bottom left, open "Sync away from this Wi-Fi too", paste the address and press Start. The relay is now yours. On your phone, tap +, choose "Link computer" and scan the code in that window. If the phone is on another network, open "The other device isn't on this Wi-Fi" and scan the code there. That one carries chats only, not sign-ins.

If Cloudflare says it can't fetch the repository contents, or `yizhuo` isn't in the list, it probably has no access to your fork. On GitHub, open Settings, Applications, Cloudflare, Configure and add `yizhuo` only. After reconnecting, check every field in step 3 again, because they may have been reset.

If you lose a phone, choose "Disconnect all and clear the relay" on your computer and start again. To run it without Cloudflare, use `node server.mjs 8787 relay.db` with Node.js 22.13 or later.
