// Doorbell scenario: S200B button on a simulated hub fires, key flashes, bulb turns red and comes back.
import { spawn } from "node:child_process";
import { WebSocketServer } from "ws";
import { MockTapoDevice } from "./mock-device";

const hub = new MockTapoDevice({ protocol: "TPAP", username: "u@x.de", password: "pw", model: "H100" });
hub.state.type = "SMART.TAPOHUB";
hub.children = [{ device_id: "BTN", model: "S200B", category: "subg.trigger.button", nickname: Buffer.from("Haustür").toString("base64"), logs: [{ id: 1, timestamp: 1, event: "singleClick" }] }];
const bulb = new MockTapoDevice({ protocol: "KLAP", username: "u@x.de", password: "pw" });
bulb.state.device_on = true; bulb.state.color_temp = 2700; bulb.state.brightness = 30;
const hubHost = await hub.start();
const bulbHost = await bulb.start();
const UUID = "com.tapo-control.streamdeck";
const settings = { host: hubHost, childId: "BTN", events: "click", seconds: "3", lampAction: "red", targetHost: bulbHost };
const log: any[] = [];
let failures = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`); if (!ok) failures++; };
let during: any;
const wss = new WebSocketServer({ port: 0 });
wss.on("connection", (ws) => {
	const send = (o: unknown) => ws.send(JSON.stringify(o));
	ws.on("message", (raw) => {
		const m = JSON.parse(raw.toString());
		log.push({ t: Date.now(), m });
		if (m.event === "registerPlugin") {
			setTimeout(() => send({ event: "willAppear", action: `${UUID}.doorbell`, context: "D1", device: "dev1", payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings } }), 200);
			setTimeout(() => { (hub.children[0].logs as any[]).push({ id: 2, timestamp: 2, event: "singleClick" }); console.log(">> Knopf gedrückt"); }, 3000);
			setTimeout(() => { during = { on: bulb.state.device_on, hue: bulb.state.hue, sat: bulb.state.saturation, ct: bulb.state.color_temp, br: bulb.state.brightness }; console.log("bulb during alert:", JSON.stringify(during)); }, 6000);
		}
		if (m.event === "getGlobalSettings") send({ event: "didReceiveGlobalSettings", id: m.id, payload: { settings: { username: "u@x.de", password: "pw" } } });
		if (m.event === "getSettings") send({ event: "didReceiveSettings", id: m.id, action: `${UUID}.doorbell`, context: m.context, device: "dev1", payload: { controller: "Keypad", coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings } });
	});
});
const info = { application: { font: "x", language: "de", platform: "mac", platformVersion: "14.0", version: "7.1.0.21000" }, colors: {}, devicePixelRatio: 2, devices: [{ id: "dev1", name: "SD", size: { columns: 5, rows: 3 }, type: 0 }], plugin: { uuid: UUID, version: "0.3.0.0" } };
const child = spawn("node", ["bin/plugin.js", "-port", String((wss.address() as any).port), "-pluginUUID", UUID, "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)], { cwd: `${UUID}.sdPlugin` });
child.stderr.on("data", (d) => process.stderr.write(d));
setTimeout(async () => {
	child.kill();
	const t0 = log[0].t;
	const texts = log.filter((x) => x.m.event === "setImage").map((x) => `${((x.t - t0) / 1000).toFixed(1)}s:${/<text[^>]*>([^<]*)</.exec(decodeURIComponent(String(x.m.payload.image).split(",")[1]))?.[1]}`);
	console.log("key images:", texts.join(" | "));
	console.log("bulb after:", JSON.stringify({ on: bulb.state.device_on, hue: bulb.state.hue, sat: bulb.state.saturation, ct: bulb.state.color_temp, br: bulb.state.brightness }));
	check("Taste blinkt bei Klick", texts.some((t) => t.endsWith("Klingel!")));
	check("Lampe rot während Signal", during?.on === true && during?.hue === 0 && during?.sat === 100 && during?.ct === 0, JSON.stringify(during));
	check("Lampe danach wie vorher", bulb.state.device_on === true && bulb.state.color_temp === 2700 && bulb.state.brightness === 30);
	await hub.stop(); await bulb.stop(); wss.close(); process.exit(failures ? 1 : 0);
}, 10000);
