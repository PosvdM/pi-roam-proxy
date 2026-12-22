// Radius 插件和 ws 直接调用 tls.connect，不经过会读代理变量的 HTTP Agent，也没有可配置的入口，只能替换这个函数。

import { syncBuiltinESMExports } from "node:module";
import tls, { type TLSSocket, type ConnectionOptions as TlsOptions } from "node:tls";
import type { ProxyRoute } from "./env.ts";
import { Tunnel } from "./tunnel.ts";

/** `allowHalfOpen` 和 `signal` 有效，但 @types/node 没有写。 */
type ConnectionOptions = TlsOptions & { allowHalfOpen?: boolean; signal?: AbortSignal };

type Connect = (...args: unknown[]) => TLSSocket;

const ORIGINAL = Symbol.for("posvdm.proxy.original");

/** 让本进程的 TLS 连接走代理，返回还原函数。 */
export function install(proxy: ProxyRoute): () => void {
	const current = tls.connect as Connect & { [ORIGINAL]?: Connect };
	// 重新加载插件时，新一代可能先于旧一代退出。取最初的函数，避免一层套一层。
	const original = current[ORIGINAL] ?? current;
	const connect = Object.assign(
		(...args: unknown[]) => {
			const options = optionsOf(args);
			// 自带 socket 的连接已经选好线路（包括 Node.js 自己建立的代理隧道），path 是本机套接字。
			if (options.socket || options.path) return original(...args);
			// 已中止的连接由原函数报错。它不会销毁传入的 socket。
			if (options.signal?.aborted) return original(...args);
			const host = options.host ?? "localhost";
			const port = Number(options.port);
			// 没有端口或端口无效时由原函数报错。
			if (!(Number.isInteger(port) && port > 0 && port < 65_536) || proxy.bypass(host, port))
				return original(...args);
			const socket = new Tunnel(proxy, host, port, original);
			return overTunnel(original, { ...options, socket }, args);
		},
		{ [ORIGINAL]: original },
	);
	replace(connect);
	return () => {
		if ((tls.connect as Connect) === connect) replace(original);
	};
}

function overTunnel(original: Connect, options: ConnectionOptions & { socket: Tunnel }, args: readonly unknown[]) {
	try {
		const secure = original(
			options,
			args.find((arg) => typeof arg === "function"),
		);
		// 传入 socket 时 tls.connect 不处理 timeout，allowHalfOpen 则沿用 socket 的值。
		if (options.timeout) secure.setTimeout(options.timeout);
		secure.allowHalfOpen = options.allowHalfOpen === true;
		// TLSSocket 的 ref 和 unref 到不了传入的流。
		secure.ref = () => {
			options.socket.ref();
			return secure;
		};
		secure.unref = () => {
			options.socket.unref();
			return secure;
		};
		return secure;
	} catch (error) {
		// 选项无效时没有人接管隧道，它之后的连接错误会使进程退出。
		options.socket.on("error", () => {}).destroy();
		throw error;
	}
}

function replace(connect: Connect): void {
	tls.connect = connect as typeof tls.connect;
	// 使 `import { connect } from "node:tls"` 得到的函数一起更新。
	syncBuiltinESMExports();
}

/** 合并 tls.connect 各种写法的参数：(options)、(port, host, options)、(port, options)、(path, options)。 */
function optionsOf(args: readonly unknown[]): ConnectionOptions {
	const [first, second] = args;
	const options = Object.assign({}, ...args.filter((arg) => typeof arg === "object")) as ConnectionOptions;
	if (typeof first === "object") return options;
	if (typeof first === "string" && Number.isNaN(Number(first))) return { ...options, path: first };
	return { ...options, port: Number(first), ...(typeof second === "string" && { host: second }) };
}
