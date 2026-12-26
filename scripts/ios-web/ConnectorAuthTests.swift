import Tauri
import WebKit
import XCTest
@testable import AccountWeb

final class ConnectorAuthTests: XCTestCase {
  private var vc: AccountWebViewController!
  private var channel: Channel!
  private var outside: [URL] = []
  private static var seq: UInt64 = 0
  private let signIn = "https://github.com/login/oauth/authorize?client_id=Iv1.e2e&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb&state=1"

  func testWhichAddressesCount() {
    let yes = [signIn, "https://api.notion.com/v1/oauth/authorize?client_id=a&response_type=code", "https://mcp.linear.app/authorize?x=1",
               "https://github.com/apps/muse/installations/new", "https://acme.okta.com/app/x", "https://idp.example.com/sso?SAMLRequest=abc"]
    let no = ["https://example.com/", "http://github.com/login/oauth/authorize?client_id=a&state=1", "https://example.com/blog/oauth-explained",
              "https://u:p@github.com/login/oauth/authorize?client_id=a&state=1", "https://github.com:8443/login/oauth/authorize?client_id=a&state=1",
              "https://evilokta.com/", "https://example.com/connectors/list", "https://example.com/?client_id=a", "javascript:alert(1)"]
    for x in yes { XCTAssertTrue(ConnectorAuth.looksLikeSignIn(URL(string: x)!), x) }
    for x in no { XCTAssertFalse(ConnectorAuth.looksLikeSignIn(URL(string: x)!), x) }
    XCTAssertTrue(ConnectorAuth.isMuse(URL(string: "https://www.muse.ai/x")))
    for x in ["https://muse.ai.example.com/", "https://notmuse.ai/", "http://muse.ai/", "https://example.com/muse.ai"] {
      XCTAssertFalse(ConnectorAuth.isMuse(URL(string: x)), x)
    }
  }

