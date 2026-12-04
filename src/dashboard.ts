import os from "node:os";

import streamDeck from "@elgato/streamdeck";

import { type InventoryDevice, devices } from "./device-manager";
import { probeTapo } from "./tapo/discovery";

/** What the overview page shows about one "Wenn → Dann" key. */
export type RuleInfo = { name: string; trigger: "webhook" | "sensor"; then: string; label?: string; active: boolean };

type ApiResult = { status: number; body: unknown };

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(:\d{1,5})?$/;

/** IPv4 addresses of this computer in the home network, for the LAN webhook URLs. */
export function lanAddresses(): string[] {
	const result: string[] = [];
	for (const addresses of Object.values(os.networkInterfaces())) {
		for (const a of addresses ?? []) {
			if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) result.push(a.address);
		}
	}
	return result;
}

/** Device inventory and scan state behind the overview page at `http://127.0.0.1:<port>/`. */
class Dashboard {
	private inventory = new Map<string, InventoryDevice>();
	private refreshing?: Promise<void>;
	private phase: "idle" | "broadcast" | "subnet" | "details" = "idle";
	private lastScan?: number;
	private message = "";

	/** Reads details of every known device (in parallel, each device has its own queue). */
	refresh(): Promise<void> {
		this.refreshing ??= (async () => {
			try {
				const hosts = devices.knownHosts();
				await Promise.all(hosts.map(async (ip) => this.inventory.set(ip, await devices.describe(ip))));
				for (const ip of [...this.inventory.keys()]) if (!hosts.includes(ip)) this.inventory.delete(ip);
			} finally {
				this.refreshing = undefined;
			}
		})();
		return this.refreshing;
	}

	/** UDP broadcast, then a probe of every address of the local /24 networks, then details. */
	async scan(subnet: boolean): Promise<void> {
		if (this.phase !== "idle") return;
		try {
			this.phase = "broadcast";
			this.message = "Suche per Broadcast …";
			await devices.discover();
			if (subnet) {
				this.phase = "subnet";
				this.message = "Prüfe alle Adressen im Heimnetz …";
				await devices.scanSubnet();
			}
			this.phase = "details";
			this.message = "Lese Gerätedetails …";
			await this.refresh();
			const n = devices.knownHosts().length;
			this.message = n ? `${n} Tapo-Gerät(e) gefunden` : "Keine Tapo-Geräte gefunden. Ist der Rechner im selben Netz?";
		} catch (error) {
			this.message = `Suche fehlgeschlagen: ${String((error as Error)?.message ?? error)}`;
			streamDeck.logger.warn(`Übersicht: ${String(error)}`);
		} finally {
			this.phase = "idle";
			this.lastScan = Date.now();
		}
	}

	private async control(body: Record<string, unknown>): Promise<ApiResult> {
		const ip = String(body.ip ?? "");
		const childId = typeof body.childId === "string" && body.childId ? body.childId : undefined;
		if (!devices.knownHosts().includes(ip)) return { status: 404, body: { ok: false, error: "Unbekanntes Gerät" } };
		const target = { host: ip, childId };
		try {
			switch (body.op) {
				case "on":
				case "off":
					await devices.set(target, { device_on: body.op === "on" });
					break;
				case "toggle": {
					const state = await devices.state(target);
					await devices.set(target, { device_on: !state.on });
					break;
				}
				case "brightness": {
					const value = Math.max(1, Math.min(100, Math.round(Number(body.value) || 0)));
					await devices.set(target, { device_on: true, brightness: value });
					break;
				}
				case "alarm":
					await devices.call(target, "play_alarm", { alarm_duration: 3 });
					break;
				case "stopalarm":
					await devices.call(target, "stop_alarm");
					break;
				default:
					return { status: 400, body: { ok: false, error: "Unbekannte Aktion" } };
			}
		} catch (error) {
			return { status: 502, body: { ok: false, error: String((error as Error)?.message ?? error) } };
		}
		this.inventory.set(ip, await devices.describe(ip));
		return { status: 200, body: { ok: true, device: this.inventory.get(ip) } };
	}

