import XCTest

// 在模拟器里把主要页面点一遍并截图。不登录任何账号。
final class Tap: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "com.ethanfang.yizhuo")

  func shot(_ name: String) {
    let png = XCUIScreen.main.screenshot().pngRepresentation
    try? png.write(to: URL(fileURLWithPath: "/tmp/yizhuo-ios/\(name).png"))
  }

  func tap(_ label: String, wait: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) {
    let el = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
    guard el.waitForExistence(timeout: wait) else {
      shot("missing-\(label.hashValue)")
      XCTFail("没有「\(label)」", file: file, line: line)
      return
    }
    el.tap()
    sleep(2)
  }

  /// 底下那一排在系统眼里不是按钮，按字找最靠下的
  func tab(_ label: String) {
    let all = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex
    guard let el = all.filter({ $0.isHittable }).max(by: { $0.frame.midY < $1.frame.midY }) else { XCTFail("底下没有「\(label)」"); return }
    el.tap(); sleep(2)
  }

  override func setUp() {
    continueAfterFailure = true
    app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
    app.launch()
    XCTAssertTrue(app.webViews.buttons.firstMatch.waitForExistence(timeout: 60))
    sleep(3)
  }

  func test1Home() {
    shot("1-home")
    tap("加账号或建群"); shot("2-plus")
    app.terminate(); app.launch(); sleep(6)
    tap("设置"); shot("3-settings")
    tap("关于与反馈"); shot("4-about")
  }

  func addAccount(_ name: String, _ id: String) {
    tap("加账号或建群")
    tap("加一个 \(name) 账号"); shot("5-\(id)-add")
    let go = app.webViews.buttons["创建并打开"]
    let field = app.webViews.textFields.firstMatch
    if id == "muse", field.waitForExistence(timeout: 5) {
      field.tap(); sleep(3); shot("5-keyboard")
      XCTAssertTrue(go.isHittable, "键盘挡住了「创建并打开」")
    }
    if go.waitForExistence(timeout: 5) { go.tap() }
    sleep(25); shot("6-\(id)-login")
    if id != "muse" { XCTAssertTrue(app.webViews.buttons["移除该账号"].exists, "\(name) 的登录窗口没自己打开") }
    XCTAssertEqual(app.state, .runningForeground, "\(name) 之后软件退出了")
  }

  func test2Muse() { addAccount("Muse", "muse") }
  func test3ChatGPT() { addAccount("ChatGPT", "chatgpt") }
  func test4Xiaodou() { addAccount("小豆", "xiaodou") }
  // 少了「用相机」的说明，系统会在问相机权限时直接关掉软件
  func test6Scan() {
    tap("加账号或建群"); tap("连电脑"); shot("8-sync")
    tap("扫电脑上的二维码")
    let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
    let asked = ask.waitForExistence(timeout: 10)
    shot("8-scan")
    if asked { ask.buttons.element(boundBy: ask.buttons.count - 1).tap(); sleep(3); shot("8-scan-allowed") }
    XCTAssertEqual(app.state, .runningForeground, "点扫码后软件退出了")
  }
  // 另一头装成电脑（scripts/ios-face-host.mjs）：连上以后，真的 iPhone 网页组件里头像要画得出来
  func test7Faces() throws {
    guard let code = try? String(contentsOfFile: "/tmp/yizhuo-ios/code.txt", encoding: .utf8) else { throw XCTSkip("没有电脑可连") }
    tap("加账号或建群"); tap("连电脑")
    // 折叠的那一行在系统眼里是什么控件说不准，按字找
    let more = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "贴连接码")).firstMatch
    if !more.waitForExistence(timeout: 10) { print(app.webViews.firstMatch.debugDescription); shot("9-missing"); XCTFail("没有「贴连接码」"); return }
    more.tap(); sleep(1); shot("9-paste")
    let field = app.webViews.textViews.firstMatch
    if !field.waitForExistence(timeout: 5) { print(app.webViews.firstMatch.debugDescription); XCTFail("没有贴连接码的框"); return }
    field.tap(); sleep(1); field.typeText(code); sleep(1)
    // 模拟器打长字偶尔会错一个，错了就连不上：核对过再点
    for _ in 0..<3 {
      let typed = (field.value as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if typed == code.trimmingCharacters(in: .whitespacesAndNewlines) { break }
      print("连接码打错了，重打一次：\(typed.count) / \(code.count)")
      field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: typed.count + 4)); sleep(1)
      field.typeText(code); sleep(1)
    }
    tap("用连接码连上"); sleep(12); shot("9-linked")
    let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
    if allow.exists { allow.buttons.element(boundBy: allow.buttons.count - 1).tap(); sleep(8) }
    app.terminate(); app.launch(); sleep(12); shot("9-faces-list")
    tab("成员"); shot("9-faces-members")
    tab("聊天"); tap("选题会"); sleep(2); shot("9-faces-group")
  }
  /// 前面那几个号先由脚本改成登录好的
  func test8Quota() throws {
    guard FileManager.default.fileExists(atPath: "/tmp/yizhuo-ios/code.txt") else { throw XCTSkip("没有电脑可连") }
    sleep(8); tab("成员"); shot("9-quota")
    // 额度跟着过来了：iPhone 自己问不到，是电脑说的
    for used in ["已用 36%", "已用 88%", "已用 52%"] {
      let bar = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", used)).firstMatch
      XCTAssertTrue(bar.waitForExistence(timeout: 5), "成员页没有「\(used)」")
    }
  }
  func test5Members() { sleep(3); shot("7-members") }
}
