#!/usr/bin/env bash
set -euo pipefail

unset HOMEBREW_ASK
export IPHONEOS_DEPLOYMENT_TARGET="16.0"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# IOS_SIM=1 打模拟器用的 .app，不设就打给 iPhone 的未签名 ipa
if [ "${IOS_SIM:-0}" = "1" ]; then
  RUST_TARGET=aarch64-apple-ios-sim
  SDK=iphonesimulator
else
  RUST_TARGET=aarch64-apple-ios
  SDK=iphoneos
fi

npm run build

if [ ! -f "src-tauri/gen/apple/project.yml" ]; then
  npm run tauri -- ios init --ci --skip-targets-install
fi

if [ -d "$ROOT_DIR/src-tauri/icons/ios" ] && [ -d "$ROOT_DIR/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset" ]; then
  cp -f "$ROOT_DIR/src-tauri/icons/ios/"*.png "$ROOT_DIR/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset/"
fi

cargo build --manifest-path src-tauri/Cargo.toml --target "$RUST_TARGET" --release --lib --features tauri/custom-protocol

LIB_SRC="$ROOT_DIR/src-tauri/target/$RUST_TARGET/release/libmulti_agent_account_manager_lib.a"
LIB_DST_DIR="$ROOT_DIR/src-tauri/gen/apple/Externals/arm64/release"
if [ ! -f "$LIB_SRC" ]; then
  echo "未找到编译后的 iOS 静态库: $LIB_SRC" >&2
  exit 1
fi
mkdir -p "$LIB_DST_DIR"
cp -f "$LIB_SRC" "$LIB_DST_DIR/libapp.a"

python3 - "$ROOT_DIR/src-tauri/gen/apple/project.yml" "$ROOT_DIR/src-tauri/tauri.conf.json" <<'PY'
import json
import pathlib
import re
import sys

path = pathlib.Path(sys.argv[1])
app_version = json.loads(pathlib.Path(sys.argv[2]).read_text(encoding="utf-8"))["version"]
text = path.read_text(encoding="utf-8")
orig = text

text = re.sub(
    r"(?m)^(\s*CFBundleShortVersionString:\s*).*$",
    rf'\1"{app_version}"',
    text,
)
text = re.sub(
    r"(?m)^(\s*CFBundleVersion:\s*).*$",
    rf'\1"{app_version}"',
    text,
)

if "- sdk: Network.framework" not in text:
    anchor = "      - sdk: WebKit.framework\n"
    if anchor in text:
        text = text.replace(anchor, anchor + "      - sdk: Network.framework\n", 1)
if "- sdk: AVFoundation.framework" not in text:
    anchor = "      - sdk: Network.framework\n"
    if anchor in text:
        text = text.replace(anchor, anchor + "      - sdk: AVFoundation.framework\n", 1)
for sdk_dep in ("CoreFoundation.framework", "SystemConfiguration.framework", "libresolv.tbd", "Photos.framework"):
    dep_line = f"- sdk: {sdk_dep}"
    if dep_line not in text:
        anchor = "      - sdk: AVFoundation.framework\n"
        if anchor in text:
            text = text.replace(anchor, f"{anchor}      {dep_line}\n", 1)

text = text.replace("      PRODUCT_NAME: 一桌\n", "      PRODUCT_NAME: Yizhuo\n")
if "        CFBundleDisplayName:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        CFBundleDisplayName: 一桌\n        LSRequiresIPhoneOS: true\n",
        1,
    )
if "        CFBundleDevelopmentRegion:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        CFBundleDevelopmentRegion: zh_CN\n        LSRequiresIPhoneOS: true\n",
        1,
    )
if "        CFBundleLocalizations:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        CFBundleLocalizations:\n          - zh_CN\n          - en\n        LSRequiresIPhoneOS: true\n",
        1,
    )
for key in ("LSSupportsOpeningDocumentsInPlace", "UIFileSharingEnabled"):
    if f"        {key}:" not in text:
        anchor = "        LSRequiresIPhoneOS: true\n"
        text = text.replace(anchor, f"{anchor}        {key}: true\n", 1)
if "        NSMicrophoneUsageDescription:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        LSRequiresIPhoneOS: true\n        NSMicrophoneUsageDescription: 用于在 AI 助手页面中进行实时语音对话\n",
        1,
    )
# 少了这句，一点扫码 iPhone 就会把软件关掉
if "        NSCameraUsageDescription:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        LSRequiresIPhoneOS: true\n        NSCameraUsageDescription: 用于扫电脑上的二维码连上聊天同步，或在 AI 助手页面中视频通话\n",
        1,
    )
# 同一个 WiFi 里连电脑：少了这句，iPhone 不会弹窗问，直接连不上
if "        NSLocalNetworkUsageDescription:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        LSRequiresIPhoneOS: true\n        NSLocalNetworkUsageDescription: 用于在同一个 WiFi 里连上你自己的电脑，同步聊天\n",
        1,
    )
if "        NSPhotoLibraryAddUsageDescription:" not in text:
    text = text.replace(
        "        NSMicrophoneUsageDescription: 用于在 AI 助手页面中进行实时语音对话\n",
        "        NSMicrophoneUsageDescription: 用于在 AI 助手页面中进行实时语音对话\n        NSPhotoLibraryAddUsageDescription: 保存图片和媒体文件到您的系统相册\n",
        1,
    )
if "        NSPhotoLibraryUsageDescription:" not in text:
    text = text.replace(
        "        NSPhotoLibraryAddUsageDescription: 保存图片和媒体文件到您的系统相册\n",
        "        NSPhotoLibraryAddUsageDescription: 保存图片和媒体文件到您的系统相册\n        NSPhotoLibraryUsageDescription: 访问您的系统相册以保存或选择图片\n",
        1,
    )
