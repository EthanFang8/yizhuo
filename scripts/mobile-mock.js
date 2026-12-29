localStorage.setItem("maam_language", new URLSearchParams(location.search).get("lang") || "zh-CN");
// 只给 mobile-screens.mjs 用：在普通浏览器里假装手机后端，里面都是编的数据。
window.__calls=[];
const P=(id,name,s)=>({id,name,shortName:s,enabled:true,statusText:"已启用",entryUrl:"https://x",homepageUrl:"https://x",callbackOrigins:[],verifiedMethods:[]});
const now=Date.now();
const A=(p,u,alias,x={})=>({providerId:p,uuid:u,alias,accountEmail:null,createdAtMs:now,autoAlias:false,proxyUrl:null,timezone:null,avatarUrl:null,quotaText:null,quotaPercent:null,quotaDetail:null,authState:"authenticated",cookieExpiresAtMs:null,cookieSessionOnly:false,...x});
const k=(p,u)=>({providerId:p,uuid:u});
const M=(id,role,s,name,content,x={})=>({id,role,sender:s,senderName:name,content,createdAtMs:now-60000,status:"done",targets:[],error:null,...x});
const Q=(a,b,c,d,e,f,g,h)=>({planLabel:a,planValue:b,planSubtext:c,planUsedPercent:d,extraLabel:e??null,extraValue:f??null,extraSubtext:g??null,extraUsedPercent:h??null});
const accts=[
 A("muse","m1","工作号",{quotaText:"已用 42%",quotaPercent:58,quotaDetail:Q("5小时限额","42%（剩余 58%）","将在 今天 18:30 重置",42,"额外额度","已用 10%","有效期至 2027-01-31",10)}),
 A("muse","m2","备用号",{quotaText:"额度已用尽",quotaPercent:0,quotaDetail:Q("周限额","100%","将在 12月25日 09:00 重置",100)}),
 A("muse","m4","老号",{quotaText:"额度已用尽",quotaPercent:0,quotaDetail:Q("5小时限额","100%","约 3 小时后重置",100,"额外额度","已用 30%","有效期至 2027-01-31",30)}),
 A("dot","d1","家里的 GPT",{quotaText:"额度充足",lightweightChat:true}),
 A("xiaodou","x1","小豆",{lightweightChat:true,quotaText:"剩余 80%"}),
 A("muse","m3","新号",{authState:"unknown"}),
 A("dot","d2","已登录账号",{authState:"signed_out"}),
];
const g=(id,name,msgs,mem)=>({id,name,members:mem,createdAtMs:now,messages:msgs,sharedContext:"",sharedSkills:[],memberRoles:[],workflowMode:"a2a_relay",maxRelayHops:6,taskCards:[],relayTemplates:[]});
const mem=[k("muse","m1"),k("dot","d1"),k("xiaodou","x1")];
const S=window.__snap={stateVersion:1,platform:location.search.includes("ios")?"ios":location.search.includes("windows")?"windows":"android",providers:[P("muse","Muse · Meta","Muse"),P("dot","ChatGPT · Dot","Dot"),P("xiaodou","小豆 · 豆包","小豆"),P("hark","Hark","Hark")],accounts:accts,selectedProviderId:"muse",activeAccount:null,switchingAccount:null,warmAccounts:[],lastCommitted:null,pendingCleanup:[],conflicts:[],notice:null,modalActive:false,
 settings:{minimizeToTray:true,preventSleep:false,telemetryEnabled:false,globalShortcut:"",autoApprove:false,isolateSameProxyKeepAlive:false,silentSyncIntervalMins:10,enableProtocolTransport:true,uiZoomPercent:100,replyNotificationEnabled:true,replySoundEnabled:true,replySoundPreset:"crystal",replySoundVolume:60,notifyOnlyWhenBackground:true},
 globalShortcutActive:false,globalShortcutError:null,externalAgents:[],cueDirectChats:[
  {providerId:"dot",accountUuid:"d1",messages:[M("q1","user",null,"","Hello"),M("q2","assistant",k("dot","d1"),"家里的 GPT","Hi there"),M("q3","assistant",k("dot","d1"),"家里的 GPT","",{status:"error",error:"ChatGPT 登录过期了，请重新登录"})]},
  {providerId:"xiaodou",accountUuid:"x1",messages:[]}],
 groupChats:[g("g1","周末去哪玩",[
   M("a1","user",null,"","周末想带孩子出去玩两天，帮忙排一下",{targets:[k("muse","m1")]}),
   M("a2","assistant",k("muse","m1"),"工作号","可以去宜兰：\n\n1. **第一天** 上午坐火车，下午逛传艺中心\n2. **第二天** 礁溪泡脚，傍晚回来\n\n@家里的 GPT 你查一下这两天的天气",{task:{userMsgId:"a1",kind:"a2a_relay"}}),
   M("a3","assistant",k("dot","d1"),"家里的 GPT","",{task:{userMsgId:"a1",kind:"a2a_relay"},status:"waiting_approval",pendingApproval:{provider:"muse",approvalId:"ap",preferAlways:true,summary:"打开 cwa.gov.tw 查宜兰周末天气",options:[{label:"始终允许",decision:"allow_always",destructive:false},{label:"允许一次",decision:"allow_once",destructive:false},{label:"拒绝",decision:"deny",destructive:true}]}}),
   M("a4","assistant",k("xiaodou","x1"),"小豆","",{task:{userMsgId:"a1",kind:"a2a_relay"},status:"error",error:"小豆登录过期了，请重新登录"}),
   M("a5","assistant",k("xiaodou","x1"),"小豆","",{task:{userMsgId:"a1",kind:"a2a_relay"},status:"streaming"}),
   M("a6","assistant",k("xiaodou","x1"),"小豆","",{task:{userMsgId:"a1",kind:"a2a_relay"},status:"needs_auth"}),
   M("a7","assistant",k("xiaodou","x1"),"小豆","",{task:{userMsgId:"a1",kind:"a2a_relay"},status:"queued"}),
 ],mem),g("g2","写文案",[],mem)],historyStarts:{},activeGroupId:"g1",proxyPools:[],accountErrors:[],protocolCaptureEnabled:false,customProviders:[],promptTemplates:[],notes:[]};
