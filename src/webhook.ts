import { timingSafeEqual } from "node:crypto";
import http from "node:http";

import streamDeck from "@elgato/streamdeck";

import { DASHBOARD_HTML, type RuleInfo, dashboard, lanAddresses } from "./dashboard";

export type TriggerState = "on" | "off" | "toggle" | "pulse";
export type TriggerEvent = { name: string; state: TriggerState };
type Listener = (e: TriggerEvent) => number; // returns how many rules reacted

export type ServerOptions = { port: number; lan: boolean; token?: string };

const isLoopback = (address: string | undefined) => !!address && (address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127."));

function sameToken(given: string | undefined, expected: string | undefined): boolean {
	if (!given || !expected) return false;
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

function parseState(raw: string | undefined | null): TriggerState {
	const s = (raw ?? "pulse").toLowerCase();
	if (s === "1" || s === "true") return "on";
	if (s === "0" || s === "false") return "off";
	return (["on", "off", "toggle", "pulse"].includes(s) ? s : "pulse") as TriggerState;
}

/**
 * Local webhook server and overview page.
 * - `GET|POST /trigger/<name>?state=on|off|toggle|pulse` fires "Wenn → Dann" rules.
 * - `/` shows the device overview, `/api/*` serves it.
 * Listens on 127.0.0.1 only, unless home network access is switched on: then on all
 * interfaces, and every request from another computer needs the token.
 */
class WebhookServer {
	private server?: http.Server;
	private options?: ServerOptions;
	private listeners = new Set<Listener>();
	private rules: RuleInfo[] = [];
	lastError?: string;

	onTrigger(listener: Listener): void {
		this.listeners.add(listener);
	}

	/** The "Wenn → Dann" keys, for the overview page. */
	setRules(rules: RuleInfo[]): void {
		this.rules = rules;
	}

	get port(): number {
		return this.options?.port ?? 8787;
	}

	get url(): string {
		return `http://127.0.0.1:${this.port}`;
	}

	/** URLs other computers in the home network can use (with token), empty if LAN access is off. */
	get lanUrls(): string[] {
		if (!this.options?.lan || !this.options.token) return [];
		return lanAddresses().map((ip) => `http://${ip}:${this.port}`);
	}

	fire(name: string, state: TriggerState): number {
		let count = 0;
		for (const l of this.listeners) count += l({ name, state });
		streamDeck.logger.info(`Trigger „${name}“ (${state}) → ${count} Regel(n)`);
		return count;
	}

	start(options: ServerOptions): void {
		const o = this.options;
		if (this.server && o && o.port === options.port && o.lan === options.lan) {
			this.options = options; // token change needs no restart
			return;
		}
		this.server?.close();
		this.options = options;
		this.lastError = undefined;
		const server = http.createServer((req, res) => void this.handle(req, res));
		server.on("error", (error: NodeJS.ErrnoException) => {
			this.lastError = error.code === "EADDRINUSE" ? `Port ${options.port} ist schon belegt` : String(error.message);
			streamDeck.logger.error(`Webhook-Server: ${this.lastError}`);
		});
		const bind = options.lan ? "0.0.0.0" : "127.0.0.1";
		server.listen(options.port, bind, () => streamDeck.logger.info(`Webhook-Server läuft auf ${bind}:${options.port}${options.lan ? " (Heimnetz, mit Token)" : ""}`));
		this.server = server;
	}

	stop(): void {
		this.server?.close();
		this.server = undefined;
	}

	private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		const url = new URL(req.url ?? "/", "http://localhost");
		const send = (status: number, body: unknown, type = "application/json", cors = false) => {
			const headers: Record<string, string> = { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
			if (cors) headers["Access-Control-Allow-Origin"] = "*";
			res.writeHead(status, headers);
			res.end(typeof body === "string" ? body : JSON.stringify(body));
		};

		// Requests from other computers only with LAN access switched on and the right token.
		const local = isLoopback(req.socket.remoteAddress);
		if (!local) {
			const given = url.searchParams.get("token") ?? (req.headers["x-tapo-token"] as string | undefined);
			if (!this.options?.lan || !sameToken(given ?? undefined, this.options.token)) return send(401, { ok: false, error: "Token fehlt oder ist falsch" });
		}

		if (req.method === "OPTIONS") {
			// Preflight: allowed for /trigger only, never for /api.
			const ok = url.pathname.startsWith("/trigger/");
			res.writeHead(ok ? 204 : 403, ok ? { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST" } : {});
			return void res.end();
		}

		const match = /^\/trigger\/([^/]+)\/?(on|off|toggle|pulse)?$/.exec(url.pathname);
		if (match) {
			const name = decodeURIComponent(match[1]).toLowerCase();
			const state = parseState(match[2] ?? url.searchParams.get("state"));
			const rules = this.fire(name, state);
			return send(200, { ok: true, name, state, rules }, "application/json", true);
		}

		if (url.pathname === "/" || url.pathname === "/help" || url.pathname === "/index.html") {
			return send(200, DASHBOARD_HTML, "text/html");
		}

		if (url.pathname.startsWith("/api/")) {
			// The overview API changes devices: refuse what a foreign web page could send.
			// Custom header → browsers need a CORS preflight, which this server never allows;
			// Host check → no DNS rebinding.
			const host = (req.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
			const hostOk = host === "localhost" || /^[\d.]+$/.test(host) || host === "::1";
			if (!hostOk || req.headers["x-tapo-request"] !== "1") return send(403, { ok: false, error: "Nur über die Übersichtsseite" });
			let body: Record<string, unknown> = {};
			if (req.method === "POST") {
				try {
					const raw = await readBody(req);
					body = raw.length ? (JSON.parse(raw) as Record<string, unknown>) : {};
				} catch {
					return send(400, { ok: false, error: "Ungültiges JSON" });
				}
			}
			try {
				const result = await dashboard.api(req.method ?? "GET", url.pathname, body, {
					rules: this.rules,
					baseUrl: this.url,
					port: this.port,
					lan: !!this.options?.lan && !!this.options.token,
					token: this.options?.token,
					fire: (name, state) => this.fire(name, parseState(state)),
				});
				return send(result.status, result.body);
			} catch (error) {
				return send(500, { ok: false, error: String((error as Error)?.message ?? error) });
			}
		}

		send(404, { ok: false, error: "Use /trigger/<name>?state=on|off|toggle|pulse" });
	}
}

function readBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<string> {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => {
			size += c.length;
			if (size > limit) {
				reject(new Error("too large"));
				req.destroy();
			} else chunks.push(c);
		});
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}

export const webhooks = new WebhookServer();