	private async add(body: Record<string, unknown>): Promise<ApiResult> {
		const ip = String(body.ip ?? "").trim();
		if (!IPV4.test(ip)) return { status: 400, body: { ok: false, error: "Bitte eine IPv4-Adresse eingeben" } };
		const protocol = await probeTapo(ip, 2500);
		if (!protocol) return { status: 404, body: { ok: false, error: `${ip} antwortet nicht wie ein Tapo-Gerät` } };
		devices.addHost(ip, protocol);
		this.inventory.set(ip, await devices.describe(ip));
		return { status: 200, body: { ok: true } };
	}

	state(rules: RuleInfo[], baseUrl: string, port: number, lan: boolean, token: string | undefined): unknown {
		const progress = devices.scanProgress;
		const lanBase = lan ? lanAddresses().map((ip) => `http://${ip}:${port}`) : [];
		return {
			hasCredentials: devices.hasCredentials,
			phase: this.phase,
			busy: this.phase !== "idle" || !!this.refreshing,
			progress: this.phase === "subnet" && progress ? Math.round((progress.done / Math.max(1, progress.total)) * 100) : undefined,
			message: this.message,
			lastScan: this.lastScan,
			devices: devices.knownHosts().map((ip) => this.inventory.get(ip) ?? { ip, name: "Tapo", model: "…", kind: "other", capabilities: [], actions: [], children: [] }),
			rules,
			baseUrl,
			lanBase,
			token: lan ? token : undefined,
		};
	}

	async api(method: string, path: string, body: Record<string, unknown>, ctx: { rules: RuleInfo[]; baseUrl: string; port: number; lan: boolean; token?: string; fire: (name: string, state: string) => number }): Promise<ApiResult> {
		if (method === "GET" && path === "/api/state") return { status: 200, body: this.state(ctx.rules, ctx.baseUrl, ctx.port, ctx.lan, ctx.token) };
		if (method !== "POST") return { status: 405, body: { ok: false, error: "POST erwartet" } };
		switch (path) {
			case "/api/scan":
				void this.scan(body.subnet !== false);
				return { status: 202, body: { ok: true } };
			case "/api/refresh":
				await this.refresh();
				return { status: 200, body: { ok: true } };
			case "/api/control":
				return this.control(body);
			case "/api/add":
				return this.add(body);
			case "/api/trigger": {
				const name = String(body.name ?? "").toLowerCase();
				const state = ["on", "off", "pulse", "toggle"].includes(String(body.state)) ? String(body.state) : "pulse";
				return { status: 200, body: { ok: true, rules: ctx.fire(name, state) } };
			}
		}
		return { status: 404, body: { ok: false, error: "Unbekannter Pfad" } };
	}
}

export const dashboard = new Dashboard();

