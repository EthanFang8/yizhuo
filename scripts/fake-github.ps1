# 打包机上把 github.com 临时指到本机，在装好的软件里真点一次更新，完了改回来。
# 用法：./scripts/fake-github.ps1 <新版安装包> <新版 latest.json>；FROM_OLD=1 表示现在装的是上一个公开版
param([string]$Installer, [string]$Manifest)
$work = New-Item -ItemType Directory (Join-Path $env:RUNNER_TEMP "fake-github-$(Get-Random)")
$ssl = "C:/Program Files/Git/usr/bin/openssl.exe"
Set-Content "$work/leaf.ext" "subjectAltName=DNS:github.com,DNS:api.github.com`nbasicConstraints=critical,CA:FALSE`nextendedKeyUsage=serverAuth"
& $ssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=yizhuo update test" -addext "basicConstraints=critical,CA:TRUE" -keyout $work/ca.key -out $work/ca.pem 2>$null
& $ssl req -newkey rsa:2048 -nodes -subj "/CN=github.com" -keyout $work/leaf.key -out $work/leaf.csr 2>$null
& $ssl x509 -req -in $work/leaf.csr -CA $work/ca.pem -CAkey $work/ca.key -CAcreateserial -days 2 -extfile $work/leaf.ext -out $work/leaf.pem 2>$null
$ca = Import-Certificate -FilePath $work/ca.pem -CertStoreLocation Cert:/LocalMachine/Root
$hosts = "$env:SystemRoot/System32/drivers/etc/hosts"
$saved = Get-Content $hosts -Raw
try {
  Add-Content $hosts "`n127.0.0.1 github.com api.github.com"
  Clear-DnsClientCache
  $dir = Get-ChildItem "$env:LOCALAPPDATA","$env:ProgramFiles" -Directory | Where-Object { Test-Path (Join-Path $_.FullName "yizhuo.exe") } | Select-Object -First 1
  node scripts/update-e2e.mjs (Join-Path $dir.FullName "yizhuo.exe") $Installer $Manifest $work/leaf.pem $work/leaf.key
  $code = $LASTEXITCODE
} finally {
  Set-Content $hosts $saved
  Remove-Item $ca.PSPath
  Clear-DnsClientCache
}
exit $code
