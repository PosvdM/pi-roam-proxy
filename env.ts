// 代理变量的读取规则与 Node.js 的 NODE_USE_ENV_PROXY 一致，同一个地址不会因为由谁发起连接而走不同的线路。

import { BlockList, isIP, isIPv4 } from "node:net";

export type ProxyRoute = {
	readonly url: URL;
	/** 这个地址是否直连。 */
	readonly bypass: (host: string, port: number) => boolean;
};

/** 没有设置代理时返回 undefined，地址无法使用时抛出错误。 */
export function proxyFrom(env: NodeJS.ProcessEnv): ProxyRoute | undefined {
	const value = env.https_proxy || env.HTTPS_PROXY;
	if (!value) return undefined;
	const url = URL.canParse(value) ? new URL(value) : undefined;
	// 不把变量的值写进错误，其中可能有密码。
	if (url?.protocol !== "http:" && url?.protocol !== "https:")
		throw new Error("HTTPS_PROXY 须为 http:// 或 https:// 开头的地址");
	return { url, bypass: bypassOf(env.no_proxy || env.NO_PROXY || "") };
}

function bypassOf(noProxy: string): ProxyRoute["bypass"] {
	const rules = noProxy
		.toLowerCase()
		.split(/[\s,]+/)
		.filter(Boolean)
		.map(ruleOf);
	return (host, port) => {
		const name = bare(host.toLowerCase());
		return isLoopback(name) || rules.some((rule) => rule(name, port));
	};
}

function ruleOf(entry: string): (host: string, port: number) => boolean {
	if (entry === "*") return () => true;
	const [from = "", to = ""] = entry.split("-");
	if (isIPv4(from) && isIPv4(to)) {
		const range = new BlockList();
		range.addRange(from, to);
		return (host) => isIPv4(host) && range.check(host);
	}
	// 不带方括号的 IPv6 地址含有冒号，不能当作端口拆开。
	const [, name = entry, port] = (isIP(entry) === 0 && /^(.+):(\d+)$/.exec(entry)) || [];
	const suffix = name.startsWith("*.") ? name.slice(1) : name.startsWith(".") ? name : undefined;
	return (host, at) =>
		(port === undefined || Number(port) === at) && (suffix ? host.endsWith(suffix) : host === bare(name));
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