export const DASHBOARD_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tapo Control</title>
<style>
:root { --bg:#f6f6f7; --card:#fff; --text:#1c1c1f; --muted:#6b6b73; --line:#e3e3e6; --accent:#2b6fd6; --ok:#1f9d55; --warn:#c2410c; --chip:#eef1f6; --on:#f5a524; }
@media (prefers-color-scheme: dark) { :root { --bg:#141416; --card:#1e1e22; --text:#e8e8ea; --muted:#9a9aa3; --line:#2e2e34; --accent:#5b9bff; --ok:#4ade80; --warn:#fb923c; --chip:#2a2d35; --on:#f5b942; } }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif; }
header { padding:20px 16px 8px; max-width:1100px; margin:0 auto; display:flex; flex-wrap:wrap; gap:12px; align-items:center; justify-content:space-between; }
h1 { margin:0; font-size:22px; } h2 { font-size:16px; margin:28px 0 10px; }
main { max-width:1100px; margin:0 auto; padding:0 16px 40px; }
button, input { font:inherit; }
button { background:var(--chip); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:6px 12px; cursor:pointer; }
button:hover { border-color:var(--accent); } button.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
button:disabled { opacity:.5; cursor:default; }
input[type=text] { background:var(--card); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:6px 10px; width:170px; }
.bar { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
.status { color:var(--muted); margin:6px 0 0; min-height:20px; }
.progress { height:4px; background:var(--line); border-radius:2px; overflow:hidden; margin-top:6px; } .progress div { height:100%; background:var(--accent); transition:width .3s; }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(320px,1fr)); gap:12px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px; min-width:0; }
.card h3 { margin:0; font-size:15px; display:flex; gap:8px; align-items:center; }
.dot { width:10px; height:10px; border-radius:50%; background:var(--line); flex:none; } .dot.on { background:var(--on); box-shadow:0 0 6px var(--on); }
.meta { color:var(--muted); font-size:12px; margin:2px 0 8px; }
.chips { display:flex; flex-wrap:wrap; gap:4px; margin:4px 0; } .chip { background:var(--chip); border-radius:6px; padding:1px 7px; font-size:12px; }
.chip.act { background:transparent; border:1px solid var(--accent); color:var(--accent); }
.label { font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); margin-top:8px; }
.err { color:var(--warn); font-size:13px; margin:6px 0; }
.ctrl { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin-top:10px; } .ctrl input[type=range] { flex:1; min-width:100px; }
.child { border-top:1px solid var(--line); padding:8px 0 2px; } .child:first-of-type { border-top:none; }
.child-head { display:flex; justify-content:space-between; gap:8px; align-items:center; flex-wrap:wrap; }
table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--line); border-radius:12px; overflow:hidden; }
td, th { text-align:left; padding:8px 10px; border-top:1px solid var(--line); vertical-align:top; } th { border-top:none; font-size:12px; color:var(--muted); font-weight:600; }
code { font:12px ui-monospace,Menlo,Consolas,monospace; word-break:break-all; }
.url { display:flex; gap:6px; align-items:center; margin:2px 0; } .url code { flex:1; }
.empty { color:var(--muted); padding:16px; background:var(--card); border:1px dashed var(--line); border-radius:12px; }
.badge { font-size:11px; border:1px solid var(--line); border-radius:5px; padding:0 5px; color:var(--muted); font-weight:500; }
.tablewrap { overflow-x:auto; }
@media (max-width:600px) { .grid { grid-template-columns:1fr; } input[type=text] { width:100%; } }
</style>
</head>
<body>
<header>
	<h1>Tapo Control</h1>
	<div class="bar">
		<button class="primary" id="scan">Netzwerk scannen</button>
		<button id="refresh">Aktualisieren</button>
		<input type="text" id="ip" placeholder="IP hinzufügen" inputmode="decimal">
		<button id="add">Hinzufügen</button>
	</div>
</header>
<main>
	<div class="status" id="status"></div>
	<div class="progress" id="progress" hidden><div></div></div>
	<div class="err" id="cred" hidden>In den Tasteneinstellungen fehlen noch E-Mail und Passwort deines Tapo-Kontos. Ohne sie lassen sich die Geräte finden, aber nicht auslesen.</div>
	<h2>Geräte</h2>
	<div id="devices"></div>
	<h2>Wenn → Dann-Regeln</h2>
	<div id="rules"></div>
	<p class="status" id="lan"></p>
</main>
<script>
const token = new URLSearchParams(location.search).get("token") || "";
const headers = { "Content-Type": "application/json", "X-Tapo-Request": "1" };
if (token) headers["X-Tapo-Token"] = token;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
const KIND = { plug:"Steckdose", bulb:"Lampe", strip:"LED-Strip", switch:"Schalter", hub:"Hub", sensor:"Sensor", thermostat:"Thermostat", other:"Gerät" };
const THEN = { red:"Lampe rot", color:"Lampe in Farbe", white:"Lampe Weißton", on:"Einschalten", off:"Ausschalten", toggle:"Umschalten", alarm:"Hub klingelt", keyonly:"Nur Taste" };
let last = null, timer = null, dragging = false, first = true;

