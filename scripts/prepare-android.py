"""tauri android init 之后跑：图标、名字、版本号、压缩。"""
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
manifest.write_text(xml, encoding="utf-8")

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
