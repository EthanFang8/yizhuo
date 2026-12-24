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
  func test5Members() { sleep(3); shot("7-members") }
}
