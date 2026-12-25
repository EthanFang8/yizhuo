& {
    $ErrorActionPreference = 'Stop'
    if (Get-Process -Name yizhuo -ErrorAction SilentlyContinue) {
        Write-Host '请先退出一桌再安装'
        return
    }
    if (-not [Environment]::Is64BitOperatingSystem) {
        throw '一桌需要 64 位 Windows。'
    }
    $releases = 'https://github.com/EthanFang8/yizhuo/releases'
    $dir = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))
    try {
        $ProgressPreference = 'SilentlyContinue'
        Write-Host '正在下载一桌…'
        $manifest = Invoke-RestMethod "$releases/latest/download/latest.json"
        $version = $manifest.version
        $hash = $manifest.platforms.windows.sha256
        if ($version -notmatch '^\d+\.\d+\.\d+$' -or $hash -notmatch '^[0-9a-f]{64}$') {
            throw '最新版缺少 Windows 安装信息，请到 Releases 页面查看。'
        }
        $exe = Join-Path $dir.FullName 'yizhuo-setup.exe'
        Invoke-WebRequest -UseBasicParsing "$releases/download/v$version/yizhuo_${version}_x64-setup.exe" -OutFile $exe
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash -ne $hash) {
            throw '安装包校验失败，请重新下载。'
        }
        if (Get-Process -Name yizhuo -ErrorAction SilentlyContinue) {
            Write-Host '请先退出一桌再安装'
            return
        }
        Write-Host "正在安装一桌 $version…"
        $installer = Start-Process -FilePath $exe -ArgumentList '/S', '/R' -PassThru
        $null = $installer.Handle
        $installer.WaitForExit()
        if ($installer.ExitCode -ne 0) {
            throw "安装失败（退出码 $($installer.ExitCode)）。请退出一桌后重试。"
        }
    } finally {
        Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
}
