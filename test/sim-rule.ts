// "Wenn → Dann" scenario: webhook rec on/off turns a bulb red and back; a hub button pulses a plug.
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";
import { MockTapoDevice } from "./mock-device";

const bulb = new MockTapoDevice({ protocol: "TPAP", username: "u@x.de", password: "pw" });
bulb.state.device_on = false; bulb.state.color_temp = 2700; bulb.state.brightness = 30;
const hub = new MockTapoDevice({ protocol: "KLAP", username: "u@x.de", password: "pw", model: "H100" });
hub.children = [{ device_id: "BTN", model: "S200B", nickname: Buffer.from("Knopf").toString("base64"), logs: [{ id: 5, timestamp: 1, event: "singleClick" }] }];
const bulbHost = await bulb.start();
const hubHost = await hub.start();
const UUID = "com.tapo-control.streamdeck";
const PORT = 18787;
const rec = { trigger: "webhook", triggerName: "rec", then: "red", host: bulbHost, label: "REC", duration: "0" };
const btn = { trigger: "sensor", sourceHost: hubHost, sourceChildId: "BTN", then: "alarm", host: hubHost, duration: "3", ringtone: "Doorbell Ring 3" };
const settingsOf: Record<string, any> = { R1: rec, R2: btn };
const log: any[] = [];
let failures = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`); if (!ok) failures++; };
const seen: Record<string, any> = {};
const wss = new WebSocketServer({ port: 0 });
const bulbState = () => JSON.stringify({ on: bulb.state.device_on, hue: bulb.state.hue, sat: bulb.state.saturation, ct: bulb.state.color_temp, br: bulb.state.brightness });
const call = async (path: string) => console.log(">>", path, await (await fetch(`http://127.0.0.1:${PORT}${path}`)).text());
wss.on("connection", (ws) => {
	const send = (o: unknown) => ws.send(JSON.stringify(o));
	ws.on("message", (raw) => {
		const m = JSON.parse(raw.toString());
		log.push({ t: Date.now(), m });
		if (m.event === "registerPlugin") {
			setTimeout(() => {
				for (const [ctx, s] of Object.entries(settingsOf)) send({ event: "willAppear", action: `${UUID}.rule`, context: ctx, device: "dev1", payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: s } });
			}, 200);
			setTimeout(() => call("/trigger/rec?state=on"), 1500);
			setTimeout(() => { seen.rec = JSON.parse(bulbState()); console.log("bulb while recording:", bulbState()); }, 2500);
			setTimeout(() => call("/trigger/rec?state=off"), 3000);
			setTimeout(() => { seen.after = JSON.parse(bulbState()); console.log("bulb after recording:", bulbState()); }, 4000);
			setTimeout(() => { (hub.children[0].logs as any[]).push({ id: 6, timestamp: 2, event: "singleClick" }); console.log(">> Knopf gedrückt"); }, 4200);
			setTimeout(() => { seen.alarm = hub.state.in_alarm; seen.alarmParams = hub.requests.find((r) => r.method === "play_alarm")?.params; }, 6400);
			setTimeout(() => console.log("hub in_alarm:", hub.state.in_alarm, JSON.stringify(hub.requests.filter((r) => r.method.includes("alarm")))), 6500);
		}
		if (m.event === "getGlobalSettings") send({ event: "didReceiveGlobalSettings", id: m.id, payload: { settings: { username: "u@x.de", password: "pw", webhookPort: String(PORT) } } });
		if (m.event === "getSettings") send({ event: "didReceiveSettings", id: m.id, action: `${UUID}.rule`, context: m.context, device: "dev1", payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: settingsOf[m.context] } });
	});
});
const info = { application: { font: "x", language: "de", platform: "mac", platformVersion: "14.0", version: "7.1.0.21000" }, colors: {}, devicePixelRatio: 2, devices: [{ id: "dev1", name: "SD", size: { columns: 5, rows: 3 }, type: 0 }], plugin: { uuid: UUID, version: "0.4.0.0" } };
const child = spawn("node", ["bin/plugin.js", "-port", String((wss.address() as any).port), "-pluginUUID", UUID, "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)], { cwd: `${UUID}.sdPlugin` });
child.stderr.on("data", (d) => process.stderr.write(d));
setTimeout(async () => {
	child.kill();
	const t0 = log[0].t;
	for (const ctx of ["R1", "R2"]) {
		const imgs = log.filter((x) => x.m.event === "setImage" && x.m.context === ctx).map((x) => `${((x.t - t0) / 1000).toFixed(1)}s:${/<text[^>]*>([^<]*)</.exec(decodeURIComponent(String(x.m.payload.image).split(",")[1]))?.[1]}/${/fill="(#e5484d|#7a1f22|#5b5b63)"/.exec(decodeURIComponent(String(x.m.payload.image).split(",")[1]))?.[1]}`);
		const dedup = imgs;
		console.log(ctx, "key:", dedup.join(" | "));
	}
	check("Lampe rot während Aufnahme", seen.rec?.on === true && seen.rec?.hue === 0 && seen.rec?.sat === 100, JSON.stringify(seen.rec));
	check("Lampe nach Aufnahme wie vorher", seen.after?.on === false && seen.after?.ct === 2700 && seen.after?.br === 30, JSON.stringify(seen.after));
	check("Knopf am Hub lässt Hub klingeln", seen.alarm === true && seen.alarmParams?.alarm_type === "Doorbell Ring 3", JSON.stringify(seen.alarmParams));
	await bulb.stop(); await hub.stop(); wss.close(); process.exit(failures ? 1 : 0);
}, 9000);
