localStorage.setItem("maam_language","zh-CN");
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
const S=window.__snap={stateVersion:1,platform:location.search.includes("ios")?"ios":"android",providers:[P("muse","Muse · Meta","Muse"),P("dot","ChatGPT · Dot","Dot"),P("xiaodou","小豆 · 豆包","小豆"),P("hark","Hark","Hark")],accounts:accts,selectedProviderId:"muse",activeAccount:null,switchingAccount:null,warmAccounts:[],lastCommitted:null,pendingCleanup:[],conflicts:[],notice:null,modalActive:false,
 settings:{minimizeToTray:true,preventSleep:false,telemetryEnabled:false,globalShortcut:"",autoApprove:false,isolateSameProxyKeepAlive:false,silentSyncIntervalMins:10,enableProtocolTransport:true,uiZoomPercent:100,replyNotificationEnabled:true,replySoundEnabled:true,replySoundPreset:"crystal",replySoundVolume:60,notifyOnlyWhenBackground:true},
 globalShortcutActive:false,globalShortcutError:null,externalAgents:[],cueDirectChats:[
  {providerId:"dot",accountUuid:"d1",messages:[M("q1","user",null,"","Hello"),M("q2","assistant",k("dot","d1"),"家里的 GPT","Hi there"),M("q3","assistant",k("dot","d1"),"家里的 GPT","",{status:"error",error:"ChatGPT Dot 鉴权已过期，请重新登录"})]},
  {providerId:"xiaodou",accountUuid:"x1",messages:[]}],
 groupChats:[g("g1","周末去哪玩",[
   M("a1","user",null,"","周末想带孩子出去玩两天，帮忙排一下",{targets:[k("muse","m1")]}),
   M("a2","assistant",k("muse","m1"),"工作号","可以去宜兰：\n\n1. **第一天** 上午坐火车，下午逛传艺中心\n2. **第二天** 礁溪泡脚，傍晚回来\n\n@家里的 GPT 你查一下这两天的天气",{task:{userMsgId:"a1",kind:"a2a_relay"}}),
   M("a3","assistant",k("dot","d1"),"家里的 GPT","",{status:"waiting_approval",pendingApproval:{id:"ap",kind:"tool",title:"搜索网页",summary:"查宜兰周末天气",options:[]}}),
   M("a4","assistant",k("xiaodou","x1"),"小豆","",{status:"error",error:"小豆登录态已失效，请重新登录或导入 Cookie"}),
   M("a5","assistant",k("xiaodou","x1"),"小豆","",{status:"streaming"}),
   M("a6","assistant",k("xiaodou","x1"),"小豆","",{status:"needs_auth"}),
   M("a7","assistant",k("xiaodou","x1"),"小豆","",{status:"queued"}),
 ],mem),g("g2","写文案",[],mem)],historyStarts:{},activeGroupId:"g1",proxyPools:[],accountErrors:[],protocolCaptureEnabled:false,customProviders:[],promptTemplates:[],notes:[]};
if(location.hash==="#few"){S.accounts=accts.slice(0,2);S.groupChats=[];S.activeGroupId=null}
if(location.hash==="#home"){S.activeGroupId=null}
if(location.hash==="#empty"){S.accounts=[];S.groupChats=[];S.cueDirectChats=[];S.activeGroupId=null}
const upd={currentVersion:"0.1.4",latestVersion:"0.1.5",hasUpdate:true,releaseNotes:"",pubDate:null,downloadUrl:"https://x",sha256:"x",filename:"a.exe",size:9000000,releasePageUrl:"https://x",channel:"public"};
let cb=0;
const inv=async(c,a={})=>{window.__calls.push(c);
 if(c==="plugin:event|listen")return ++cb;
 if(c.startsWith("plugin:"))return null;
 if(c==="check_for_updates")return upd;
 if(c==="load_chat_history")return {messages:[],hasMore:false};
 if(c==="build_diagnostic_preview")return {reportServerConfigured:false,platform:"windows",appVersion:"0.1.5",osInfo:"Windows 11",logLines:12,byteSize:2048,meta:{},logsPreview:"log line"};
 if(c==="export_diagnostic_bundle")throw "写入本地诊断日志失败: disk full";
 if(c==="download_and_install_update")throw "更新包 SHA-256 校验失败，请重试";
 if(c==="switch_account"){S.activeAccount=k(a.providerId,a.uuid);S.activeGroupId=null;S.selectedProviderId=a.providerId}
 if(c==="select_group_chat"||c==="select_group"||c==="set_active_group"||c==="switch_group_chat"){S.activeGroupId=a.groupId;S.activeAccount=null}
 if(/^get_(sponsors|special_thanks|my_wins|current_lottery)$/.test(c))return null;
 if(c==="get_claude_status")return location.hash==="#claude-ok"?{installed:true,loggedIn:true,metered:false,problem:null}:location.hash==="#claude-in"?{installed:true,loggedIn:false,metered:false,problem:null}:{installed:false,loggedIn:false,metered:false,problem:null};
 if(c==="get_im_channel_statuses"||/_(list|statuses|devices|adapters)$/.test(c))return [];
 if(/status|preview|scan/.test(c)||c.startsWith("get_")&&c!=="get_manager_state")return null;
 return structuredClone(S)};
window.__TAURI_INTERNALS__={invoke:inv,metadata:{currentWindow:{label:"manager"},currentWebview:{label:"manager",windowLabel:"main"}},transformCallback:()=>++cb,unregisterCallback(){},convertFileSrc:x=>x};
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