if(location.hash==="#few"){S.accounts=accts.slice(0,2);S.groupChats=[];S.activeGroupId=null}
if(location.hash==="#home"){S.activeGroupId=null}
if(location.hash==="#empty"){S.accounts=[];S.groupChats=[];S.cueDirectChats=[];S.activeGroupId=null}
if(location.hash==="#team"){ // 一轮答完：12 个 Muse，再加 ChatGPT 和小豆
 const names=["工作号","备用号","老号","新号","资料号","文案号","图片号","翻译号","表格号","选题号","复盘号","打杂号"];
 S.accounts=names.map((n,i)=>A("muse","t"+i,n,{quotaPercent:i===4?96:60-i,quotaText:"已用 "+(i===4?4:40+i)+"%"})).concat([A("dot","d1","家里的 GPT",{lightweightChat:true}),A("xiaodou","x1","小豆",{lightweightChat:true})]);
 const team=S.accounts.map(a=>k(a.providerId,a.uuid));
 S.groupChats=[g("g1","选题会",[M("r1","user",null,"","@全体成员 下周发什么选题？",{targets:team}),
  M("r2","assistant",team[0],"工作号","先做**工具对比**，搜的人多。",{task:{userMsgId:"r1",kind:"a2a_relay"}}),
  M("r3","assistant",team[1],"备用号","我觉得先做**新手教程**，对比类已经很多了。",{task:{userMsgId:"r1",kind:"a2a_relay"}}),
  M("r4","assistant",team[4],"资料号","两个都行，要看你想涨粉还是想卖课，这个得你定。",{task:{userMsgId:"r1",kind:"a2a_relay"}})],team)];
 S.promptTemplates=[{id:"p1",shortcut:"say-1",title:"每人一句话",content:"每人一句话，先说结论。"},{id:"p2",shortcut:"say-2",title:"别重复",content:"别重复别人说过的，只说不一样的地方。"}];
 S.activeGroupId=location.search.includes("windows")?"g1":null}
