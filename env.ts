// 代理变量的读取规则与 Node.js 的 NODE_USE_ENV_PROXY（lib/internal/http.js 的 ProxyConfig）一致，同一个地址不会因为由谁
// 发起连接而走不同的线路。

import { BlockList, isIP, isIPv4 } from "node:net";

export type ProxyRoute = {
	readonly host: string;
	readonly port: number;
	/** 用 TLS 连接代理本身。 */
	readonly secure: boolean;
	/** Proxy-Authorization 的值。 */
	readonly authorization: string | undefined;
	/** 这个地址是否直连。 */
	readonly bypass: (host: string, port: number) => boolean;
};

/** 没有设置代理时返回 undefined，地址无法使用时抛出错误。 */
export function proxyFrom(env: NodeJS.ProcessEnv): ProxyRoute | undefined {
	const value = env.https_proxy || env.HTTPS_PROXY;
	if (!value) return undefined;
	try {
		const url = new URL(value);
		const secure = url.protocol === "https:";
		if (!secure && url.protocol !== "http:") throw new Error("不支持的协议");
		const host = bare(url.hostname);
		const port = Number(url.port) || (secure ? 443 : 80);
		const login = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
		const authorization = login === ":" ? undefined : `Basic ${Buffer.from(login).toString("base64")}`;
		return { host, port, secure, authorization, bypass: bypassOf(host, port, env.no_proxy || env.NO_PROXY || "") };
	} catch {
		// 不带上原来的错误，其中可能有密码。
		throw new Error("HTTPS_PROXY 须为 http:// 或 https:// 开头的有效地址，用户名和密码中的特殊字符须编码");
	}
}

function bypassOf(proxyHost: string, proxyPort: number, noProxy: string): ProxyRoute["bypass"] {
	const rules = noProxy
		.toLowerCase()
		.split(",")
		.map((entry) => ruleOf(entry.trim()));
	return (host, port) => {
		const name = bare(host.toLowerCase());
		// Node.js 连接 https:// 代理时也调用 tls.connect，不能让代理连接它自己。
		if (name === proxyHost && port === proxyPort) return true;
		return isLoopback(name) || rules.some((rule) => rule(name, port));
	};
}

function ruleOf(entry: string): (host: string, port: number) => boolean {
	if (entry === "*") return () => true;
	if (entry.startsWith("*.")) return (host) => host.endsWith(entry.slice(1));
	if (entry.startsWith(".")) return (host) => host === entry.slice(1) || host.endsWith(entry);
	const [from = "", to = ""] = entry.split("-").map((part) => part.trim());
	if (isIPv4(from) && isIPv4(to)) {
		const [start, end] = [ipv4Number(from), ipv4Number(to)];
		return (host) => isIPv4(host) && ipv4Number(host) >= start && ipv4Number(host) <= end;
	}
	return (host, port) => [host, `${host}:${port}`, `[${host}]`, `[${host}]:${port}`].includes(entry);
}

function ipv4Number(address: string): number {
	return address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
}

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8);
loopback.addAddress("::1", "ipv6");

function isLoopback(host: string): boolean {
	const version = isIP(host);
	if (version === 0) return host === "localhost" || host.endsWith(".localhost");
	return loopback.check(host, version === 4 ? "ipv4" : "ipv6");
}

function bare(host: string): string {
	return host.replace(/^\[|\]$/g, "");
}