if "        NSAppTransportSecurity:" not in text:
    text = text.replace(
        "        LSRequiresIPhoneOS: true\n",
        "        LSRequiresIPhoneOS: true\n        NSAppTransportSecurity:\n          NSAllowsLocalNetworking: true\n",
        1,
    )

text = text.replace("      - path: LaunchScreen.storyboard\n", "")
text = text.replace("        UILaunchStoryboardName: LaunchScreen\n", "        UILaunchScreen: {}\n")

old_script = '          npm run -- tauri ios xcode-script'
new_script = '          [ "${SKIP_TAURI_XCODE_SCRIPT:-0}" = "1" ] || npm run -- tauri ios xcode-script'
if new_script not in text and old_script in text:
    text = text.replace(old_script, new_script, 1)

icons_block = (
    "        CFBundleIcons:\n"
    "          CFBundlePrimaryIcon:\n"
    "            CFBundleIconFiles:\n"
    "              - AppIcon60x60\n"
    "        CFBundleIcons~ipad:\n"
    "          CFBundlePrimaryIcon:\n"
    "            CFBundleIconFiles:\n"
    "              - AppIcon60x60\n"
    "              - AppIcon76x76\n"
    "              - AppIcon83.5x83.5\n"
)

text = text.replace("      - path: Assets.xcassets\n", "")
if "CFBundleIcons:" not in text:
    launch_anchor = "        UILaunchScreen: {}\n"
    if launch_anchor in text:
        text = text.replace(launch_anchor, launch_anchor + icons_block, 1)

if text != orig:
    path.write_text(text, encoding="utf-8")
PY

(
  cd "$ROOT_DIR/src-tauri/gen/apple"
  xcodegen generate --spec project.yml
)

OUT_DIR="$ROOT_DIR/src-tauri/target/$SDK"
BUILD_DIR="$OUT_DIR/Build"
SYM_DIR="$OUT_DIR/Sym"
OBJ_DIR="$OUT_DIR/Obj"
PAYLOAD_DIR="$OUT_DIR/Payload"
IPA_NAME="yizhuo_$(node -p "require('./src-tauri/tauri.conf.json').version")_ios_unsigned.ipa"
IPA_PATH="$OUT_DIR/$IPA_NAME"

rm -rf "$BUILD_DIR" "$PAYLOAD_DIR" "$IPA_PATH"
mkdir -p "$BUILD_DIR" "$SYM_DIR" "$OBJ_DIR"

SKIP_TAURI_XCODE_SCRIPT=1 xcodebuild \
  -project "$ROOT_DIR/src-tauri/gen/apple/multi-agent-account-manager.xcodeproj" \
  -target "multi-agent-account-manager_iOS" \
  -configuration release \
  -sdk "$SDK" \
  CONFIGURATION_BUILD_DIR="$BUILD_DIR" \
  SYMROOT="$SYM_DIR" \
  OBJROOT="$OBJ_DIR" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  DEVELOPMENT_TEAM="" \
  IPHONEOS_DEPLOYMENT_TARGET=16.0 \
  build

APP_PATH="$(find "$BUILD_DIR" -maxdepth 1 -name '*.app' -print -quit)"
if [ -z "$APP_PATH" ] || [ ! -d "$APP_PATH" ]; then
  echo "未找到构建产物 .app" >&2
  exit 1
fi

# 安装包里要带许可证和出处
cp -f "$ROOT_DIR/LICENSE" "$APP_PATH/LICENSE.txt"
cp -f "$ROOT_DIR/NOTICE" "$APP_PATH/NOTICE.txt"

ICON_SRC_DIR="$ROOT_DIR/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset"
cp -f "$ICON_SRC_DIR/AppIcon-60x60@2x.png" "$APP_PATH/AppIcon60x60@2x.png"
cp -f "$ICON_SRC_DIR/AppIcon-60x60@3x.png" "$APP_PATH/AppIcon60x60@3x.png"
cp -f "$ICON_SRC_DIR/AppIcon-76x76@2x.png" "$APP_PATH/AppIcon76x76@2x~ipad.png"
cp -f "$ICON_SRC_DIR/AppIcon-83.5x83.5@2x.png" "$APP_PATH/AppIcon83.5x83.5@2x~ipad.png"

if [ ! -f "$APP_PATH/Assets.car" ] && [ ! -f "$APP_PATH/AppIcon60x60@2x.png" ]; then
  echo "构建产物缺少 AppIcon（未生成 Assets.car 且无兜底 PNG）" >&2
  exit 1
fi
if ! plutil -p "$APP_PATH/Info.plist" | grep -q "CFBundleIcons"; then
  echo "构建产物 Info.plist 缺少 CFBundleIcons" >&2
  exit 1
fi

if [ "$SDK" = iphonesimulator ]; then
  codesign --force --deep --sign - "$APP_PATH"
  echo "$APP_PATH"
  exit 0
fi

mkdir -p "$PAYLOAD_DIR"
cp -R "$APP_PATH" "$PAYLOAD_DIR/"
APP_BASENAME="$(basename "$APP_PATH")"
rm -rf "$PAYLOAD_DIR/$APP_BASENAME/_CodeSignature"

(
  cd "$OUT_DIR"
  zip -qry "$IPA_NAME" "Payload"
)
rm -rf "$PAYLOAD_DIR"

echo "Generated unsigned IPA: $IPA_PATH"
ls -lh "$IPA_PATH"
