// 一桌：把网络报错换成看得懂的话。只换带着内部说法的，本来就是大白话的原样留着
const INTERNAL =
  /noise|\bws\b|websocket|subscribe|chat\.stream|connect\b|socks|tunnel|代理隧道|直连目标|协议|握手|帧失败|会话重建|流结束|接口|os error|error sending|dns error|\btls\b|unexpected eof|timed? ?out|返回 ?http|http error|: ?http \d|\(http \d|请求[^，。]*(失败|超时|异常)|[a-z]+(::|\()[a-z]/i;

/** 换不了就返回空，照旧显示原话 */
export function plainNetworkError(raw: string, t: (text: string) => string = (text) => text): string {
  if (!INTERNAL.test(raw)) return "";
  const text = raw.toLowerCase();
  // 平台那边的拒绝各有各的意思，不当成网络问题
  if (/额度|quota|insufficient|风控|验证|封禁|captcha|banned|suspended/.test(text)) return "";
  if (/\b407\b|用户名或密码|代理认证/.test(text)) return t("代理的用户名或密码不对，去这个号的「名字和设置」里改一下。");
  if (/\b429\b|too many requests|频繁/.test(text)) return t("它说问得太频繁了，过一两分钟再试。");
  if (/\b(401|403|402)\b/.test(text)) return "";
  // 对方看过了、不收（比如模型名写错），跟网络没关系
  if (/http[^\d]{0,8}4\d\d\b/.test(text)) return "";
  if (/连接系统代理|系统代理\(|系统 socks5/.test(text)) return t("电脑上的代理没连上，看看代理软件开着没有，再试一次。");
  if (/代理服务器|上游代理|代理拒绝|代理池|socks5|发送代理 connect|读取代理 connect|代理隧道不可用/.test(text)) {
    return t("代理连不上，看看这个号的代理还能不能用，再试一次。");
  }
  if (/\b50[0234]\b/.test(text)) return t("对方的服务器这会儿没回应，过一会儿再试。");
  if (/中断|流结束|已关闭|重置|reset|closed|eof|broken pipe/.test(text)) return t("连接断了，没收到完整的回答，再试一次。");
  if (/超时|timeout|timed out|失败|error sending|dns|refused|unreachable|隧道|直连目标/.test(text)) {
    return t("连不上，看看网络通不通，再试一次。");
  }
  return "";
}
