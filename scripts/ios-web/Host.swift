import UIKit

enum AccountSessionLanguage {
  static func text(_ chinese: String, _ english: String) -> String { chinese }
  static func localizeTitle(_ raw: String) -> String { raw }
}

@main
final class HostDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  func application(_ app: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    window = UIWindow(frame: UIScreen.main.bounds)
    window?.rootViewController = UIViewController()
    window?.makeKeyAndVisible()
    return true
  }
}

enum IosMediaSaver {
  enum MediaKind { case image, video }
  static func photoLibraryMediaKind(mimeType: String, pathExtension: String) -> MediaKind? { nil }
  static func saveMediaFileToPhotoLibrary(fileUrl: URL, kind: MediaKind, completion: @escaping (Bool) -> Void) { completion(false) }
  static func presentShareSheet(fileUrl: URL, from: UIViewController?) {}
}
