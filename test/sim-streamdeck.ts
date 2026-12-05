// Runs the built plugin against a fake Stream Deck app (WebSocket) and a simulated Tapo device.
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";
import { MockTapoDevice } from "./mock-device";

const mock = new MockTapoDevice({ protocol: "TPAP", username: "u@x.de", password: "pw" });
mock.children = [{ device_id: "S1", model: "P300", nickname: Buffer.from("Monitor").toString("base64"), device_on: false, position: 1 }];
const host = await mock.start();
const wss = new WebSocketServer({ port: 0 });
const port = (wss.address() as { port: number }).port;
const log: any[] = [];
let failures = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`); if (!ok) failures++; };

const ctx = "CTX1";
const UUID = "com.tapo-control.streamdeck";
const settings = { host, mode: "toggle" };
const alarmSettings = { host, ringtone: "Doorbell Ring 2", volume: "high", duration: "-1" };

wss.on("connection", (ws) => {
	const send = (o: unknown) => ws.send(JSON.stringify(o));
	ws.on("message", (raw) => {
		const m = JSON.parse(raw.toString());
		log.push(m);
		if (m.event === "registerPlugin") {
			setTimeout(() => {
				send({ event: "willAppear", action: `${UUID}.power`, context: ctx, device: "dev1", payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings } });
				send({ event: "willAppear", action: `${UUID}.status`, context: "CTX2", device: "dev1", payload: { controller: "Keypad", coordinates: { column: 1, row: 0 }, isInMultiAction: false, settings: { host } } });
				send({ event: "willAppear", action: `${UUID}.alarm`, context: "CTX3", device: "dev1", payload: { controller: "Keypad", coordinates: { column: 2, row: 0 }, isInMultiAction: false, settings: alarmSettings } });
			}, 300);
			setTimeout(() => send({ event: "keyDown", action: `${UUID}.alarm`, context: "CTX3", device: "dev1", payload: { coordinates: { column: 2, row: 0 }, isInMultiAction: false, settings: alarmSettings } }), 1800);
			setTimeout(() => send({ event: "keyDown", action: `${UUID}.power`, context: ctx, device: "dev1", payload: { coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings } }), 1500);
			setTimeout(() => send({ event: "propertyInspectorDidAppear", action: `${UUID}.power`, context: ctx, device: "dev1" }), 2000);
			setTimeout(() => send({ event: "sendToPlugin", action: `${UUID}.power`, context: ctx, payload: { event: "getChildren" } }), 2200);
			setTimeout(() => send({ event: "sendToPlugin", action: `${UUID}.power`, context: ctx, payload: { event: "test" } }), 2600);
		}
		if (m.event === "getGlobalSettings") send({ event: "didReceiveGlobalSettings", id: m.id, payload: { settings: { username: "u@x.de", password: "pw" } } });
		if (m.event === "getSettings") send({ event: "didReceiveSettings", id: m.id, action: `${UUID}.power`, context: m.context, device: "dev1", payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: m.context === ctx ? settings : m.context === "CTX3" ? alarmSettings : { host } } });
	});
});

const info = { application: { font: "x", language: "de", platform: "mac", platformVersion: "14.0", version: "7.1.0.21000" }, colors: {}, devicePixelRatio: 2, devices: [{ id: "dev1", name: "SD", size: { columns: 5, rows: 3 }, type: 0 }], plugin: { uuid: UUID, version: "0.1.0.0" } };
const child = spawn("node", ["bin/plugin.js", "-port", String(port), "-pluginUUID", UUID, "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)], { cwd: `${UUID}.sdPlugin` });
child.stderr.on("data", (d) => process.stderr.write(d));

setTimeout(async () => {
	child.kill();
	for (const m of log) {
		if (m.event === "setImage") {
			const svg = decodeURIComponent(String(m.payload.image).split(",")[1] ?? "");
			const text = /<text[^>]*>([^<]*)</.exec(svg)?.[1];
			console.log(`setImage ${m.context}: text=${text}`);
		} else if (m.event === "sendToPropertyInspector") console.log("toPI", JSON.stringify(m.payload));
		else if (m.event === "logMessage") console.log("log", m.payload.message);
		else if (!["registerPlugin"].includes(m.event)) console.log(m.event);
	}
	console.log("in_alarm:", mock.state.in_alarm, JSON.stringify(mock.requests.find((r) => r.method === "play_alarm")?.params), "device on:", mock.state.device_on, "requests:", mock.requests.map((r) => r.method).join(","));
	const test = log.find((m) => m.event === "sendToPropertyInspector" && m.payload?.event === "testResult");
	check("Verbindungstest erfolgreich", test?.payload?.ok === true, test?.payload?.text);
	check("Tastendruck schaltet ein", mock.state.device_on === true);
	check("Klingel-Taste startet Alarm", mock.state.in_alarm === true);
	check("Tasten zeigen Bilder", log.filter((m) => m.event === "setImage").length >= 3);
	check("Untergeräte an Property Inspector", log.some((m) => m.event === "sendToPropertyInspector" && m.payload?.event === "getChildren"));
	await mock.stop();
	wss.close();
	process.exit(failures ? 1 : 0);
}, 3500);
