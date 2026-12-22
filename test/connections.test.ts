import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createTcpServer, type Socket } from "node:net";
import { it, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import tls, { createServer, connect as namedConnect, type TLSSocket } from "node:tls";
import { WebSocket } from "@earendil-works/pi-roam/v1/server";
import { proxyFrom } from "../env.ts";
import { install } from "../install.ts";
import { certificate, connectProxy, HOST, listen } from "./servers.ts";

const pair = certificate();
const ca = pair.cert;

function use(t: TestContext, HTTPS_PROXY: string, NO_PROXY = "") {
	const proxy = proxyFrom({ HTTPS_PROXY, NO_PROXY });
	assert.ok(proxy);
	const restore = install(proxy);
	t.after(restore);
	return restore;
}

/** 原样送回收到的数据的 TLS 服务。 */
const echo = (t: TestContext) =>
	listen(
		t,
		createServer(pair, (socket) => void socket.on("error", () => {}).pipe(socket)),
	);

async function read(socket: TLSSocket, length: number) {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
		chunks.push(chunk);
		size += chunk.length;
		if (size >= length) break;
	}
	return Buffer.concat(chunks);
}

it("两种导入方式的连接都走代理，大量数据完整，证书照常校验", async (t) => {
	const proxy = await connectProxy(t, await echo(t));
	use(t, `http://us%40er:pass@127.0.0.1:${proxy.port}`);
	const data = randomBytes(8 * 1024 * 1024);
	for (const connect of [tls.connect, namedConnect]) {
		const socket = connect({ host: HOST, port: 443, servername: HOST, ca });
		socket.write(data);
		assert.ok((await read(socket, data.length)).equals(data));
		assert.equal(socket.authorized, true);
		socket.destroy();
	}
	assert.equal(proxy.requests.length, 2);
	assert.match(proxy.requests[0] ?? "", /^CONNECT relay\.test:443 HTTP\/1\.1\r\nHost: relay\.test:443\r\n/);
	const login = Buffer.from("us@er:pass").toString("base64");
	assert.ok(proxy.requests[0]?.includes(`Proxy-Authorization: Basic ${login}\r\n`));

	const untrusted = namedConnect(443, HOST, { servername: HOST });
	await assert.rejects(once(untrusted, "secureConnect"), /self-signed/);
});

it("对方发完就关闭时，读得慢也不丢数据", async (t) => {
	const data = randomBytes(4 * 1024 * 1024);
	const port = await listen(
		t,
		createServer(pair, (socket) => void socket.on("error", () => {}).end(data)),
	);
	const proxy = await connectProxy(t, port);
	use(t, `http://127.0.0.1:${proxy.port}`);
	const socket = tls.connect({ host: HOST, port: 443, servername: HOST, ca });
	const chunks: Buffer[] = [];
	for await (const chunk of socket) {
		chunks.push(chunk);
		await sleep(2);
	}
	assert.ok(Buffer.concat(chunks).equals(data));
});

it("Radius 的用法：预先建立的连接留给之后的 WebSocket", async (t) => {
	const server = createHttpsServer(pair);
	server.on("upgrade", (request, socket) => {
		socket.end(`HTTP/1.1 401 ${request.headers["sec-websocket-protocol"]}\r\nConnection: close\r\n\r\n`);
	});
	const proxy = await connectProxy(t, await listen(t, server));
	use(t, `http://127.0.0.1:${proxy.port}`);
	const spare = namedConnect({ host: HOST, port: 443, servername: HOST, ca, ALPNProtocols: ["http/1.1"] });
	const lost = () => assert.fail("预先建立的连接断开了");
	spare.once("end", lost).once("close", lost).resume();
	spare.unref();
	await once(spare, "secureConnect");
	assert.equal(spare.readable, true);
	spare.off("end", lost).off("close", lost);
	for (const options of [{ createConnection: () => spare.ref() }, { ca }]) {
		const socket = new WebSocket(`wss://${HOST}/`, "test", { ...options, handshakeTimeout: 5_000 });
		socket.on("error", () => {});
		const [, response] = await once(socket, "unexpected-response");
		assert.equal(response.statusMessage, "test");
		socket.terminate();
	}
	assert.equal(proxy.requests.length, 2);
});

it("经 https:// 代理连接", async (t) => {
	const inner = await connectProxy(t, await echo(t));
	const { connect } = await import("node:net");
	const outer = createServer(pair, (socket) => {
		const onward = connect(inner.port, "127.0.0.1");
		socket
			.on("error", () => {})
			.pipe(onward.on("error", () => {}))
			.pipe(socket);
	});
	const port = await listen(t, outer);
	const original = tls.connect;
	// 测试代理用自签名证书，只对它关掉校验。
	tls.connect = ((options: tls.ConnectionOptions, ...rest: []) =>
		original(
			options.port === port ? { ...options, rejectUnauthorized: false } : options,
			...rest,
		)) as typeof original;
	t.after(() => {
		tls.connect = original;
	});
	use(t, `https://127.0.0.1:${port}`);
	const socket = tls.connect({ host: HOST, port: 443, servername: HOST, ca });
	socket.write("你好");
	assert.equal((await read(socket, 6)).toString(), "你好");
	socket.destroy();
	assert.equal(inner.requests.length, 1);
});

