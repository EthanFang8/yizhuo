# 一桌的小中转

Grokbot 官方只能「叫它起来」，不能把回答直接还给别的软件。所以一桌借这个小中转收回答：

1. 你在群里 @Grokbot，一桌先在中转上开一个一次性信箱，再把问题和信箱编号发给 Grokbot。问题不经过中转。
2. Grokbot 答完，把回答投进信箱。
3. 一桌取走，马上删掉。没人取的，最多留 15 分钟。

## 谁能看到什么

- 中转上只会短暂有 Grokbot 的回答，没有你的问题，也不写日志。
- 部署中转的人，在回答被取走前的那一小会儿里有办法看到它。不放心就自己部署一个。
- 别人不知道编号，投不进假回答；没有取件密钥，也取不走。每个信箱只收第一份。
- 开信箱要口令。中转地址带着口令，只给信得过的人，别公开贴出来。

## 自己部署一个

要有 Cloudflare 和 GitHub 账号，免费版就够用。

1. 点 [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/EthanFang8/yizhuo/tree/main/relay)，登录后照着点。
2. 问到 `RELAY_CODE` 时，自己编一个口令：至少 16 位，只用英文字母和数字。
3. 部署好后会给你一个网址。把口令接在后面，就是要填进一桌的中转地址：`https://你的网址/#口令`

想停掉所有人的使用，在 Cloudflare 里改掉口令或删掉这个 Worker 就行。

免费额度按整个 Cloudflare 账号算，每天 10 万次请求。问一次 Grokbot 大约用 5 到 30 次，和你账号上别的网站、Worker 共用。

## 测试

`npm install -g wrangler@4 && node relay/test/relay.test.mjs`，在本机模拟，不连 Cloudflare。
