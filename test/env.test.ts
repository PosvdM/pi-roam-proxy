import assert from "node:assert/strict";
import { it } from "node:test";
import { proxyFrom } from "../env.ts";

const HTTPS_PROXY = "http://127.0.0.1:7890";

function bypassed(noProxy: string, host: string, port = 443) {
	return proxyFrom({ HTTPS_PROXY, NO_PROXY: noProxy })?.bypass(host, port);
}

it("没有设置代理时不接管，小写变量优先", () => {
	assert.equal(proxyFrom({}), undefined);
	assert.equal(proxyFrom({ HTTPS_PROXY: "" }), undefined);
	assert.equal(proxyFrom({ HTTPS_PROXY, https_proxy: "http://proxy.test:1" })?.host, "proxy.test");
});

it("无法使用的代理地址报错，且不带出变量的值", () => {
	for (const value of [
		"socks5://user:secret@127.0.0.1:7890",
		"127.0.0.1:7890",
		"secret",
		"http://user:secret%@127.0.0.1:7890",
	])
		assert.throws(
			() => proxyFrom({ HTTPS_PROXY: value }),
			(error: Error) => /HTTPS_PROXY/.test(error.message) && !error.message.includes("secret"),
		);
});

it("本机地址始终直连", () => {
	for (const host of ["localhost", "a.localhost", "127.0.0.1", "127.8.8.8", "::1", "[::1]"])
		assert.equal(bypassed("", host), true, host);
	assert.equal(bypassed("", "radius.pi.dev"), false);
});

it("NO_PROXY 的各种写法", () => {
	const cases: [noProxy: string, host: string, direct: boolean, port?: number][] = [
		["*", "a.test", true],
		["a.test", "A.test", true],
		["a.test", "b.a.test", false],
		[".a.test", "b.a.test", true],
		[".a.test", "a.test", true],
		["*.a.test", "b.a.test", true],
		["*.a.test", "a.test", false],
		["a.test:8443", "a.test", false],
		["a.test:8443", "a.test", true, 8443],
		["x.test, a.test", "a.test", true],
		["192.168.0.1-192.168.0.9", "192.168.0.5", true],
		["192.168.0.1-192.168.0.9", "192.168.0.10", false],
		["10.0.0.1 - 10.0.0.9", "10.0.0.5", true],
		["10.0.0.9-10.0.0.1", "10.0.0.5", false],
		["my-host.test", "my-host.test", true],
		["2001:db8::1", "2001:db8::1", true],
		["[2001:db8::1]:8443", "2001:db8::1", true, 8443],
	];
	for (const [noProxy, host, direct, port] of cases)
		assert.equal(bypassed(noProxy, host, port), direct, `${noProxy} ${host}`);
});

it("连接代理本身时直连", () => {
	const proxy = proxyFrom({ HTTPS_PROXY: "https://proxy.test" });
	assert.equal(proxy?.bypass("proxy.test", 443), true);
	assert.equal(proxy?.bypass("proxy.test", 8443), false);
});