it("代理拒绝或中途断开时连接报错", async (t) => {
	for (const [answer, message] of [
		["HTTP/1.1 407 Proxy Authentication Required\r\n\r\n", /407/],
		["HTTP/1.1 502", /关闭了连接/],
		["x".repeat(20_000), /过长/],
		[`HTTP/1.1 407 ${"x".repeat(20_000)}\r\n\r\n`, /过长/],
	] as const) {
		const proxy = await connectProxy(t, 0, answer);
		const restore = use(t, `http://127.0.0.1:${proxy.port}`);
		await assert.rejects(once(tls.connect({ host: HOST, port: 443 }), "secureConnect"), message);
		restore();
	}
});

it("本机、NO_PROXY 和自带 socket 的连接不接管，停用后还原", async (t) => {
	const port = await echo(t);
	const proxy = await connectProxy(t, port);
	const original = tls.connect;
	const first = use(t, `http://127.0.0.1:${proxy.port}`, "direct.invalid");
	const second = use(t, `http://127.0.0.1:${proxy.port}`, "direct.invalid");

	const local = tls.connect(port, "127.0.0.1", { servername: HOST, ca });
	await once(local, "secureConnect");
	local.destroy();
	await assert.rejects(
		once(tls.connect({ host: "direct.invalid", port: 443 }), "secureConnect"),
		/ENOTFOUND|EAI_AGAIN/,
	);
	const { connect } = await import("node:net");
	const own = tls.connect({ socket: connect(port, "127.0.0.1"), host: HOST, servername: HOST, ca });
	await once(own, "secureConnect");
	own.destroy();
	assert.equal(proxy.requests.length, 0);

	// 旧一代后退出，不影响新一代。
	first();
	assert.notEqual(tls.connect, original);
	second();
	assert.equal(tls.connect, original);
	assert.equal(namedConnect, original);
});

it("对方关闭后连接自动关闭，不报错", async (t) => {
	const port = await listen(
		t,
		createServer(pair, (socket) => void socket.on("error", () => {}).end("再见")),
	);
	const proxy = await connectProxy(t, port);
	use(t, `http://127.0.0.1:${proxy.port}`);
	const socket = tls.connect({ host: HOST, port: 443, servername: HOST, ca });
	socket.resume();
	await once(socket, "close", { signal: AbortSignal.timeout(3_000) });
	assert.equal(socket.errored, null);
});

it("对方不发 close_notify 就断开时，连接也自动关闭", async (t) => {
	const port = await listen(
		t,
		createServer(pair, (socket) => {
			socket.on("error", () => {});
			socket.write("再见", () => (socket as unknown as { _parent: Socket })._parent?.end());
		}),
	);
	const proxy = await connectProxy(t, port);
	use(t, `http://127.0.0.1:${proxy.port}`);
	const socket = tls.connect({ host: HOST, port: 443, servername: HOST, ca });
	socket.resume();
	await once(socket, "close", { signal: AbortSignal.timeout(3_000) });
	assert.equal(socket.errored, null);
});

it("TLS 选项无效时只抛出错误，不留下无人处理的连接", async (t) => {
	use(t, "http://127.0.0.1:9");
	assert.throws(() => tls.connect({ host: HOST, port: 443, cert: "无效", key: "无效" }));
	assert.throws(() => tls.connect({ host: HOST, port: 443, timeout: -5 }), /ERR_OUT_OF_RANGE|msecs/);
	// 代理拒绝连接的错误在之后到达，无人处理时会使测试进程退出。
	await sleep(100);
});

it("代理一直不回应时报错", async (t) => {
	const port = await listen(t, createTcpServer());
	use(t, `http://127.0.0.1:${port}`);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const socket = tls.connect({ host: HOST, port: 443 });
	const failed = assert.rejects(once(socket, "secureConnect"), /没有回应/);
	t.mock.timers.tick(30_000);
	await failed;
});

it("端口无效或 signal 已中止时与直连一致，不连接代理", async (t) => {
	const proxy = createTcpServer();
	const port = await listen(t, proxy);
	proxy.on("connection", () => assert.fail("连接了代理"));
	use(t, `http://127.0.0.1:${port}`);
	for (const invalid of [-1, 1.5, 70_000])
		assert.throws(() => tls.connect({ host: HOST, port: invalid }), { code: "ERR_SOCKET_BAD_PORT" });
	const options = { host: HOST, port: 443, signal: AbortSignal.abort() };
	await assert.rejects(once(tls.connect(options), "secureConnect"), { name: "AbortError" });
	await sleep(100);
});

it("unref 后的连接不阻止进程退出，ref 可以恢复", async (t) => {
	const port = await listen(t, createTcpServer());
	const run = (code: string) =>
		spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`import tls from "node:tls";
				import { proxyFrom } from ${JSON.stringify(new URL("../env.ts", import.meta.url))};
				import { install } from ${JSON.stringify(new URL("../install.ts", import.meta.url))};
				install(proxyFrom({ HTTPS_PROXY: "http://127.0.0.1:${port}" }));
				tls.connect({ host: "${HOST}", port: 443 })${code};`,
			],
			{ timeout: 2_000 },
		);
	assert.equal(run(".unref()").status, 0);
	assert.equal(run(".unref().ref()").signal, "SIGTERM");
});
