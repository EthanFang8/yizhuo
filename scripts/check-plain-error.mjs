// 网络报错换成大白话：该换的换了，本来就看得懂的、别的意思的不动
import assert from "node:assert/strict";
import { plainNetworkError as plain } from "../src/plain-error.ts";

const same = [
  "额度用完了，等恢复后再问",
  "登录过期了，重新登录一下",
  "Muse 连接中断，回答没收完",
  "Muse 说连得太频繁了，过一两分钟再试",
  "单个文件最大 50MB，这个超过了",
  "Muse 鉴权被风控拦截(403)，请检查代理节点",
  "Muse chat.stream 返回 HTTP 402: payment required",
  "小豆账号需要重新登录",
  "访问 Gemini 页面失败 (HTTP 404)",
  "创建 Muse 旁聊会话失败 (HTTP 400): bad request",
  "",
];
for (const text of same) assert.equal(plain(text), "", text);

const changed = [
  ["Muse Noise 代理隧道建立失败: 直连目标主机超时", "网络"],
  ["Muse Noise WS 连接失败: IO error: Connection refused (os error 111)", "网络"],
  ["Muse Noise WS 连接超时", "网络"],
  ["Muse Noise WS 连接失败: HTTP connect 1.2.3.4:443 refused", "网络"],
  ["Muse Noise Msg2 读取超时", "网络"],
  ["Muse 鉴权请求失败: error sending request for url (https://muse.ai/x)", "网络"],
  ["请求 ChatGPT 会话失败: 网络连接失败，请检查代理或网络 (client error (Connect))", "网络"],
  ["Muse Noise 代理隧道建立失败: 连接代理服务器失败: Connection refused", "代理连不上"],
  ["Muse Noise 代理隧道建立失败: 连接系统代理(127.0.0.1:7890)失败: refused", "代理软件"],
  ["Muse Noise 代理隧道建立失败: SOCKS5 用户名或密码错误", "密码不对"],
  ["代理认证失败 (HTTP 407)", "密码不对"],
  ["Muse Noise WS 连接失败: HTTP error: 429 Too Many Requests", "频繁"],
  ["小豆对话请求异常 (HTTP 503): ", "服务器"],
  ["Muse chat.subscribe 连接中断: unexpected EOF", "断了"],
  ["Muse Noise 连接已关闭", "断了"],
];
for (const [text, want] of changed) assert.ok(plain(text).includes(want), `${text} → ${plain(text)}`);
console.log(`网络报错都说人话：换 ${changed.length} 种，留 ${same.length} 种`);