  /// 装成停在某个网站的页面上，不连网也行
  private func open(_ base: String, provider: String = "muse", _ html: String = "<body>page</body>") {
    Self.seq += 1
    let spec = MobileAccountSessionSpec(
      providerId: provider, providerName: "Muse", uuid: UUID().uuidString, alias: "测试", autoAlias: false,
      entryUrl: "about:blank", allowedHosts: ["muse.ai", "meta.com", "facebook.com"], proxyUrl: nil, timezone: nil,
      timezoneInitScript: nil, switchSeq: Self.seq, viewInstanceId: Self.seq, isColdStart: false, desktopBridgeScript: nil)
    channel = Channel()
    outside = []
    AccountSessionCoordinator.shared.setEventChannel(channel)
    _ = AccountSessionCoordinator.shared.beginSession(spec)
    vc = AccountWebViewController(initialSpec: spec)
    vc.openOutside = { [weak self] in self?.outside.append($0) }
    let root = (UIApplication.shared.delegate as! HostDelegate).window!.rootViewController!
    root.dismiss(animated: false)
    vc.modalPresentationStyle = .fullScreen
    root.present(vc, animated: false)
    // 账号页面要先读完登录才载入首页，冷机器上能拖好几秒。不等它载完，下面放的页面会被它盖掉
    wait("首页载完", 90) { self.vc.currentMainWebView?.url?.absoluteString == "about:blank" && self.vc.currentMainWebView?.isLoading == false }
    vc.currentMainWebView!.loadHTMLString(html, baseURL: URL(string: base))
    // 网址会先变，内容后到。要页面自己说「我就是它，载完了」才算
    var says = "", asking = false
    wait("页面打开 \(base)", 90) {
      if !asking {
        asking = true
        self.vc.currentMainWebView?.evaluateJavaScript("location.href+' '+document.readyState") { r, _ in says = r as? String ?? ""; asking = false }
      }
      return says == base + " complete" && self.vc.mainPageUrl?.absoluteString == base
    }
  }
  private func pause(_ s: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(s)) }
  private func wait(_ what: String, _ s: TimeInterval = 40, line: UInt = #line, _ test: () -> Bool) {
    let end = Date().addingTimeInterval(s)
    while Date() < end { if test() { return }; pause(0.25) }
    XCTFail("等不到：\(what)（\(state())）", line: line)
  }
  private func state() -> String {
    let p = vc.popupWebView, told = vc.presentedViewController as? UIAlertController
    return "主页面 \(vc.currentMainWebView?.url?.absoluteString ?? "-")，已落地的是 \(vc.mainPageUrl?.absoluteString ?? "-")，弹窗 \(p == nil ? "没有" : vc.popupContainer.isHidden ? "藏着" : "开着")，网址 \(p?.url?.absoluteString ?? "-")，在加载 \(p?.isLoading ?? false)，顶上 \(vc.popupDomainLabel.text ?? "-")，授权中 \(vc.connectorAuthActive)，提示 \(told?.message ?? "-")"
  }
  /// 点 Muse 里的「连接」。外面的网站自己没打开、一桌也说了，就像人一样再点一次
  private func connect(_ code: String, line: UInt = #line) {
    for turn in 1...3 {
      js(vc.currentMainWebView, code, line: line)
      let end = Date().addingTimeInterval(40)
      while Date() < end, vc.presentedViewController == nil {
        if popup?.url?.host == "github.com", vc.popupDomainLabel.text == "🔒 github.com" { return }
        pause(0.25)
      }
      print("SLOW 第 \(turn) 次没打开：\(state())")
      guard let told = vc.presentedViewController as? UIAlertController else { break }
      XCTAssertEqual(told.title, "授权页没打开", line: line)
      told.dismiss(animated: false); pause(3)
    }
    XCTFail("授权页打不开（\(state())）", line: line)
  }
  @discardableResult private func js(_ view: WKWebView?, _ code: String, line: UInt = #line) -> Any? {
    var out: Any?, done = false
    guard let view = view else { XCTFail("没有页面可以跑脚本（\(state())）", line: line); return nil }
    let from = Date()
    view.evaluateJavaScript(code) { r, _ in out = r; done = true }
    wait("脚本跑完", 60, line: line) { done }
    let took = Date().timeIntervalSince(from)
    if took > 5 { print("SLOW 第 \(line) 行的脚本用了 \(Int(took)) 秒") }
    return out
  }
  private func shot(_ name: String) {
    let image = UIGraphicsImageRenderer(bounds: vc.view.bounds).image { _ in vc.view.drawHierarchy(in: vc.view.bounds, afterScreenUpdates: true) }
    try? FileManager.default.createDirectory(atPath: "/tmp/yizhuo-ios", withIntermediateDirectories: true)
    try? image.pngData()?.write(to: URL(fileURLWithPath: "/tmp/yizhuo-ios/ios-9-\(name).png"))
  }
  private var popup: WKWebView? { vc.popupContainer.isHidden ? nil : vc.popupWebView }

  func testSamePageSignInThenBack() {
    open("https://muse.ai/")
    connect("location.href='\(signIn)';1")
    pause(3); shot("connector")
    XCTAssertTrue(vc.connectorAuthActive)
    XCTAssertEqual(vc.currentMainWebView?.url?.host, "muse.ai", "主页面不该离开 Muse")
    XCTAssertEqual(js(popup, "typeof (window.webkit||{}).messageHandlers?.diehaoDesktop") as? String, "undefined", "授权页不该摸得到一桌的接口")
    // 点一个跟登录没关系的外站链接：交给 Safari，授权窗口不动
    js(popup, "(()=>{const a=document.createElement('a');a.href='https://example.com/';a.textContent='x';document.body.append(a);a.click()})();1")
    pause(2)
    XCTAssertEqual(outside.first?.host, "example.com")
    XCTAssertEqual(popup?.url?.host, "github.com")
    // 同一个网站里接着走
    js(popup, "location.href='https://github.com/login';1")
    wait("接着走") { self.popup?.url?.path == "/login" && self.popup?.isLoading == false }
    // 不加密的不行
    js(popup, "location.href='http://example.com/';1"); pause(2)
    XCTAssertEqual(popup?.url?.host, "github.com")
    // 走完回 Muse：窗口关掉，回到主页面，规矩收紧
    js(popup, "location.href='https://muse.ai/cb?code=1';1")
    wait("回到 Muse") { self.vc.popupWebView == nil && self.vc.popupContainer.isHidden }
    XCTAssertFalse(vc.connectorAuthActive)
  }

  /// 有的网站是带着表单（POST）回来的
  func testComesBackWithAForm() {
    open("https://muse.ai/")
    connect("location.href='\(signIn)';1")
    wait("授权页加载完") { self.popup?.isLoading == false }
    js(popup, "location.href='https://example.com/';1")
    wait("换到下一个网站") { self.popup?.url?.host == "example.com" && self.vc.popupDomainLabel.text == "🔒 example.com" }
    js(popup, "(()=>{const f=document.createElement('form');f.method='POST';f.action='https://muse.ai/';document.body.append(f);f.submit()})();1")
    wait("回到 Muse 并关掉") { self.vc.popupWebView == nil }
    XCTAssertFalse(vc.connectorAuthActive)
  }

  func testNewWindowSignInThenTightAgain() {
    open("https://muse.ai/")
    connect("window.w=window.open('\(signIn)');1")
    XCTAssertTrue(vc.connectorAuthActive)
    // 新窗口和主页面共用接口，别的网站发来的要当没听见
    js(popup, "try{window.webkit.messageHandlers.diehaoDesktop.postMessage(JSON.stringify({requestId:'bad',rawJson:'{\"tool\":\"desktop_screenshot\"}'}))}catch(e){};1")
    js(vc.currentMainWebView, "window.webkit.messageHandlers.diehaoDesktop.postMessage(JSON.stringify({requestId:'good',rawJson:'{\"tool\":\"desktop_screenshot\"}'}));1")
    pause(1)
    let asked = channel.sent.compactMap { $0["requestId"] as? String }
    XCTAssertEqual(asked, ["good"])
    js(popup, "location.href='https://muse.ai/cb?code=1';1")
    wait("规矩收紧") { !self.vc.connectorAuthActive }
  }

  /// 授权页打不开：说清楚，回到 Muse，不能闪一下就没了
  func testSaysSoWhenThePageWontOpen() {
    open("https://muse.ai/")
    js(vc.currentMainWebView, "location.href='https://nowhere.invalid/oauth/authorize?client_id=a&state=1';1")
    wait("说没打开") { (self.vc.presentedViewController as? UIAlertController)?.title == "授权页没打开" }
    XCTAssertNil(vc.popupWebView)
    XCTAssertFalse(vc.connectorAuthActive)
    XCTAssertEqual(vc.currentMainWebView?.url?.host, "muse.ai")
    vc.presentedViewController?.dismiss(animated: false); pause(1)
  }

  func testOtherSitesStayShut() {
    open("https://muse.ai/")
    for x in ["https://example.com/", "http://github.com/login/oauth/authorize?client_id=a&state=1"] {
      js(vc.currentMainWebView, "location.href='\(x)';1"); pause(4)
      XCTAssertNil(vc.popupWebView, x)
      XCTAssertEqual(vc.currentMainWebView?.url?.host, "muse.ai", x)
    }
    // 不是从 Muse 自己的页面过去的，不放
    open("https://www.facebook.com/")
    js(vc.currentMainWebView, "location.href='\(signIn)';1"); pause(4)
    XCTAssertNil(vc.popupWebView)
    XCTAssertFalse(vc.connectorAuthActive)
    // 别的号照旧
    open("https://muse.ai/", provider: "hark")
    js(vc.currentMainWebView, "location.href='\(signIn)';1"); pause(4)
    XCTAssertNil(vc.popupWebView)
  }
}
