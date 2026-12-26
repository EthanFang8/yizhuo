import Foundation

/// 给 Muse 连别的软件时的授权页：哪些网址能在一桌里打开。安卓的 ConnectorAuth.kt 是同一套规矩，要改一起改。
enum ConnectorAuth {
  private static let hosts = [
    "pipedream.com", "composio.dev", "nango.dev", "merge.dev", "paragon.com", "smithery.ai",
    "login.microsoftonline.com", "login.live.com", "auth.atlassian.com", "api.notion.com",
    "accounts.spotify.com", "okta.com", "auth0.com", "duosecurity.com",
    "open.feishu.cn", "open.larksuite.com", "login.dingtalk.com",
  ]

  private static func isPlainHttps(_ url: URL) -> Bool {
    url.scheme?.lowercased() == "https" && url.user == nil && url.password == nil && (url.port == nil || url.port == 443)
  }

  static func isMuse(_ url: URL?) -> Bool {
    guard let url = url, isPlainHttps(url), let host = url.host?.lowercased() else { return false }
    return host == "muse.ai" || host.hasSuffix(".muse.ai")
  }

  /// 看着像授权或登录的第一步。只有从 Muse 自己的页面过去时才会来问
  static func looksLikeSignIn(_ url: URL) -> Bool {
    guard isPlainHttps(url), let host = url.host?.lowercased(), host.contains(".") else { return false }
    let keys = Set((URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map(\.name))
    let withClient: Set<String> = ["redirect_uri", "response_type", "scope", "state", "request_uri", "code_challenge"]
    if keys.contains("client_id") && !keys.isDisjoint(with: withClient) { return true }
    if keys.contains("response_type") && keys.contains("redirect_uri") { return true }
    if keys.contains("SAMLRequest") { return true }
    let parts = url.path.lowercased().split(separator: "/").map(String.init)
    if parts.contains(where: { ["oauth", "oauth2", "authorize"].contains($0) }) { return true }
    if host == "github.com" && parts.first == "apps" && parts.contains("installations") { return true }
    return hosts.contains { host == $0 || host.hasSuffix(".\($0)") }
  }

  /// 点了一个跟登录无关、又去别的网站的链接：不在授权窗口里开
  static func leaves(from: URL?, to: URL) -> Bool {
    guard let a = site(from), let b = site(to) else { return true }
    return a != b && !looksLikeSignIn(to)
  }

  private static func site(_ url: URL?) -> String? {
    guard let host = url?.host?.lowercased() else { return nil }
    return host.split(separator: ".").suffix(2).joined(separator: ".")
  }
}
