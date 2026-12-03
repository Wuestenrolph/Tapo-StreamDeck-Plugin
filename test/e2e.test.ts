import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { TapoDevice } from "../src/tapo/device";
import { MockTapoDevice } from "./mock-device";

const USER = "julian@example.com";
const PASS = "geheim123";

for (const protocol of ["TPAP", "KLAP"] as const) {
	describe(`${protocol} device`, () => {
		const mock = new MockTapoDevice({ protocol, username: USER, password: PASS });
		let host = "";
		before(async () => {
			host = await mock.start();
		});
		after(() => mock.stop());

		test("logs in, reads and switches", async () => {
			const device = new TapoDevice(host, USER, PASS);
			const info = await device.getDeviceInfo();
			assert.equal(device.protocol, protocol);
			assert.equal(info.nickname, "Schreibtisch");
			assert.equal(info.device_on, false);

			await device.setDeviceInfo({ device_on: true, brightness: 80 });
			const after = await device.getDeviceInfo();
			assert.equal(after.device_on, true);
			assert.equal(after.brightness, 80);
			assert.equal(await device.getCurrentPower(), 42);
		});

		test("controls power strip sockets", async () => {
			mock.children = [
				{ device_id: "S1", model: "P300", nickname: Buffer.from("Monitor").toString("base64"), device_on: false, position: 1 },
				{ device_id: "S2", model: "P300", nickname: Buffer.from("Lautsprecher").toString("base64"), device_on: true, position: 2 },
			];
			const device = new TapoDevice(host, USER, PASS);
			const children = await device.getChildren();
			assert.deepEqual(children.map((c) => c.nickname), ["Monitor", "Lautsprecher"]);
			await device.controlChild("S1", "set_device_info", { device_on: true });
			assert.equal(mock.children[0].device_on, true);
		});

		test("rejects a wrong password", async () => {
			const device = new TapoDevice(host, USER, "falsch");
			await assert.rejects(device.getDeviceInfo(), (e: Error & { kind?: string }) => e.kind === "CREDENTIALS");
		});

		test("serializes concurrent requests", async () => {
			const device = new TapoDevice(host, USER, PASS);
			const results = await Promise.all([1, 2, 3, 4, 5].map((b) => device.setDeviceInfo({ brightness: b * 10 })));
			assert.equal(results.length, 5);
			assert.equal((await device.getDeviceInfo()).brightness, 50);
		});
	});
}

test("unreachable device reports UNREACHABLE", async () => {
	const device = new TapoDevice("127.0.0.1:1", USER, PASS);
	await assert.rejects(device.getDeviceInfo(), (e: Error & { kind?: string }) => e.kind === "UNREACHABLE");
});

test("hub chime plays and stops", async () => {
	const mock = new MockTapoDevice({ protocol: "TPAP", username: USER, password: PASS, model: "H100" });
	const host = await mock.start();
	try {
		const device = new TapoDevice(host, USER, PASS);
		await device.request("play_alarm", { alarm_type: "Doorbell Ring 1", alarm_volume: "high", alarm_duration: 5 });
		assert.equal((await device.getDeviceInfo()).in_alarm, true);
		assert.deepEqual(mock.requests.find((r) => r.method === "play_alarm")?.params, { alarm_type: "Doorbell Ring 1", alarm_volume: "high", alarm_duration: 5 });
		await device.request("stop_alarm");
		assert.equal((await device.getDeviceInfo()).in_alarm, false);
	} finally {
		await mock.stop();
	}
});
