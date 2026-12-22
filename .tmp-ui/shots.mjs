import {spawn} from "node:child_process";import {createServer} from "node:http";import {readFileSync,writeFileSync,existsSync,mkdirSync} from "node:fs";import {extname,join} from "node:path";
const sleep=ms=>new Promise(r=>setTimeout(r,ms));mkdirSync("shots",{recursive:true});
const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".json":"application/json"};
createServer((q,r)=>{let u=new URL(q.url,"http://x").pathname;if(u==="/")u="/index.html";if(u==="/mock.js"){r.setHeader("content-type","text/javascript");return r.end(readFileSync(".tmp-ui/mock.js"))}
 const f=join("dist",u);if(!existsSync(f)){r.statusCode=404;return r.end()}r.setHeader("content-type",mime[extname(f)]??"application/octet-stream");let b=readFileSync(f);
 if(u==="/index.html")b=String(b).replace("<head>",'<head><script src="/mock.js"></script>');r.end(b)}).listen(4178);
const ch=spawn(process.env.CHROME||"google-chrome",["--headless=new","--no-sandbox","--remote-debugging-port=9333","--window-size=1180,760","--user-data-dir=/tmp/ch","about:blank"],{stdio:"ignore"});
let t;for(let i=0;i<40&&!t;i++){await sleep(500);t=await fetch("http://127.0.0.1:9333/json").then(r=>r.json()).then(l=>l.find(x=>x.type==="page")).catch(()=>null)}
const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const w=new Map();
ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.method==="Runtime.exceptionThrown")console.log("EXC",JSON.stringify(d.params.exceptionDetails.exception?.description??"").slice(0,250));w.get(d.id)?.(d);w.delete(d.id)};
const send=(method,params={})=>new Promise(r=>{const n=++id;w.set(n,r);ws.send(JSON.stringify({id:n,method,params}))});
const js=async e=>{const r=await send("Runtime.evaluate",{expression:e,awaitPromise:true,returnByValue:true});return r.result?.result?.value};
await send("Runtime.enable");await send("Page.enable");await send("Emulation.setDeviceMetricsOverride",{width:1180,height:760,deviceScaleFactor:1,mobile:false});
const TEXT=`(()=>{const o=[];const vis=e=>e.tagName==='OPTION'||e.offsetParent!==null||getComputedStyle(e).position==='fixed';
const W=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);while(W.nextNode()){const e=W.currentNode.parentElement;if(/SCRIPT|STYLE/.test(e.tagName)||!vis(e))continue;const x=W.currentNode.textContent.trim();if(x)o.push(x)}
for(const a of ['title','placeholder','aria-label'])for(const e of document.querySelectorAll('['+a+']')){const v=e.getAttribute(a);if(v&&vis(e))o.push(a+'='+v)}
const over=[...document.querySelectorAll('button,.setting-label,.appearance-seg-btn,.modal-title,.appearance-title')].filter(e=>e.offsetParent&&(e.scrollWidth>e.clientWidth+2)&&getComputedStyle(e).display!=='inline').map(e=>'OVER '+(e.id||e.className)+' | '+e.textContent.trim().slice(0,60)+' '+e.scrollWidth+'/'+e.clientWidth);
const r=document.documentElement;if(r.scrollWidth>r.clientWidth)over.push('PAGE '+r.scrollWidth);return {o,over}})()`;
const all={};
const LANGS=process.env.LANGS.split(",");
for(const lang of LANGS){
 const seen=all[lang]=new Map();const overs=new Set();
 const open=async(hash="")=>{await send("Page.navigate",{url:"about:blank"});await send("Page.navigate",{url:"http://127.0.0.1:4178/"+hash});await sleep(300);
  if(await js("localStorage.maam_language")!==lang){await js(`localStorage.clear();localStorage.setItem("maam_language","${lang}")`);await send("Page.reload");}
  for(let i=0;i<30;i++){await sleep(150);if(await js("Boolean(document.querySelector('#settings-btn'))"))break}await sleep(350)};
 const grab=async(name,shot)=>{await sleep(300);const r=await js(TEXT);for(const x of r?.o??[])if(!seen.has(x))seen.set(x,name);for(const x of r?.over??[])overs.add(x);
  if(shot){const s=await send("Page.captureScreenshot",{format:"jpeg",quality:70});writeFileSync(`shots/${lang}-${name}.jpg`,Buffer.from(s.result.data,"base64"))}};
 const click=s=>js(`(()=>{const e=document.querySelector(${JSON.stringify(s)});if(!e)return false;e.scrollIntoView({block:'nearest'});e.click();return true})()`);
 const go=async(name,...sel)=>{for(const s of sel){if(!await click(s))console.log(lang,name,"没有",s);await sleep(350)}await grab(name,true)};
 await open("#empty");await grab("empty",true);
 await go("empty-newgroup","#desktop-quick-plus-btn",'[data-desktop-quick-action="create-group"]');
 await open();await grab("group",true);
 await go("plus","#desktop-quick-plus-btn");await go("newgroup",'[data-desktop-quick-action="create-group"]');
 for(const p of ["muse","dot","xiaodou"]){await open();await go("add-"+p,"#desktop-quick-plus-btn",`[data-desktop-quick-add="${p}"]`)}
 await open();await go("group-settings","#group-edit-members-btn");
 await open();await js(`(()=>{const e=document.querySelector('textarea');e.focus();e.value='@';e.setSelectionRange(1,1);e.dispatchEvent(new Event('input',{bubbles:true}))})()`);await grab("mention",true);
 for(const tab of ["general","appearance","notifications","network"]){await open();await go("settings-"+tab,"#settings-btn",`[data-settings-tab="${tab}"]`);await js("(()=>{const e=document.querySelector('.settings-tab-body');if(e)e.scrollTop=9999})()");await grab("settings-"+tab+"-2",true)}
 await open();await go("about-found","#settings-btn",'[data-settings-tab="network"]',"#about-check-update-btn");await go("update","#about-open-update-btn");await go("update-fail","#update-install-btn");
 await open();await go("group-empty",'[data-select-group-id="g2"]');
 for(const u of ["m1","m2","d1","x1","m3","d2"]){await open();await go("acc-"+u,`[data-switch-uuid="${u}"]`);await js(`document.querySelector('[data-switch-uuid="${u}"]')?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:120,clientY:200}))`);await grab("accmenu-"+u,true)}
 // 其余按钮逐个点一遍，只收文字
 const roots=[["",[]],["",["#group-edit-members-btn"]],["",["#settings-btn"]],["",["#settings-btn",'[data-settings-tab="appearance"]']],["",["#settings-btn",'[data-settings-tab="notifications"]']],["",["#settings-btn",'[data-settings-tab="network"]']],["",['[data-switch-uuid="d1"]']],["",['[data-switch-uuid="x1"]']],["",['[data-switch-uuid="m1"]']],["",['[data-switch-uuid="d2"]']]];
 if(lang!=="zh-CN")for(const [h,path] of roots){const enter=async()=>{await open(h);for(const s of path){await click(s);await sleep(250)}};await enter();
  const n=await js("document.querySelectorAll('button').length");
  const keys=await js("[...document.querySelectorAll('button')].map(b=>b.offsetParent&&!b.disabled?(b.id||[...b.attributes].filter(a=>a.name.startsWith('data-')).map(a=>a.name).join()||b.className):'')");
  const done=new Set();for(let i=0;i<n;i++){if(!keys[i]||done.has(keys[i]))continue;done.add(keys[i]);await enter();await js(`document.querySelectorAll('button')[${i}]?.click()`);await grab("crawl "+path.join(">")+" "+keys[i])}}
 for(const x of overs)console.log(lang,x);
}
const SIMP=new Set(JSON.parse(readFileSync(".tmp-ui/simp.json")));
console.log("=== EN 里的中文");for(const [x,n] of all.en??[])if(/[\u3400-\u9fff]/.test(x))console.log(n+"\t"+x.slice(0,200));
console.log("=== TW 里的简体");for(const [x,n] of all["zh-TW"]??[])if([...x].some(c=>SIMP.has(c)))console.log(n+"\t"+x.slice(0,200));
console.log("=== TW 全部");for(const [x,n] of all["zh-TW"]??[])if(/[\u3400-\u9fff]/.test(x))console.log(x.replace(/\n/g," ").slice(0,220));
console.log("=== EN 全部");for(const [x,n] of all.en??[])console.log(x.replace(/\n/g," ").slice(0,220));
ch.kill();process.exit(0);
