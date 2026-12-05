// Overview page, device API, "Dann: URL aufrufen" and the LAN token, against the built plugin.
import { spawn } from "node:child_process";
import http from "node:http";
import os from "node:os";
import { WebSocketServer } from "ws";
import { MockTapoDevice } from "./mock-device";

const bulb = new MockTapoDevice({ protocol: "TPAP", username: "u@x.de", password: "pw" });
bulb.state.device_on = false; bulb.state.brightness = 30; bulb.state.hue = 0; bulb.state.color_temp = 2700;
bulb.components = ["device", "brightness", "color", "color_temperature", "light_effect", "countdown"];
const hub = new MockTapoDevice({ protocol: "KLAP", username: "u@x.de", password: "pw", model: "H100" });
hub.state.type = "SMART.TAPOHUB"; hub.state.nickname = Buffer.from("Flur-Hub").toString("base64"); for (const k of ["device_on", "brightness", "hue", "saturation", "color_temp"]) delete hub.state[k];
hub.components = ["device", "child_device", "control_child", "alarm"];
hub.children = [
	{ device_id: "BTN", model: "S200B", category: "subg.trigger.button", nickname: Buffer.from("Klingelknopf").toString("base64"), logs: [] },
	{ device_id: "TH", model: "T310", category: "subg.trigger.temp-hmdt-sensor", nickname: Buffer.from("Studio").toString("base64"), current_temp: 21.5, current_humidity: 48 },
];
const bulbHost = await bulb.start();
const hubHost = await hub.start();

// Receives the rule's URL calls.
const received: { method: string; url: string; type?: string; body: string }[] = [];
const sink = http.createServer((req, res) => {
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => { received.push({ method: req.method!, url: req.url!, type: req.headers["content-type"], body }); res.end("ok"); });
}).listen(0, "127.0.0.1");
await new Promise((r) => sink.once("listening", r));
const sinkUrl = `http://127.0.0.1:${(sink.address() as any).port}`;

const UUID = "com.tapo-control.streamdeck";
const PORT = 18788;
const TOKEN = "test-token-1234567890";
const rule = { trigger: "webhook", triggerName: "live", then: "keyonly", label: "ON AIR", duration: "0", urlOn: `${sinkUrl}/start?n={name}&s={state}&l={label}`, urlOff: `${sinkUrl}/stop`, urlMethod: "POST", urlBody: '{"text":"{label} \\"live\\" {state}","at":"{zeit}"}' };
let global: Record<string, string> = { username: "u@x.de", password: "pw", webhookPort: String(PORT) };
const lanIp = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)?.address;

let failures = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`); if (!ok) failures++; };
const api = async (path: string, body?: unknown, headers: Record<string, string> = { "X-Tapo-Request": "1", "Content-Type": "application/json" }) => {
	const r = await fetch(`http://127.0.0.1:${PORT}${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
	return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let sendWs: (o: unknown) => void = () => undefined;
