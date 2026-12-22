import { isIP, isIPv6, connect as netConnect, type Socket } from "node:net";
import { Duplex } from "node:stream";
import type { ProxyRoute } from "./env.ts";

/** 代理回应的响应头超过这个长度时放弃。 */
const MAX_HEAD_BYTES = 16 * 1024;

/** 连接代理和等待它回应的时限。调用方不一定设超时。 */
const OPEN_MS = 30_000;

/**
 * 经 HTTP 代理的 CONNECT 隧道。tls.connect 要同步返回，所以先交出这个流，隧道建好前写入的数据（TLS 握手）等在
 * `#ready` 里。
 */
export class Tunnel extends Duplex {
	readonly #socket: Socket;
	readonly #timer: NodeJS.Timeout;
	#open = false;
	#ended = false;
	#ready: (() => void) | undefined;
	#head = Buffer.alloc(0);

	/** `tlsConnect` 是未替换的 tls.connect，用来连接 https:// 代理。 */
	constructor(proxy: ProxyRoute, host: string, port: number, tlsConnect: (options: object) => Socket) {
		super();
		// 对方结束后仍可写：TLSSocket 随后要写 close_notify，写不进去会报错。
		const at = { host: proxy.host, port: proxy.port, allowHalfOpen: true };
		this.#socket = proxy.secure ? tlsConnect({ ...at, servername: isIP(at.host) ? "" : at.host }) : netConnect(at);
		this.#socket.setNoDelay(true).setKeepAlive(true, 60_000);
		this.#timer = setTimeout(() => this.destroy(new Error("代理没有回应")), OPEN_MS).unref();
		const target = `${isIPv6(host) ? `[${host}]` : host}:${port}`;
		const auth = proxy.authorization ? `Proxy-Authorization: ${proxy.authorization}\r\n` : "";
		this.#socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
		this.#socket
			.on("data", (chunk: Buffer) => (this.#open ? this.#receive(chunk) : this.#answer(chunk)))
			.on("end", () => this.#end())
			.on("error", (error) => this.destroy(error))
			// 正常结束后，这个流里可能还有没读走的数据，不能随 socket 一起销毁。
			.on("close", () => this.#ended || this.destroy());
	}

	ref(): void {
		this.#socket.ref();
	}

	unref(): void {
		this.#socket.unref();
	}

	#end(): void {
		if (!this.#open) {
			this.destroy(new Error("代理在隧道建立前关闭了连接"));
			return;
		}
		this.#ended = true;
		this.push(null);
	}

	#answer(chunk: Buffer): void {
		this.#head = Buffer.concat([this.#head, chunk]);
		const end = this.#head.indexOf("\r\n\r\n");
		if ((end < 0 ? this.#head.length : end) > MAX_HEAD_BYTES) {
			this.destroy(new Error("代理的响应头过长"));
			return;
		}
		if (end < 0) return;
		const status = /^HTTP\/1\.\d (\d{3})/.exec(this.#head.toString("latin1", 0, end))?.[1];
		if (!status?.startsWith("2")) {
			this.destroy(new Error(`代理拒绝建立隧道（${status ?? "响应无效"}）`));
			return;
		}
		const rest = this.#head.subarray(end + 4);
		this.#head = Buffer.alloc(0);
		clearTimeout(this.#timer);
		this.#open = true;
		this.#ready?.();
		this.#ready = undefined;
		if (rest.length > 0) this.#receive(rest);
	}

	#receive(chunk: Buffer): void {
		if (!this.push(chunk)) this.#socket.pause();
	}

	override _read(): void {
		this.#socket.resume();
	}

	override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
		const send = () => void this.#socket.write(chunk, done);
		if (this.#open) send();
		else this.#ready = send;
	}

	override _final(done: () => void): void {
		if (this.#socket.writable) this.#socket.end(() => done());
		else done();
	}

	override _destroy(error: Error | null, done: (error: Error | null) => void): void {
		clearTimeout(this.#timer);
		this.#socket.destroy();
		done(error);
	}
}
