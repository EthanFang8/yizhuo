# 安卓正式签名（只做一次）

安卓认签名：以后每一版都要用同一把密钥签，不然手机装不上新版，只能卸载重装，登录和聊天会丢。所以这把密钥由你自己做、自己存。

1. 在 Windows 的开始菜单搜 PowerShell，打开，把下面这段从 `& {` 到最后的 `}` 整段粘贴进去，按回车，按提示起一个密码。

```powershell
& {
  $p = Read-Host "给密钥起个密码" -AsSecureString
  $f = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "yizhuo-android-key.pfx"
  $c = New-SelfSignedCertificate -Type Custom -Subject "CN=yizhuo" -KeyAlgorithm RSA -KeyLength 3072 -HashAlgorithm SHA256 -KeyExportPolicy Exportable -NotAfter (Get-Date).AddYears(30) -CertStoreLocation Cert:\CurrentUser\My
  Export-PfxCertificate -Cert $c -FilePath $f -Password $p | Out-Null
  Remove-Item "Cert:\CurrentUser\My\$($c.Thumbprint)"
  [Convert]::ToBase64String([IO.File]::ReadAllBytes($f)) | Set-Clipboard
  Write-Host "做好了：$f，内容已复制"
}
```

2. 打开仓库的 Settings → Secrets and variables → Actions，点 New repository secret，加两条：
   - `ANDROID_KEY_PFX`：直接粘贴（上一步已经复制好了）。
   - `ANDROID_KEY_PASSWORD`：刚才起的密码。
3. 把「文档」里的 `yizhuo-android-key.pfx` 和密码另外存一份，例如密码管理器或 U 盘。两样都丢了就没法再出能直接升级的新版。

密钥和密码不要发到聊天里，也不要放进仓库。没加这两条时，打包用的是临时签名，只能试装。
