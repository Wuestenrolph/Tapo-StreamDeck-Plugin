import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

import { probeTapo } from "../src/tapo/discovery";
import { MockTapoDevice } from "./mock-device";

const tpap = new MockTapoDevice({ protocol: "TPAP", username: "u@example.com", password: "pw" });
const klap = new MockTapoDevice({ protocol: "KLAP", username: "u@example.com", password: "pw" });
const other = http.createServer((_req, res) => res.end("<html>router</html>"));
after(async () => {
	await tpap.stop();
	await klap.stop();
	other.close();
});

test("probeTapo detects TPAP devices", async () => {
	assert.equal(await probeTapo(await tpap.start()), "TPAP");
});

test("probeTapo detects KLAP devices", async () => {
	assert.equal(await probeTapo(await klap.start()), "KLAP");
});

test("probeTapo ignores other web servers", async () => {
	await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
	assert.equal(await probeTapo(`127.0.0.1:${(other.address() as { port: number }).port}`), undefined);
});

test("probeTapo gives up quickly on closed ports", async () => {
	const t = Date.now();
	assert.equal(await probeTapo("127.0.0.1:1", 500), undefined);
	assert.ok(Date.now() - t < 1500);
});
