import { contribute, defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { proxyFrom } from "./env.ts";
import { install } from "./install.ts";
import { proxyPlugin } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, proxyPlugin.id("connections"), (self) => {
		self.open(
			async (context) => {
				try {
					const proxy = proxyFrom(process.env);
					return proxy && install(proxy);
				} catch (error) {
					// 代理变量写错时保持直连，不影响 Roam 启动。
					reportError("代理插件未生效", error, context);
				}
			},
			(restore) => restore?.(),
		);
	});
});
