# 代理接管插件维护说明

## 实现

Radius 插件（`plugins/radius/relay-dial.ts`）和 `ws` 直接调用 `tls.connect`。`NODE_USE_ENV_PROXY` 只作用于 HTTP Agent 和 `fetch`，Roam 也没有替换连接方式的入口，因此插件在主服务进程内替换 `tls.connect`。

- `server.ts` 用 `self.open` 安装和还原替换，Roam 重新加载或停用插件时不留下旧代码。
- `install.ts` 替换 `tls.connect`，并调用 `syncBuiltinESMExports`，使 `import { connect } from "node:tls"` 得到同一个函数。带 `socket` 的调用已经选好线路，Node.js 自己建立的代理隧道也属于这种，必须放行，否则会重复代理。Node.js 连接 `https://` 代理本身时不带 `socket`，由 `env.ts` 按代理地址放行。替换后的函数记着最初的 `tls.connect`，新旧两代同时存在时不会层层嵌套。
- `tunnel.ts` 建立 CONNECT 隧道。`tls.connect` 要同步返回，所以先返回 `Duplex`，隧道建好前暂存 TLS 握手，30 秒内没有建好就报错。隧道流须保持可半开，否则对方关闭后来不及读走的数据会丢失。`install.ts` 再把 `TLSSocket` 的 `allowHalfOpen` 设回调用方的值，使它和直连时一样自动关闭。
- `env.ts` 读取代理变量。规则须与 Node.js 的 HTTP Agent（`lib/internal/http.js` 的 `ProxyConfig`）一致，否则同一个地址会因发起方式不同而走不同的线路。

经过隧道的 `TLSSocket` 没有 `remoteAddress`，也不触发 `connect` 事件，只触发 `secureConnect`。它的 `ref` 和 `unref` 由 `install.ts` 转给到代理的连接。握手完成前不写数据就调用 `end()`，会报 `ERR_STREAM_WRITE_AFTER_END`，直连时不会。

Roam 启动时，插件和 Radius 的加载没有约定先后。如果 Radius 的控制连接先建立，它会直连到下次重连为止；传输页面内容的连接在打开页面时才建立，不受影响。

## 测试

`test/servers.ts` 提供本机 TLS 服务和 CONNECT 代理，用不存在的域名 `relay.test` 确认连接经过代理。`test/plugin.test.ts` 在临时 Roam 实例中加载插件。测试先把插件复制到临时目录，因为 Roam 不允许插件目录嵌套，而开发依赖里有内置插件。

更新 Roam 后，如果远程访问又变为直连，先检查 `relay-dial.ts` 和 `remote-link.ts` 是否仍使用 `tls.connect`。

## 发布

同步修改 `package.json`、`package-lock.json` 和 `plugin.json` 的版本号，以及 README 中 macOS 和 Linux 安装命令的版本号。创建标签为 `v<版本>` 的 GitHub Release，`publish.yml` 将运行检查和测试，核对版本后通过 npm Trusted Publishing 发布。工作流文件名必须与 npm 的绑定一致。
