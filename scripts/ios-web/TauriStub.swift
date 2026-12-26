// 测试用的替身：只有打开账号网页那份代码用到的这一点
public typealias JsonObject = [String: Any?]
public enum JsonValue { case dictionary(JsonObject) }
public final class Channel {
  public private(set) var sent: [JsonObject] = []
  public init() {}
  public func send(_ value: JsonValue) {
    if case .dictionary(let d) = value { sent.append(d) }
  }
}
