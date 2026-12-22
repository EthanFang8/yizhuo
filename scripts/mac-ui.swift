// 打包机上用的小工具：通过系统的辅助功能看一桌的界面、点按钮。
// mac-ui tree | text <字> [秒] | gone <字> | focus <字> | press <字> [秒] | window
import AppKit
import ApplicationServices

func attr(_ e: AXUIElement, _ k: String) -> AnyObject? {
  var v: AnyObject?
  return AXUIElementCopyAttributeValue(e, k as CFString, &v) == .success ? v : nil
}
func label(_ e: AXUIElement) -> String {
  ["AXTitle", "AXDescription", "AXValue", "AXHelp", "AXPlaceholderValue"]
    .compactMap { attr(e, $0) as? String }.filter { !$0.isEmpty }.joined(separator: " | ")
}
func root() -> AXUIElement? {
  NSRunningApplication.runningApplications(withBundleIdentifier: "com.ethanfang.yizhuo").first
    .map { AXUIElementCreateApplication($0.processIdentifier) }
}
func walk(_ e: AXUIElement, _ depth: Int, _ visit: (AXUIElement, String, String, Int) -> Bool) -> Bool {
  if depth > 60 { return false }
  if visit(e, attr(e, "AXRole") as? String ?? "?", label(e), depth) { return true }
  for c in attr(e, "AXChildren") as? [AXUIElement] ?? [] where walk(c, depth + 1, visit) { return true }
  return false
}
func windows() -> [AXUIElement] { root().flatMap { attr($0, "AXWindows") as? [AXUIElement] } ?? [] }
func find(_ s: String, pressable: Bool) -> AXUIElement? {
  var hit: AXUIElement?
  for w in windows() {
    _ = walk(w, 0) { e, role, text, _ in
      if text.contains(s) && (!pressable || ["AXButton", "AXRadioButton", "AXCheckBox"].contains(role)) { hit = e; return true }
      return false
    }
    if hit != nil { break }
  }
  return hit
}

let a = CommandLine.arguments
guard AXIsProcessTrusted() else { print("没有辅助功能权限"); exit(3) }
let wait = a.count > 3 ? Double(a[3]) ?? 30 : 30
switch a[1] {
case "tree":
  for w in windows() {
    _ = walk(w, 0) { _, role, text, d in
      if !text.isEmpty { print(String(repeating: " ", count: d) + role + " " + text.prefix(120)) }
      return false
    }
  }
case "window":
  print(windows().count)
case "focus":
  guard let e = find(a[2], pressable: false) else { print("等不到：\(a[2])"); exit(1) }
  exit(AXUIElementSetAttributeValue(e, "AXFocused" as CFString, kCFBooleanTrue) == .success ? 0 : 1)
case "gone":
  exit(find(a[2], pressable: false) == nil ? 0 : 1)
case "text", "press":
  let end = Date().addingTimeInterval(wait)
  while true {
    if let e = find(a[2], pressable: a[1] == "press") {
      if a[1] == "press" {
        let r = AXUIElementPerformAction(e, "AXPress" as CFString)
        if r != .success { print("按不动 \(a[2])：\(r.rawValue)"); exit(1) }
      }
      print("OK \(a[1]) \(a[2])")
      exit(0)
    }
    if Date() > end { print("等不到：\(a[2])"); exit(1) }
    usleep(500_000)
  }
default: exit(2)
}
