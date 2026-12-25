"""tauri android init 之后跑：图标、名字、版本号、压缩、改字体大小时不重开窗口。"""
import json
import pathlib
import re
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "src-tauri/gen/android/app"

subprocess.run(["node", str(ROOT / "scripts/sync-android-resources.mjs")], check=True)
for old in (APP / "src/main/res").glob("drawable*/ic_launcher_*.xml"):
    old.unlink()

# 登录信息不要跟着系统备份传出去
manifest = APP / "src/main/AndroidManifest.xml"
xml = manifest.read_text(encoding="utf-8")
if "allowBackup" not in xml:
    xml = xml.replace("<application", '<application\n        android:allowBackup="false"', 1)
# 改字体大小、显示大小、语言时系统默认把窗口拆掉重建，网页那层跟不上，再按返回就闪退。改成自己接着用
KEEP = "orientation keyboardHidden keyboard screenSize locale smallestScreenSize screenLayout uiMode fontScale density fontWeightAdjustment layoutDirection navigation touchscreen mcc mnc colorMode"
xml, changed = re.subn(r'android:configChanges="[^"]*"', f'android:configChanges="{"|".join(KEEP.split())}"', xml, count=1)
assert changed == 1, "AndroidManifest.xml 里没找到 configChanges"
manifest.write_text(xml, encoding="utf-8")

# 键盘和底部导航条不挡页面；状态栏有多高告诉页面，让它自己留位置
main = next((APP / "src/main/java").rglob("MainActivity.kt"))
package = re.search(r"^package .*$", main.read_text(encoding="utf-8"), re.M).group(0)
main.write_text(
    package
    + """

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.ldjx.accountmanager.MainWindow

class MainActivity : TauriActivity() {
  @Volatile private var topDp = 0f
  private var page: WebView? = null

  inner class Insets {
    @JavascriptInterface fun top(): Float = topDp
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val content = findViewById<View>(android.R.id.content)
    paint(content, resources.configuration)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, 0, bars.right, maxOf(bars.bottom, keyboard.bottom))
      topDp = bars.top / resources.displayMetrics.density
      page?.evaluateJavascript("window.__yizhuoInsets && window.__yizhuoInsets()", null)
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    page = webView
    webView.addJavascriptInterface(Insets(), "YizhuoInsets")
    // 系统把窗口拆掉重建时，返回键要在新窗口上重新装。等框架把这个网页配好了再装
    webView.post { if (!isDestroyed) MainWindow.reattach(this, webView) }
  }

  // 旧窗口的网页不关，会在后台一直跑
  override fun onDestroy() {
    super.onDestroy()
    page?.destroy()
    page = null
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    page?.settings?.textZoom = (newConfig.fontScale * 100).toInt()
    paint(findViewById(android.R.id.content), newConfig)
  }

  // 导航条后面那一小条的颜色，和页面底部接上
  private fun paint(view: View, config: Configuration) {
    val dark = config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    view.setBackgroundColor(Color.parseColor(if (dark) "#0A1222" else "#EBF6FF"))
  }
}
""",
    encoding="utf-8",
)

gradle = APP / "build.gradle.kts"
text = gradle.read_text(encoding="utf-8")
text = re.sub(r"\bcompileSdk\s*=\s*\d+", "compileSdk = 36", text)
text = re.sub(r"\btargetSdk\s*=\s*\d+", "targetSdk = 36", text)
if "isShrinkResources" not in text and "isMinifyEnabled = true" in text:
    text = text.replace("isMinifyEnabled = true", "isMinifyEnabled = true\n            isShrinkResources = true", 1)
if "useLegacyPackaging" not in text:
    # .so 不压缩，装得快；16KB 页的手机也能开
    text = text.replace(
        "    compileOptions {",
        "    packaging {\n        jniLibs {\n            useLegacyPackaging = false\n        }\n    }\n    compileOptions {",
        1,
    ) if "    compileOptions {" in text else text
gradle.write_text(text, encoding="utf-8")
print(text)
print(xml)
print(json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))["version"])