async function api(path, body) {
	const r = await fetch(path, body === undefined ? { headers } : { method:"POST", headers, body: JSON.stringify(body) });
	const json = await r.json().catch(() => ({}));
	if (!r.ok && json.error) throw new Error(json.error);
	return json;
}
function chips(list, cls) { return list.length ? '<div class="chips">' + list.map((c) => '<span class="chip ' + (cls||"") + '">' + esc(c) + '</span>').join("") + '</div>' : ""; }
function switchButtons(ip, id) { const c = id ? ' data-child="' + esc(id) + '"' : ""; return '<button data-op="on" data-ip="' + esc(ip) + '"' + c + '>Ein</button><button data-op="off" data-ip="' + esc(ip) + '"' + c + '>Aus</button><button data-op="toggle" data-ip="' + esc(ip) + '"' + c + '>Umschalten</button>'; }

function deviceCard(d) {
	let state = d.on === undefined ? "" : d.on ? "an" : "aus";
	if (d.brightness !== undefined && d.on) state += " · " + d.brightness + " %";
	if (d.power !== undefined) state += (state ? " · " : "") + d.power + " W";
	let h = '<div class="card"><h3><span class="dot' + (d.on ? " on" : "") + '"></span>' + esc(d.name) + (d.protocol ? ' <span class="badge">' + esc(d.protocol) + '</span>' : "") + '</h3>';
	h += '<div class="meta">' + esc(d.model) + ' · ' + esc(KIND[d.kind] || "Gerät") + ' · <code>' + esc(d.ip) + '</code>' + (state ? ' · ' + esc(state) : "") + '</div>';
	if (d.error) h += '<div class="err">' + esc(d.error) + '</div>';
	if (d.capabilities.length) h += '<div class="label">Kann</div>' + chips(d.capabilities);
	if (d.actions.length) h += '<div class="label">Passende Tasten</div>' + chips(d.actions, "act");
	const ctrl = [];
	if (d.on !== undefined) ctrl.push(switchButtons(d.ip));
	if (d.capabilities.includes("Sirene / Klingel")) ctrl.push('<button data-op="alarm" data-ip="' + esc(d.ip) + '">Klingeln</button><button data-op="stopalarm" data-ip="' + esc(d.ip) + '">Stopp</button>');
	if (d.capabilities.includes("Helligkeit")) ctrl.push('<input type="range" min="1" max="100" value="' + (d.brightness || 50) + '" data-bright="' + esc(d.ip) + '" aria-label="Helligkeit">');
	if (ctrl.length) h += '<div class="ctrl">' + ctrl.join("") + '</div>';
	if (d.children.length) {
		h += '<div class="label">Untergeräte (' + d.children.length + ')</div>';
		for (const c of d.children) {
			h += '<div class="child"><div class="child-head"><span><span class="dot' + (c.on ? " on" : "") + '" style="display:inline-block;margin-right:6px"></span><b>' + esc(c.name) + '</b> <span class="meta">' + esc(c.model) + (c.detail ? ' · ' + esc(c.detail) : "") + '</span></span>';
			if (c.on !== undefined) h += '<span class="ctrl" style="margin:0">' + switchButtons(d.ip, c.id) + '</span>';
			h += '</div>' + chips(c.actions, "act") + '</div>';
		}
	}
	return h + '</div>';
}

function ruleRows(s) {
	if (!s.rules.length) return '<div class="empty">Noch keine Wenn → Dann-Taste angelegt. Zieh die Aktion „Wenn → Dann“ auf eine Taste, dann erscheint sie hier mit ihren Webhook-URLs.</div>';
	const base = [s.baseUrl].concat(s.lanBase || []);
	let h = '<div class="tablewrap"><table><tr><th>Name</th><th>Dann</th><th>URLs</th><th>Testen</th></tr>';
	for (const r of s.rules) {
		h += '<tr><td><span class="dot' + (r.active ? " on" : "") + '" style="display:inline-block;margin-right:6px"></span><b>' + esc(r.label || r.name) + '</b>' + (r.trigger === "sensor" ? '<div class="meta">Auslöser: Tapo-Knopf/Sensor</div>' : "") + '</td><td>' + esc(THEN[r.then] || r.then) + '</td><td>';
		if (r.trigger === "webhook") {
			for (const b of base) for (const st of ["on", "off", "pulse"]) {
				const tok = b === s.baseUrl || !s.token ? "" : "&token=" + encodeURIComponent(s.token);
				const u = b + "/trigger/" + encodeURIComponent(r.name) + "?state=" + st + tok;
				h += '<div class="url"><code>' + esc(u) + '</code><button data-copy="' + esc(u) + '">Kopieren</button></div>';
			}
		} else h += '<span class="meta">kein Webhook</span>';
		h += '</td><td><div class="ctrl" style="margin:0"><button data-trigger="' + esc(r.name) + '" data-state="on">on</button><button data-trigger="' + esc(r.name) + '" data-state="off">off</button><button data-trigger="' + esc(r.name) + '" data-state="pulse">pulse</button></div></td></tr>';
	}
	return h + '</table></div>';
}