// 群里互传图片和文件
const PIC="data:image/svg+xml;utf8,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#ff8a4c"/><stop offset="1" stop-color="#ff4d8d"/></linearGradient></defs><rect width="480" height="320" fill="url(#g)"/><circle cx="360" cy="90" r="46" fill="#ffe27a"/><path d="M0 320 160 150 270 250 350 180 480 320Z" fill="#7a2f8f"/></svg>');
if(location.hash==="#media"){
 const pic={kind:"image",url:PIC,mimeType:"image/png",name:"宜兰海报.png",localPath:"pic.png",sizeBytes:182000};
 const doc={kind:"document",url:"",mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",name:"两天行程.docx",localPath:"plan.docx",textPreview:"第一天：上午坐火车，下午逛传艺中心\n第二天：礁溪泡脚",sizeBytes:36000};
 S.groupChats=[g("g1","周末去哪玩",[M("b1","user",null,"","@小豆 画张宜兰的海报，@工作号 写个行程",{targets:[k("xiaodou","x1"),k("muse","m1")]}),
  M("b2","assistant",k("xiaodou","x1"),"小豆","",{task:{userMsgId:"b1",kind:"reply"},media:[pic]}),
  M("b3","assistant",k("muse","m1"),"工作号","行程写好了，在文件里。",{task:{userMsgId:"b1",kind:"reply"},media:[doc]}),
  M("b4","user",null,"","照这张图配一段文案",{replyToId:"b2",targets:[k("muse","m1")],media:[doc,pic]})],mem)];
 S.activeGroupId=location.search.includes("windows")?"g1":null}
if(location.hash==="#rich"){ // 账号多、群多，什么都有一点
 const names=["工作号","备用号","资料号","文案号","选题号","翻译号","表格号","复盘号"];
 S.accounts=names.map((n,i)=>A("muse","t"+i,n,{quotaPercent:[58,12,96,73,40,88,65,31][i],quotaText:"已用 "+(100-[58,12,96,73,40,88,65,31][i])+"%",quotaDetail:Q("5小时限额","已用一些","将在 今天 21:30 重置",100-[58,12,96,73,40,88,65,31][i])}))
  .concat([A("dot","d1","家里的 GPT",{lightweightChat:true}),A("dot","d2","公司的 GPT",{lightweightChat:true}),A("xiaodou","x1","小豆",{lightweightChat:true,avatarUrl:"https://p3.example.invalid/avatar.png"})]);
 S.externalAgents=[{id:"claude",name:"Claude",kind:"local_cli",providerPreset:"claude_code",command:"claude",args:[],createdAtMs:now},{id:"grok",name:"Grok",kind:"local_cli",providerPreset:"grok_build",command:"grok",args:[],createdAtMs:now}];
 const m1=k("muse","t0"),m2=k("muse","t3"),gpt=k("dot","d1"),dou=k("xiaodou","x1"),cl=k("cli","claude"),gk=k("cli","grok");
 const T=(m,min)=>({...m,createdAtMs:now-min*60000});
 const talk=[T(M("k1","user",null,"","这周的视频讲哪个工具好？"),64),
  T(M("k2","assistant",m1,"工作号","建议讲**语音转文字**：新手一学就会，搜的人也多。",{task:{userMsgId:"k1",kind:"reply"}}),63),
  T(M("k3","assistant",gpt,"家里的 GPT","我也选语音转文字。开头先放一段乱糟糟的录音，再放整理好的稿子，对比很明显。",{task:{userMsgId:"k1",kind:"reply"}}),63),
  T(M("k4","assistant",dou,"小豆","可以顺便做一张前后对比的封面图。",{task:{userMsgId:"k1",kind:"reply"},media:[{kind:"image",url:PIC,mimeType:"image/png",name:"封面草图.png",localPath:"pic.png",sizeBytes:182000}]}),62),
  T(M("k5","user",null,"","把脚本写出来，30 秒以内",{targets:[m1]}),5),
  T(M("k6","assistant",m1,"工作号","脚本写好了：\n\n1. **0-5 秒** 放录音，字幕写「你是不是也这样记笔记？」\n2. **5-20 秒** 演示三步\n3. **20-30 秒** 对比成品，引导收藏\n\n完整版在文件里。",{task:{userMsgId:"k5",kind:"reply"},media:[{kind:"document",url:"",mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",name:"视频脚本.docx",localPath:"plan.docx",textPreview:"0-5 秒：放录音",sizeBytes:36000}]}),4)];
 S.groupChats=[{...g("g1","选题会",talk,[m1,m2,gpt,dou,cl,gk]),workflowMode:"parallel",maxRelayHops:2,sharedContext:"账号讲 AI 工具怎么用，观众是新手。说话要简单，每条不超过 60 秒。"},
  g("g2","周末去哪玩",[T(M("w1","assistant",m1,"工作号","宜兰两天，第二天泡脚。"),900)],[m1,gpt]),g("g3","翻译小组",[],[k("muse","t5"),gpt]),g("g4","旧项目",[],[m2])];
 window.__old={"group:g1":Array.from({length:30},(_,i)=>T(M("o"+i,i%2?"assistant":"user",i%2?gpt:null,i%2?"家里的 GPT":"",i===3?"封面用大字，别放太多图标。":"早前聊的第 "+(i+1)+" 句"),3000-i))};
 S.historyStarts={"group:g1":30};
 S.cueDirectChats=[{providerId:"dot",accountUuid:"d1",messages:[T(M("q1","user",null,"","语音转文字的软件，哪个免费？"),40),T(M("q2","assistant",gpt,"家里的 GPT","手机自带的录音软件多半就能转。要更准的话：\n\n- **电脑**：用一桌里的任何一个成员，直接把录音稿贴给它整理\n- **手机**：先用自带的转，再让它改错字"),39)],activeTopicId:"now",archivedTopics:Array.from({length:34},(_,i)=>({id:"old"+i,title:["给妈妈挑生日礼物","周报怎么写得短一点","视频标题帮我改三个","宜兰两天一夜怎么玩"][i%4]+(i>3?" "+(i+1):""),updatedAtMs:now-(i+1)*26*3600000,messages:i>9?[]:[T(M("t"+i,"user",null,"",i===5?"预算两千，她喜欢种花":"帮我想想"),60*26*(i+1)),T(M("u"+i,"assistant",gpt,"家里的 GPT","好的"),60*26*(i+1)-1)]}))},{providerId:"xiaodou",accountUuid:"x1",messages:[T(M("e1","user",null,"","今天几号？"),3),T({...M("e2","assistant",dou,"小豆",""),status:"error",error:"小豆对话请求失败: error sending request for url (https://www.example.com/chat): client error (Connect): dns error"},3)]}];
 for(let i=10;i<34;i++)S.historyStarts["direct:dot:d1:old"+i]=6+i;
 S.notes=[{id:"n1",title:"视频开头的三种写法",content:"先放问题，再放对比，最后放结果。",tags:[],pinned:false,sourceLabel:"选题会 · 工作号",createdAtMs:now,updatedAtMs:now}];
 S.activeGroupId=location.search.includes("windows")?"g1":null}
if(location.hash.startsWith("#relay")||location.hash==="#offline"){ // 六个 Muse 接力做视频；断线和顶替
 const names=["工作号","备用号","老号","新号","资料号","文案号"],left=[0,0,64,100,92,100];
 S.accounts=names.map((n,i)=>A("muse","t"+i,n,{quotaPercent:left[i],quotaText:left[i]?"剩余 "+left[i]+"%":"额度已用尽",quotaDetail:Q("5小时限额",left[i]?"剩余 "+left[i]+"%":"100%","将在 今天 21:30 重置",100-left[i])})).concat([A("dot","d1","家里的 GPT",{lightweightChat:true}),A("xiaodou","x1","小豆",{lightweightChat:true})]);
 const who=S.accounts.map(a=>k(a.providerId,a.uuid)),all=[...who];
 const texts=["清晨，写字楼大厅，阿姨推着清洁车走进来","电梯里，几个年轻人低头看手机，没人看她","她擦玻璃，看到玻璃里自己的倒影","会议室，老板对着客户发火","阿姨捡起地上揉成一团的方案","她在走廊把方案展开，认真看完","深夜，工具间，她拿笔在方案上改","第二天，老板在桌上发现改好的方案","老板翻到最后一页，愣住了","监控室，老板倒着看录像","画面里，阿姨坐在台阶上写字","老板追到楼下，叫住她"];
 const clip=(n)=>({kind:"image",url:PIC,mimeType:"image/png",name:"第"+String(n).padStart(2,"0")+"段.png",localPath:"pic.png",sizeBytes:9200000});
 const by=[0,0,0,1,1,1,1,2];
 const T=(m,min)=>({...m,createdAtMs:now-min*60000});
 const task=(i,x={})=>({userMsgId:"v0",kind:"reply",relayStep:i,...x});
 if(location.hash==="#offline"){
  S.linkIssues=[{providerId:"dot",uuid:"d1",kind:"offline",sinceMs:now-20000}];
  S.accounts[5].authState="authenticated";S.linkIssues.push({providerId:"muse",uuid:"t5",kind:"blocked",sinceMs:now-900000});
  const m=[who[1],who[3],who[6],who[7]];
  S.groupChats=[g("g1","选题会",[T(M("u1","user",null,"","这周的视频讲哪个工具好？",{targets:[who[3],who[6],who[7]]}),3),
   T(M("u2","assistant",who[3],"新号","建议讲**语音转文字**：新手一学就会，搜的人也多。",{task:{userMsgId:"u1",kind:"reply",standInFor:"备用号"}}),2),
   T(M("u3","assistant",who[7],"小豆","可以顺便做一张前后对比的封面图。",{task:{userMsgId:"u1",kind:"reply"}}),2),
   T(M("u4","assistant",who[6],"家里的 GPT","",{status:"queued",task:{userMsgId:"u1",kind:"reply",waitingLinkMs:now-20000}}),2)],m),g("g2","剧本接力",[],all)];
 }else{
  const state=location.hash.split("-")[1]||"live";
  const made=state==="new"?0:state==="done"?12:7,making=state==="live"||state==="closed";
  const steps=texts.map((x,i)=>{const w=i<made?(by[i]??2+(i%2)):i===made&&making?2:null;return {text:x,state:i<made?"done":w!==null?"making":"todo",byName:w===null?"":names[w],...(w===null?{}:{by:who[w],msgId:"v"+(i+1)})}});
  if(state==="fail"){Object.assign(steps[3],{state:"failed",error:"等了很久没等到第 4 段的成品"})}
  const run={id:"r1",userMsgId:"v0",brief:"竖屏 9:16，每段 10 秒，写实风格",output:"video",members:who.slice(0,6),current:2,steps,createdAtMs:now,state:state==="live"?"running":state==="done"?"done":"paused",...(state==="out"?{pause:"quota_out"}:state==="fail"?{pause:"by_user"}:state==="closed"?{pause:"app_closed"}:{})};
  const msgs=[T(M("v0","user",null,"","接力做 12 段视频\n\n竖屏 9:16，每段 10 秒，写实风格\n\n第 1 段："+texts[0]+"\n第 2 段："+texts[1]+"\n第 3 段："+texts[2]+"\n…后面还有 9 段",{targets:who.slice(0,6)}),40)];
  steps.forEach((s,i)=>{if(i===3)msgs.push(T(M("q3","assistant",who[0],names[0],"",{status:"error",error:"HTTP 429",task:task(3,{failKind:"quota"})}),25));if(s.msgId)msgs.push(T(M(s.msgId,"assistant",s.by,s.byName,"",{status:s.state==="making"?"streaming":s.state==="failed"?"error":"done",error:s.error??null,task:task(i),media:s.state==="done"?[clip(i+1)]:[]}),30-i*2))});
  S.groupChats=[{...g("g1","剧本接力",state==="new"?[]:msgs,all),workflowMode:"parallel",...(state==="new"?{}:{relayRun:run})},g("g2","选题会",[],[who[0],who[6]])];
 }
 S.activeGroupId=location.search.includes("windows")?"g1":null}
// 成员页的额度进度条。号和额度都是编的
if(location.hash.startsWith("#quota")){
 const face=(a,b,t)=>"data:image/svg+xml;utf8,"+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="80" height="80" fill="url(#g)"/><circle cx="29" cy="38" r="5" fill="#fff"/><circle cx="51" cy="38" r="5" fill="#fff"/><path d="${t}" stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round"/></svg>`);
 const sm="M28 52q12 10 24 0",fl="M30 54h20",o="M34 53q6 6 12 0";
 const mu=(i,n,used,sub,x={},c)=>A("muse","q"+i,n,{quotaPercent:100-used,quotaText:used>=100?"额度已用尽":"已用 "+used+"%",quotaDetail:Q("5小时限额",used+"%",sub,used),avatarUrl:face(...c),...x});
 S.accounts=[
  mu(1,"01 工作号",42,"将在 今天 18:30 重置",{quotaBorrowed:true,quotaAtMs:now-60000},["#5b8cff","#7ad1ff",sm]),
  mu(2,"02 备用号",91,"将在 今天 16:05 重置",{quotaBorrowed:true,quotaAtMs:now-3*3600000-1000},["#ff9a5a","#ffcf6b",o]),
  mu(3,"03 视频号",18,"将在 今天 20:10 重置",{quotaDetail:Q("5小时限额","18%","将在 今天 20:10 重置",18,"额外额度","已用 10%","有效期至 2027-01-31",10)},["#a374ff","#ff8fd0",sm]),
  mu(4,"04 老号",100,"将在 今天 15:20 重置",{quotaDetail:Q("5小时限额","100%","将在 今天 15:20 重置",100,"额外额度","已用 30%","有效期至 2027-01-31",30)},["#31c9a5","#8be36a",fl]),
  mu(5,"05 图片号",100,"将在 12月29日 09:00 重置",{},["#ff6f91","#ff9671",fl]),
  mu(6,"06 专门写小红书和朋友圈长文案的号",64,"将在 今天 22:45 重置",{quotaBorrowed:true,quotaAtMs:now-26*3600000,quotaDetail:Q("5小时限额","64%","将在 今天 22:45 重置",64,"额外额度","已用 45%","有效期至 2027-01-31",45)},["#4aa8ff","#5fe0c8",o]),
  A("muse","q7","07 新号",{authState:"logged_out"}),
  A("muse","q8","08 刚加的号",{quotaText:null}),
  mu(9,"09 翻译号",5,"将在 今天 23:00 重置",{quotaBorrowed:true,quotaAtMs:0},["#ffb03a","#ff7d7d",sm]),
  A("dot","d1","家里的 GPT",{lightweightChat:true}),
  A("xiaodou","x1","小豆",{lightweightChat:true,quotaText:"剩余 80%",quotaPercent:80,avatarUrl:face("#4f7bff","#9ab8ff",sm)})];
 const mk=(id,n,l)=>g(id,n,[],l.map(i=>k("muse","q"+i)));
 S.groupChats=[mk("g1","选题会",[1,2,3,4,6]),mk("g2","分段接力",[1,2,5,6,9]),{...g("g3","写文案",[],[k("muse","q7"),k("dot","d1"),k("xiaodou","x1")])}];
 S.cueDirectChats=[];S.externalAgents=[];S.activeGroupId=null}
const upd={currentVersion:"0.1.4",latestVersion:"0.1.5",hasUpdate:true,releaseNotes:"",pubDate:null,downloadUrl:"https://x",sha256:"x",filename:"a.exe",size:9000000,releasePageUrl:"https://x",channel:"public"};
let cb=0;
// 后台自己变了，告诉界面一声
const CB={},EV={};
const tell=()=>(EV["manager-state-changed"]??[]).forEach(h=>CB[h]?.({event:"manager-state-changed",id:h,payload:structuredClone(S)}));
const inv=async(c,a={})=>{window.__calls.push(c);
 if(c==="plugin:event|listen"){(EV[a.event]??=[]).push(a.handler);return ++cb}
 if(c.startsWith("plugin:"))return null;
 if(c==="check_for_updates")return upd;
 if(c==="load_chat_history")return (window.__old?.[a.owner]??[]).slice(0,a.before);
 if(c==="search_chat_history"){const q=a.query.toLowerCase(),out=[];
  const add=(owner,list)=>list.forEach(m=>{const i=m.content.toLowerCase().indexOf(q);if(i>=0)out.push({owner,id:m.id,role:m.role,senderName:m.senderName,snippet:m.content.slice(Math.max(0,i-14),i+40).replace(/\s+/g," "),createdAtMs:m.createdAtMs})});
  for(const x of S.groupChats)add("group:"+x.id,[...(window.__old?.["group:"+x.id]??[]),...x.messages]);
  for(const x of S.cueDirectChats){add(`direct:${x.providerId}:${x.accountUuid}:${x.activeTopicId??""}`,x.messages);for(const o of x.archivedTopics??[])add(`direct:${x.providerId}:${x.accountUuid}:${o.id}`,o.messages)}
  return out.filter(h=>h.owner.startsWith(a.within??"")).reverse()}
 if(c==="delete_direct_chat_topic"){const d=S.cueDirectChats.find(x=>x.accountUuid===a.uuid);d.archivedTopics=d.archivedTopics.filter(o=>o.id!==a.topicId)}
 const G=S.groupChats.find(x=>x.id===a.groupId);
 if(c==="update_group_workflow")Object.assign(G,{workflowMode:a.workflowMode,maxRelayHops:a.maxRelayHops,commander:a.commander,leadRounds:a.leadRounds||G.leadRounds});
 if(c==="update_group_knowledge")Object.assign(G,{sharedContext:a.sharedContext.trim(),memberRoles:a.memberRoles});
 if(c==="start_group_relay"){window.__relay=a;G.relayRun={id:"r2",userMsgId:"v0",brief:a.brief,output:a.output,members:a.members,current:0,createdAtMs:Date.now(),state:"running",steps:a.steps.map((text,i)=>({text,byName:i?"":"工作号",state:i?"todo":"making"}))};G.messages.push(M("v0","user",null,"",a.content,{targets:a.members}))}
 if(c==="control_group_relay"){window.__control=a;const r=G.relayRun;if(a.action==="close")G.relayRun=null;else if(a.action==="pause")r.state="stopping";else if(a.action==="skip")r.steps[a.step].state="skipped";else if(a.action==="redo"){r.steps[a.step].state="todo";r.state="running"}else{r.state="running";delete r.pause}}
 // 群发：私聊发一句，一秒后开始答；选题号说太频繁，补发就好了
 if(c==="send_direct_message"||c==="retry_direct_message"){(window.__sent??=[]).push([c,a.uuid,a.content??a.msgId,Date.now()]);
  let d=S.cueDirectChats.find(x=>x.providerId===a.providerId&&x.accountUuid===a.uuid);if(!d)S.cueDirectChats.push(d={providerId:a.providerId,accountUuid:a.uuid,messages:[]});
  const who=S.accounts.find(x=>x.uuid===a.uuid),again=c[0]==="r";if(!again)d.messages.push(M("bu"+a.uuid+d.messages.length,"user",null,"",a.content));
  const r=again?d.messages.find(x=>x.id===a.msgId):M("ba"+a.uuid+d.messages.length,"assistant",k(a.providerId,a.uuid),who.alias,"");if(!again)d.messages.push(r);
  Object.assign(r,{status:"sending",error:null});const bad=a.uuid==="s3"&&!again;
  setTimeout(()=>{Object.assign(r,bad?{status:"error",error:"Muse 说连得太频繁了（HTTP 429），过一两分钟再试"}:{status:"streaming",content:"三个标题："});tell()},700);
  if(!bad)setTimeout(()=>Object.assign(r,{status:"done",content:"三个标题：\n1. 开会不用记笔记了"}),2500)}
 if(c==="chat_sync_code")return ["yizhuo://link?u=eA&k=eA",FAKEQR];
 if(c==="chat_sync_start"||c==="chat_sync_join"){window.__sync=a;S.chatSync={...SYNC,devices:[{id:"a",name:"书房的电脑",platform:S.platform,current:true}]}}
 if(c==="chat_sync_leave"){window.__sync=a;S.chatSync={...SYNC,linked:false}}
 if(c==="chat_sync_match"){window.__sync=a;S.chatSync.others=S.chatSync.others.filter(o=>o.key.uuid!==a.theirs.uuid)}
 if(c==="check_links")S.linkIssues=(S.linkIssues??[]).filter(x=>x.kind!=="offline");
 if(c==="set_chat_muted"){const l=(S.settings.mutedChats??[]).filter(x=>x!==a.chatId);S.settings.mutedChats=a.muted?[...l,a.chatId]:l}
 if(c==="update_group_chat")Object.assign(G,{name:a.name??G.name,members:a.members??G.members});
 if(c==="chat_pair_open"){if(!S.chatSync.pair)S.chatSync.pair={host:true,state:"waiting",device:"",platform:"",digits:"",accounts:[],left:[],error:null};return {code:"yizhuo://wifi?a=192.168.1.8:47813&s=x",svg:FAKEQR,secs:180}}
 if(c==="chat_pair_close"){S.chatSync.pair=null;return null}
 if(c==="set_quota_stand_in")S.settings.quotaStandIn=a.enabled;
 if(c==="clear_group_messages")G.messages=[];
 if(c==="delete_group_chat"){S.groupChats=S.groupChats.filter(x=>x!==G);if(S.activeGroupId===a.groupId)S.activeGroupId=S.groupChats[0]?.id??null}
 if(c==="upsert_note")S.notes.unshift({id:"n"+(++cb),pinned:false,tags:[],...a,id:a.id??"n"+cb,createdAtMs:Date.now(),updatedAtMs:Date.now()});
 if(c==="export_chat_markdown"){window.__exported=a;return {filename:a.filename,savedPath:"下载/"+a.filename,downloadId:null}}
 if(c==="build_diagnostic_preview")return {reportServerConfigured:false,platform:"windows",appVersion:"0.1.5",osInfo:"Windows 11",logLines:12,byteSize:2048,meta:{},logsPreview:"log line"};
 if(c==="export_diagnostic_bundle")throw "写入本地诊断日志失败: disk full";
 if(c==="download_and_install_update")throw "更新包 SHA-256 校验失败，请重试";
 if(c==="summarize_group_round")S.groupChats[0].messages.push(M("s1","user",null,"",a.content,{targets:[a.member]}),
  M("s2","assistant",a.member,"","**结论**：下周两条都做，先发教程。\n\n**说法不一样**：\n- 工作号要先做工具对比，说搜的人多\n- 备用号要先做新手教程，说对比类太多\n\n**要你拍板**：下周先涨粉，还是先卖课？\n\n**接着做**：你定了以后，资料号找素材。",{task:{userMsgId:"s1",kind:"reply",summaryOf:a.roundMsgId}}));
 if(c==="switch_account"){S.activeAccount=k(a.providerId,a.uuid);S.activeGroupId=null;S.selectedProviderId=a.providerId}
 if(c==="select_group_chat"||c==="select_group"||c==="set_active_group"||c==="switch_group_chat"){S.activeGroupId=a.groupId;S.activeAccount=null}
 if(/^get_(sponsors|special_thanks|my_wins|current_lottery)$/.test(c))return null;
 if(c==="get_claude_status")return location.hash==="#claude-ok"?{installed:true,loggedIn:true,metered:false,problem:null}:location.hash==="#claude-in"?{installed:true,loggedIn:false,metered:false,problem:null}:{installed:false,loggedIn:false,metered:false,problem:null};
 if(c==="load_cached_media")return {cacheFile:a.cacheFile,mimeType:"image/svg+xml",dataBase64:btoa(decodeURIComponent(PIC.split(",").slice(1).join(","))),sizeBytes:900};
 if(c==="get_grok_status")return {installed:true,loggedIn:false,wrongVersion:false,problem:null};
 if(c==="start_grok_login")return a.withoutCode?{code:null,url:"https://auth.x.ai/oauth2/authorize?x=1"}:{code:"QX7P-2MKD",url:"https://accounts.x.ai/oauth2/device?user_code=QX7P-2MKD"};
 if(c==="get_im_channel_statuses"||/_(list|statuses|devices|adapters)$/.test(c))return [];
 if(/status|preview|scan/.test(c)||c.startsWith("get_")&&c!=="get_manager_state")return null;
 return structuredClone(S)};
// 电脑和手机同步聊天：?sync=on 两台都连上了，wait 刚开始、等手机来扫，off 断了；加 &lan 是同一个 WiFi，&pair=asking 等是扫码走到哪一步
const FAKEQR=(()=>{let r=7,d="";const n=29,eye=(x,y)=>(x<8&&y<8)||(x>n-9&&y<8)||(x<8&&y>n-9);
 for(let y=0;y<n;y++)for(let x=0;x<n;x++){r=(r*1103515245+12345)%2147483648;if(!eye(x,y)&&r%97<46)d+=`M${x} ${y}h1v1h-1z`}
 for(const [x,y] of [[0,0],[n-7,0],[0,n-7]])d+=`M${x} ${y}h7v7h-7zM${x+1} ${y+1}v5h5v-5zM${x+2} ${y+2}h3v3h-3z`;
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}"><path fill-rule="evenodd" d="${d}"/></svg>`})();
const SYNC={linked:true,url:"https://yizhuo-relay.example.workers.dev",state:"ok",error:null,lastOkMs:now,devices:[],others:[],busy:[],pending:0,clockOffSecs:0,maxFileBytes:30*1024*1024,lan:false,host:false,pair:null};
S.chatSync={...SYNC,linked:false,url:"",state:"",maxFileBytes:0};
if(new URLSearchParams(location.search).has("sync")){
 const kind=new URLSearchParams(location.search).get("sync"),pc=S.platform==="windows";
 const dev=[{id:"a",name:"书房的电脑",platform:"windows",current:pc},{id:"b",name:"Pixel 9",platform:"android",current:!pc}];
 S.chatSync={...SYNC,devices:kind==="wait"?dev.slice(0,1):dev};
 if(kind==="on"&&!pc){ // 手机上只登录了几个号
  const far=S.groupChats[0].members.filter(m=>m.providerId==="cli"||m.uuid==="t3");
  S.accounts=S.accounts.filter(a=>["t0","d1","x1"].includes(a.uuid));S.externalAgents=[];
  S.chatSync.others=far.map(key=>({key,name:{t3:"文案号",claude:"Claude",grok:"Grok"}[key.uuid],device:"书房的电脑"}));
  S.chatSync.busy=[{device:"书房的电脑",groupId:"g1",name:"Claude",waiting:false}];
  S.groupChats[0].messages.push({...M("k7","user",null,"","@Claude 标题再短一点",{targets:[k("cli","claude")]}),createdAtMs:now-20000})}
 if(kind==="on"&&pc)S.chatSync.others=[{key:k("muse","zz"),name:"手机上的号",device:"Pixel 9"}];
 if(kind==="off"){S.chatSync.state="offline";S.chatSync.error="连不上中转，联网后会自动接着同步"}
 if(new URLSearchParams(location.search).has("lan"))Object.assign(S.chatSync,{lan:true,host:pc,url:"lan://192.168.1.8:47813"})}
const PAIR=new URLSearchParams(location.search).get("pair");
if(PAIR){const pc=S.platform==="windows",key=u=>({providerId:S.accounts.find(a=>a.uuid===u)?.providerId??"muse",uuid:u});
 S.chatSync.pair={host:pc,state:PAIR,device:pc?"Ethan 的 iPhone":"",platform:pc?"ios":"",digits:PAIR==="waiting"?"":"4821",
  accounts:PAIR==="done"?[["t0","工作号"],["t3","文案号"],["d1","ChatGPT 主号"],["x1","小豆"]].map(([u,name],i)=>({key:key(u),name,had:i===0})):[],
  left:PAIR==="done"?["Claude","Grok"].map(name=>({name,computerOnly:true})):[],error:PAIR==="failed"?"电脑上没有同意这次连接":null};
 if(PAIR==="done"&&!pc){const a=S.accounts.find(x=>x.uuid==="x1");if(a)a.authState="logged_out"}}
// 群发用的号，都是编的
if(location.hash==="#blast"){
 const face=(a,b,t)=>"data:image/svg+xml;utf8,"+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="80" height="80" fill="url(#g)"/><circle cx="28" cy="36" r="5" fill="#fff"/><circle cx="52" cy="36" r="5" fill="#fff"/><path d="${t}" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round"/></svg>`);
 const sm="M28 52q12 10 24 0",fl="M30 54h20",o="M34 53q6 6 12 0";
 const mk=(i,n,used,c,x={})=>A("muse","s"+i,n,{lightweightChat:true,quotaPercent:100-used,quotaText:used>=100?"额度已用尽":"已用 "+used+"%",quotaDetail:Q("5小时限额",used+"%","将在 今天 21:30 重置",used),avatarUrl:face(...c),...x});
 S.accounts=[mk(1,"工作号",42,["#5b8cff","#7ad1ff",sm]),mk(2,"文案号",18,["#ff9a5a","#ffcf6b",o]),mk(3,"选题号",61,["#a06bff","#ff8ad1",sm]),mk(4,"资料号",7,["#31c9a5","#8be36a",fl]),mk(5,"备用号",100,["#ff6b8b","#ffb199",fl]),mk(6,"新号",0,["#37b6ff","#6b7bff",o],{authState:"logged_out",quotaText:null,quotaPercent:null,quotaDetail:null}),
  A("dot","d1","家里的 GPT",{quotaText:"额度充足",lightweightChat:true}),A("xiaodou","x1","小豆",{lightweightChat:true,quotaText:"剩余 80%",avatarUrl:face("#4f7bff","#9ab8ff",sm)})];
 S.groupChats=[g("g1","选题会",[M("k1","assistant",k("muse","s1"),"工作号","建议先讲语音转文字，新手一学就会。")],[k("muse","s1"),k("muse","s2"),k("xiaodou","x1")])];
 S.cueDirectChats=[];S.activeGroupId=location.search.includes("windows")?"g1":null}
window.__TAURI_INTERNALS__={invoke:inv,metadata:{currentWindow:{label:"manager"},currentWebview:{label:"manager",windowLabel:"main"}},transformCallback:f=>{CB[++cb]=f;return cb},unregisterCallback(){},convertFileSrc:x=>x};
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
