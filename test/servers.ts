import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, connect as netConnect, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

/** 测试用的外网域名，不存在，只有经过测试代理才能连上。 */
export const HOST = "relay.test";

/** `HOST` 的自签名证书。 */
export function certificate() {
	const dir = mkdtempSync(join(tmpdir(), "pi-roam-proxy-cert-"));
	try {
		const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
		execFileSync(
			"openssl",
			// biome-ignore format: 参数成对排列
			["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${HOST}`,
				"-addext", `subjectAltName=DNS:${HOST}`, "-keyout", key, "-out", cert],
			{ stdio: "ignore" },
		);
		return { key: readFileSync(key), cert: readFileSync(cert) };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export async function listen(t: TestContext, server: Server): Promise<number> {
	const sockets = new Set<Socket>();
	server.on("connection", (socket: Socket) => sockets.add(socket.on("error", () => {})));
	t.after(() => {
		server.close();
		for (const socket of sockets) socket.destroy();
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return (server.address() as { port: number }).port;
}

/** 把所有隧道接到本机 `target` 端口的代理，记下收到的请求头。`answer` 改变它的回应。 */
export async function connectProxy(t: TestContext, target: number, answer = "HTTP/1.1 200 OK\r\n\r\n") {
	const requests: string[] = [];
	const server = createServer((socket) => {
		let head = "";
		const read = (chunk: Buffer) => {
			head += chunk.toString("latin1");
			if (!head.includes("\r\n\r\n")) return;
			socket.off("data", read);
			requests.push(head);
			if (!answer.includes(" 200 ")) return socket.end(answer);
			const onward = netConnect(target, "127.0.0.1", () => {
				// 分两次回应，响应头可能被拆开送达。
				socket.write(answer.slice(0, 9));
				setTimeout(() => {
					socket.write(answer.slice(9));
					socket.pipe(onward).pipe(socket);
				}, 20);
			});
			onward.on("error", () => socket.destroy());
			socket.on("close", () => onward.destroy());
		};
		socket.on("data", read);
	});
	return { requests, port: await listen(t, server) };
}