function render(s) {
	last = s;
	$("status").textContent = s.message || (s.devices.length ? s.devices.length + " Gerät(e) bekannt" : "Noch nicht gesucht.");
	$("progress").hidden = s.progress === undefined;
	if (s.progress !== undefined) $("progress").firstElementChild.style.width = s.progress + "%";
	$("scan").disabled = s.busy;
	$("cred").hidden = s.hasCredentials;
	if (!dragging) $("devices").innerHTML = s.devices.length ? '<div class="grid">' + s.devices.map(deviceCard).join("") + '</div>' : '<div class="empty">Noch keine Geräte. „Netzwerk scannen“ sucht per Broadcast und prüft danach jede Adresse im Heimnetz (dauert etwa eine halbe Minute).</div>';
	$("rules").innerHTML = ruleRows(s);
	$("lan").textContent = s.lanBase && s.lanBase.length ? "Heimnetz-Zugang ist an: andere Geräte erreichen die Webhooks mit dem Token." : "Heimnetz-Zugang ist aus: Webhooks sind nur auf diesem Rechner erreichbar (Einstellung in jeder Taste unter „Tapo-Konto“).";
}

async function load() {
	clearTimeout(timer);
	try {
		const s = await api("/api/state");
		render(s);
		if (first && !s.devices.length && !s.lastScan && !s.busy) { first = false; await api("/api/scan", { subnet: true }); return load(); }
		first = false;
	} catch (e) { $("status").textContent = "Plugin nicht erreichbar: " + e.message; }
	timer = setTimeout(load, last && last.busy ? 1000 : 8000);
}

$("scan").onclick = async () => { await api("/api/scan", { subnet: true }); load(); };
$("refresh").onclick = async () => { $("status").textContent = "Aktualisiere …"; await api("/api/refresh", {}).catch(() => {}); load(); };
$("add").onclick = async () => {
	const ip = $("ip").value.trim(); if (!ip) return;
	$("status").textContent = "Prüfe " + ip + " …";
	try { await api("/api/add", { ip }); $("ip").value = ""; load(); } catch (e) { $("status").textContent = e.message; }
};
document.addEventListener("click", async (ev) => {
	const b = ev.target.closest("button"); if (!b) return;
	if (b.dataset.copy) { navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = "Kopiert"; setTimeout(() => (b.textContent = "Kopieren"), 1200); }); return; }
	if (b.dataset.trigger) { const r = await api("/api/trigger", { name: b.dataset.trigger, state: b.dataset.state }); $("status").textContent = "„" + b.dataset.trigger + "“ (" + b.dataset.state + ") ausgelöst: " + r.rules + " Regel(n)"; setTimeout(load, 400); return; }
	if (b.dataset.op) {
		b.disabled = true;
		try { await api("/api/control", { ip: b.dataset.ip, childId: b.dataset.child, op: b.dataset.op }); } catch (e) { $("status").textContent = e.message; }
		b.disabled = false; load();
	}
});
document.addEventListener("pointerdown", (ev) => { if (ev.target.dataset && ev.target.dataset.bright) dragging = true; });
document.addEventListener("change", async (ev) => {
	const ip = ev.target.dataset && ev.target.dataset.bright; if (!ip) return;
	dragging = false;
	try { await api("/api/control", { ip, op: "brightness", value: Number(ev.target.value) }); } catch (e) { $("status").textContent = e.message; }
	load();
});
load();
</script>
</body>
</html>`;
