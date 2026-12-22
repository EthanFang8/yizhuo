import {execFileSync,spawn} from "node:child_process";import {mkdirSync,writeFileSync} from "node:fs";import {setTimeout as sleep} from "node:timers/promises";
mkdirSync("shots",{recursive:true});const ps=c=>execFileSync("powershell",["-NoProfile","-Command",c],{encoding:"utf8"}).trim();
const POLICY="HKLM:/SOFTWARE/Policies/Microsoft/Edge/WebView2/AdditionalBrowserArguments";
ps(`New-Item -Path '${POLICY}' -Force | Out-Null; Set-ItemProperty -Path '${POLICY}' -Name 'yizhuo.exe' -Value '--remote-debugging-port=9333 --remote-allow-origins=*'`);
const until=async(f,w,s=60)=>{const e=Date.now()+s*1000;for(;;){const v=await Promise.resolve().then(f).catch(()=>null);if(v)return v;if(Date.now()>e)throw new Error("等不到 "+w);await sleep(500)}};
async function run(){spawn(process.argv[2],[],{detached:true,stdio:"ignore"}).unref();
 const t=await until(async()=>(await(await fetch("http://127.0.0.1:9333/json")).json()).find(t=>t.type==="page"&&t.url.includes("tauri.localhost")),"窗口");
 const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const w=new Map();ws.onmessage=m=>{const d=JSON.parse(m.data);w.get(d.id)?.(d);w.delete(d.id)};
 const send=(method,params={})=>new Promise(r=>{const n=++id;w.set(n,r);ws.send(JSON.stringify({id:n,method,params}))});
 const js=async e=>(await send("Runtime.evaluate",{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
 await until(()=>js("Boolean(document.querySelector('#settings-btn'))"),"主界面");
 return {js,ws,shot:async n=>{const r=await send("Page.captureScreenshot",{format:"png"});writeFileSync(`shots/win-${n}.png`,Buffer.from(r.result.data,"base64"))}}}
let bad=0;const check=(ok,w)=>{console.log(`::${ok?"notice":"error"} title=lang::${ok?"OK":"不对"} ${w}`);if(!ok)bad=1};
let ui=await run();console.log("系统语言",await ui.js("navigator.language"));
check(await ui.js("document.documentElement.lang")==="en","英文系统默认英文");
await ui.js("window.__TAURI_INTERNALS__.invoke('add_account',{providerId:'muse',alias:'Test'})");await ui.js("document.querySelector('#settings-btn').click()");await sleep(1500);
for(const [l,word] of [["zh-TW","設定"],["zh-CN","设置"],["en","Settings"],["zh-TW","設定"]]){
 await ui.js(`(()=>{const e=document.querySelector('#modal-language-select');e.value='${l}';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);await sleep(1200);
 check((await ui.js("document.body.innerText")).includes(word),`切到 ${l}`);
 check(await ui.js(`window.__TAURI_INTERNALS__.invoke('set_app_language',{language:'${l}'}).then(()=>'ok',String)`)==="ok",`托盘和通知也切到 ${l}`);await ui.shot("settings-"+l)}
console.log("页面错误提示",await ui.js("window.__TAURI_INTERNALS__.invoke('add_account',{providerId:'nope',alias:'x'}).then(()=>'ok',String)"));
ui.ws.close();ps("Get-Process yizhuo | Stop-Process -Force");await sleep(3000);
ui=await run();check(await ui.js("document.documentElement.lang")==="zh-TW","重开后还是繁体");await sleep(1500);await ui.shot("reopen-zh-TW");
ps("Get-Process yizhuo | Stop-Process -Force");ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);process.exit(bad);
