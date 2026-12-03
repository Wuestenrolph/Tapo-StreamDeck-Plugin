import http from "node:http";

import streamDeck from "@elgato/streamdeck";

export type TriggerState = "on" | "off" | "toggle" | "pulse";
export type TriggerEvent = { name: string; state: TriggerState };
type Listener = (e: TriggerEvent) => number; // returns how many rules reacted

/**
 * Local webhook server: `http://127.0.0.1:<port>/trigger/<name>?state=on|off|toggle|pulse`.
 * Any tool that can call a URL (DAWDeck, Streamer.bot, OBS, scripts …) can fire Tapo rules.
 * Listens on localhost only.
 */
class WebhookServer {
	private server?: http.Server;
	private port?: number;
	private listeners = new Set<Listener>();
	private names = new Set<string>();
	lastError?: string;

	onTrigger(listener: Listener): void {
		this.listeners.add(listener);
	}

	/** Names currently used by rules, for the help page. */
	setNames(names: Iterable<string>): void {
		this.names = new Set(names);
	}

	get url(): string {
		return `http://127.0.0.1:${this.port ?? 8787}`;
	}

	fire(name: string, state: TriggerState): number {
		let count = 0;
		for (const l of this.listeners) count += l({ name, state });
		streamDeck.logger.info(`Trigger „${name}“ (${state}) → ${count} Regel(n)`);
		return count;
	}

	start(port: number): void {
		if (this.server && this.port === port) return;
		this.server?.close();
		this.port = port;
		this.lastError = undefined;
		const server = http.createServer((req, res) => this.handle(req, res));
		server.on("error", (error: NodeJS.ErrnoException) => {
			this.lastError = error.code === "EADDRINUSE" ? `Port ${port} ist schon belegt` : String(error.message);
			streamDeck.logger.error(`Webhook-Server: ${this.lastError}`);
		});
		server.listen(port, "127.0.0.1", () => streamDeck.logger.info(`Webhook-Server läuft auf ${this.url}`));
		this.server = server;
	}

	private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
		const url = new URL(req.url ?? "/", "http://localhost");
		const send = (status: number, body: unknown, type = "application/json") => {
			res.writeHead(status, { "Content-Type": `${type}; charset=utf-8`, "Access-Control-Allow-Origin": "*" });
			res.end(typeof body === "string" ? body : JSON.stringify(body));
		};
		const match = /^\/trigger\/([^/]+)\/?(on|off|toggle|pulse)?$/.exec(url.pathname);
		if (match) {
			const name = decodeURIComponent(match[1]).toLowerCase();
			const raw = (match[2] ?? url.searchParams.get("state") ?? "pulse").toLowerCase();
			const state: TriggerState = raw === "1" || raw === "true" ? "on" : raw === "0" || raw === "false" ? "off" : (["on", "off", "toggle", "pulse"].includes(raw) ? raw : "pulse") as TriggerState;
			const rules = this.fire(name, state);
			return send(200, { ok: true, name, state, rules });
		}
		if (url.pathname === "/" || url.pathname === "/help") {
			const rows = [...this.names]
				.map((n) => `<li><code>${this.url}/trigger/${n}?state=on</code> · <code>?state=off</code> · <code>?state=pulse</code></li>`)
				.join("");
			return send(
				200,
				`<!doctype html><meta charset="utf-8"><title>Tapo Control Webhooks</title><body style="font-family:sans-serif;background:#17171a;color:#ddd;padding:20px"><h1>Tapo Control – Webhooks</h1><p>Aufruf per GET oder POST:</p><ul>${rows || "<li>Noch keine Wenn→Dann-Taste angelegt.</li>"}</ul></body>`,
				"text/html",
			);
		}
		send(404, { ok: false, error: "Use /trigger/<name>?state=on|off|toggle|pulse" });
	}
}

export const webhooks = new WebhookServer();
