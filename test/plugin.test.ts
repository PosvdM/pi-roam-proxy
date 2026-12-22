import assert from "node:assert/strict";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { connect } from "node:tls";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";

it("Roam 加载插件后接管连接，关闭后还原", async (t) => {
	// Roam 不允许插件目录嵌套。只复制包内文件，避免把 node_modules 中的内置插件当成子目录。
	const root = fileURLToPath(new URL("../", import.meta.url));
	const dir = await mkdtemp(join(tmpdir(), "pi-roam-proxy-"));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
	for (const file of await readdir(root))
		if (file.endsWith(".ts") || ["package.json", "plugin.json"].includes(file))
			await copyFile(join(root, file), join(dir, file));

	process.env.HTTPS_PROXY = "http://127.0.0.1:9";
	t.after(() => delete process.env.HTTPS_PROXY);
	const original = connect;
	const server = await testServer({ plugins: [dir], leaveOut: ["ssh"] }, context);
	try {
		assert.notEqual(connect, original);
	} finally {
		await server.close(context);
	}
	assert.equal(connect, original);
});