const wss = new WebSocketServer({ port: 0 });
const ready = new Promise<void>((resolve) => {
	wss.on("connection", (ws) => {
		sendWs = (o) => ws.send(JSON.stringify(o));
		ws.on("message", (raw) => {
			const m = JSON.parse(raw.toString());
			if (m.event === "registerPlugin") setTimeout(() => { sendWs({ event: "willAppear", action: `${UUID}.rule`, context: "R1", device: "dev1", payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: rule } }); setTimeout(resolve, 800); }, 200);
			if (m.event === "getGlobalSettings") sendWs({ event: "didReceiveGlobalSettings", id: m.id, payload: { settings: global } });
			if (m.event === "setGlobalSettings") global = m.payload;
			if (m.event === "getSettings") sendWs({ event: "didReceiveSettings", id: m.id, action: `${UUID}.rule`, context: m.context, device: "dev1", payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: rule } });
		});
	});
});
const info = { application: { font: "x", language: "de", platform: "mac", platformVersion: "14.0", version: "7.1.0.21000" }, colors: {}, devicePixelRatio: 2, devices: [{ id: "dev1", name: "SD", size: { columns: 5, rows: 3 }, type: 0 }], plugin: { uuid: UUID, version: "0.5.0.0" } };
const child = spawn("node", ["bin/plugin.js", "-port", String((wss.address() as any).port), "-pluginUUID", UUID, "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)], { cwd: `${UUID}.sdPlugin` });
child.stderr.on("data", (d) => process.stderr.write(d));
await ready;

try {
	const page = await fetch(`http://127.0.0.1:${PORT}/`);
	check("Übersichtsseite", page.status === 200 && (await page.text()).includes("<title>Tapo Control</title>"));
	check("API ohne X-Tapo-Request abgelehnt", (await api("/api/state", undefined, {})).status === 403);
	const rebind = await new Promise<number>((resolve) => http.get({ host: "127.0.0.1", port: PORT, path: "/api/state", headers: { "X-Tapo-Request": "1", Host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode!); }));
	check("API mit fremdem Host abgelehnt (DNS-Rebinding)", rebind === 403);
	check("Preflight für /api abgelehnt", (await fetch(`http://127.0.0.1:${PORT}/api/control`, { method: "OPTIONS" })).status === 403);

	check("Ungültige IP abgelehnt", (await api("/api/add", { ip: "nope" })).status === 400);
	const addBulb = await api("/api/add", { ip: bulbHost });
	const addHub = await api("/api/add", { ip: hubHost });
	check("Geräte per IP hinzufügen", addBulb.status === 200 && addHub.status === 200, JSON.stringify([addBulb.json, addHub.json]));

	const state = (await api("/api/state")).json;
	const b = state.devices.find((d: any) => d.ip === bulbHost);
	const h = state.devices.find((d: any) => d.ip === hubHost);
	console.log("  Lampe:", JSON.stringify({ name: b.name, kind: b.kind, protocol: b.protocol, caps: b.capabilities, actions: b.actions }));
	console.log("  Hub:", JSON.stringify({ kind: h.kind, protocol: h.protocol, caps: h.capabilities, actions: h.actions, children: h.children }));
	check("Lampe: Fähigkeiten aus component_nego", b.protocol === "TPAP" && ["Helligkeit", "Farbe", "Weißton", "Lichteffekte", "Timer"].every((c) => b.capabilities.includes(c)));
	check("Hub: KLAP, Klingel, Untergeräte", h.protocol === "KLAP" && h.kind === "hub" && h.capabilities.includes("Sirene / Klingel") && h.children.length === 2);
	check("Sensor-Messwert", h.children.find((c: any) => c.id === "TH")?.detail?.startsWith("21.5 °C"));
	check("Knopf als Auslöser vorgeschlagen", h.children.find((c: any) => c.id === "BTN")?.actions.includes("Wenn → Dann (Auslöser)"));
	check("Regel erscheint mit Namen", state.rules.length === 1 && state.rules[0].name === "live" && state.rules[0].label === "ON AIR");

	if (process.env.SHOT) {
		await api("/api/control", { ip: bulbHost, op: "on" });
		const { createRequire } = await import("node:module");
		const { chromium } = createRequire(import.meta.url)("playwright");
		const browser = await chromium.launch();
		const pageShot = await browser.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });
		await pageShot.goto(`http://127.0.0.1:${PORT}/`);
		await pageShot.waitForSelector(".card");
		await pageShot.screenshot({ path: process.env.SHOT, fullPage: true });
		await browser.close();
		await api("/api/control", { ip: bulbHost, op: "off" });
	}
	await api("/api/control", { ip: bulbHost, op: "toggle" });
	check("Testknopf Umschalten", bulb.state.device_on === true);
	await api("/api/control", { ip: bulbHost, op: "brightness", value: 77 });
	check("Helligkeit setzen", bulb.state.brightness === 77);
	await api("/api/control", { ip: hubHost, op: "alarm" });
	check("Hub klingeln", hub.state.in_alarm === true);
	check("Unbekanntes Gerät abgelehnt", (await api("/api/control", { ip: "10.9.9.9", op: "on" })).status === 404);

	const fired = await api("/api/trigger", { name: "live", state: "on" });
	await sleep(500);
	check("Regel aktiv nach Trigger", fired.json.rules === 1 && (await api("/api/state")).json.rules[0].active === true);
	const start = received.find((r) => r.url.startsWith("/start"));
	check("URL bei Start (POST, JSON, Platzhalter)", !!start && start.method === "POST" && start.url === "/start?n=live&s=on&l=ON%20AIR" && start.type === "application/json" && JSON.parse(start.body).text === 'ON AIR "live" on', start ? `${start.url} ${start.body}` : "");
	await fetch(`http://127.0.0.1:${PORT}/trigger/live?state=off`);
	await sleep(500);
	check("URL bei Ende", received.some((r) => r.url === "/stop"));

	// LAN access
	if (lanIp) {
		const lanFetch = (q = "") => fetch(`http://${lanIp}:${PORT}/trigger/live?state=pulse${q}`).then((r) => r.status, () => "refused");
		check("Heimnetz aus: nicht erreichbar", (await lanFetch()) === "refused");
		global = { ...global, lanAccess: "yes", webhookToken: TOKEN };
		sendWs({ event: "didReceiveGlobalSettings", payload: { settings: global } });
		await sleep(600);
		check("Heimnetz an: ohne Token 401", (await lanFetch()) === 401);
		check("Heimnetz an: falscher Token 401", (await lanFetch("&token=wrong")) === 401);
		check("Heimnetz an: mit Token 200", (await lanFetch(`&token=${TOKEN}`)) === 200);
		check("Lokal weiter ohne Token", (await fetch(`http://127.0.0.1:${PORT}/trigger/live?state=off`)).status === 200);
		check("Übersicht zeigt LAN-URLs", (await api("/api/state")).json.lanBase?.length > 0);
		global = { ...global, webhookToken: "" };
		sendWs({ event: "didReceiveGlobalSettings", payload: { settings: global } });
		await sleep(600);
		check("Token wird erzeugt, wenn leer", typeof global.webhookToken === "string" && global.webhookToken.length >= 16, global.webhookToken);
	} else console.log("(kein LAN-Interface, LAN-Test übersprungen)");
} finally {
	child.kill();
	await bulb.stop(); await hub.stop(); sink.close(); wss.close();
	console.log(failures ? `${failures} Fehler` : "Alles grün");
	process.exit(failures ? 1 : 0);
}
