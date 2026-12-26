# 代理接管

让 [Pi Roam](https://www.npmjs.com/package/@earendil-works/pi-roam) 主服务中不读代理变量的外网连接也走 `HTTPS_PROXY`，不需要开启 Clash 等代理软件的 TUN 模式。插件名为 `posvdm.proxy`。

适用于这种情况：已经为 Roam 设置了代理变量，模型可以使用，但经 [Radius](https://radius.earendil.com) 远程打开 Roam 时一直停在 “This Pi is taking a while”。Roam 1.10 连接 Radius 的隧道不读代理变量，直连线路差时，页面无法及时加载。

## 安装

需要 Pi Roam 1.10 或更高的 1.x 版本。如果 Roam 支持从 npm 安装插件，运行：

```sh
pi-roam plugin install npm:pi-roam-proxy
```

如果 Roam 没有附带 npm（如 macOS App 或 Windows 版），可从 npm 下载包，解压到 `~/.config/pi/plugins/pi-roam-proxy/`，让 `plugin.json` 位于这个目录的顶层。不需要在目录中运行 `npm install`。只用一种安装方式。手动更新时，先把原目录移到插件目录以外，再重新安装。

### macOS 和 Linux（手动安装）

```sh
(
  set -e
  dest="$HOME/.config/pi/plugins/pi-roam-proxy"
  archive=$(mktemp)
  trap 'rm -f "$archive"' EXIT
  curl -fsSL https://registry.npmjs.org/pi-roam-proxy/-/pi-roam-proxy-0.1.1.tgz -o "$archive"
  mkdir -p "$HOME/.config/pi/plugins"
  mkdir "$dest"
  tar -xzf "$archive" -C "$dest" --strip-components=1
)
```

### Windows（PowerShell）

```powershell
$folder = "$HOME/.config/pi/plugins/pi-roam-proxy"
if (Test-Path $folder) { throw "目录已存在，请先移到别处：$folder" }
$pkg = Invoke-RestMethod 'https://registry.npmjs.org/pi-roam-proxy/latest'
$archive = Join-Path $env:TEMP "pi-roam-proxy-$([guid]::NewGuid()).tgz"
try {
  Invoke-WebRequest $pkg.dist.tarball -OutFile $archive -ErrorAction Stop
  New-Item -Type Directory -Path $folder -ErrorAction Stop | Out-Null
  & "$env:SystemRoot/System32/tar.exe" -xzf $archive -C $folder --strip-components=1
  if ($LASTEXITCODE) { throw '解压失败' }
} finally {
  Remove-Item $archive -ErrorAction SilentlyContinue
}
```

手动安装后，如果 Roam 已在运行，执行 `pi-roam apply` 加载插件。已经建立的 Radius 连接不会改变线路，需在“全局 → Radius”中关闭再打开远程访问，或重启 Roam。

## 代理变量

插件没有设置界面，读取启动 Roam 时的环境变量，修改后需重启 Roam：

| 变量 | 作用 |
| --- | --- |
| `HTTPS_PROXY` | 代理地址，须以 `http://` 或 `https://` 开头，可以带用户名和密码，其中的特殊字符须编码（如 `%` 写成 `%25`）。不支持 `socks5://`。Clash 填混合端口，如 `http://127.0.0.1:7890`。 |
| `NO_PROXY` | 直连的地址，用逗号分隔，写法与 [Node.js 的 HTTP Agent](https://nodejs.org/api/http.html#built-in-proxy-support) 相同。本机地址始终直连。 |
| `NODE_USE_ENV_PROXY` | 设为 `1` 后，Node.js 自己发起的普通 HTTP 请求（如模型请求）也走代理。本插件不依赖它，建议一并设置。 |

没有设置 `HTTPS_PROXY` 时插件不起作用。地址无法使用时，插件不生效并在 Roam 的日志中报错。

## 行为和限制

- 设置后，代理软件没有运行时远程访问会断开，不会自动改为直连。在本机打开 Roam 不受影响。
- 只处理主服务发起的 TLS 连接。会话进程、SSH 和 Agent 运行的命令不在范围内，其中读取代理变量的程序仍按变量走代理。
- 目标网站最终走哪条线路，由代理软件的规则决定。
- 插件替换主服务的 `tls.connect` 函数，更新 Roam 后可能失效。停用或删除插件后恢复原样。

### 确认生效

重新打开远程访问后，在代理软件的连接列表中查找 `radius.pi.dev`。能找到进程为 `node`、一直保持的连接，说明 Radius 已经过代理。短暂出现的连接可能只是普通请求。

## 开发

需要 Node.js 26.15.1 或更高版本，测试还需要 `openssl`。

```sh
npm ci --ignore-scripts
npm run check
npm test
```

实现方式、测试和发布流程见[维护说明](https://github.com/PosvdM/pi-roam-proxy/blob/main/docs/maintenance.md)。

## 许可证

[GNU AGPL-3.0-or-later](https://github.com/PosvdM/pi-roam-proxy/blob/main/LICENSE)
