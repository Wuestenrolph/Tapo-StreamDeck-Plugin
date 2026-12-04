/**
 * A simulated Tapo device for tests. Implements the device (verifier) side of TPAP and KLAP,
 * independently of the client code paths, plus a power strip / hub child list.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { p256 } from "@noble/curves/nist.js";

import { hkdfSha256, hmacSha256, sha1, sha1Hex, sha256 } from "../src/tapo/crypto";
import { KlapCipher } from "../src/tapo/klap";
import { deriveW0W1, scalarFromWide, scalarToBytes } from "../src/tapo/spake2p";
import { TpapCipher } from "../src/tapo/tpap";

const Point = p256.Point;
const M = Point.fromHex("02886e2f97ace46e55ba9dd7242579f2993b64e16ef3dcab95afd497333d8fa12f");
const N = Point.fromHex("03d8bbd6c639c62937b04d997f38c3770719c629d7014d49a24b4f98baa1292b49");

function transcript(items: Buffer[]): Buffer {
	return Buffer.concat(
		items.flatMap((item) => {
			const len = Buffer.alloc(8);
			len.writeBigUInt64LE(BigInt(item.length));
			return [len, item];
		}),
	);
}

export type MockOptions = { protocol: "TPAP" | "KLAP"; username: string; password: string; model?: string };

export class MockTapoDevice {
	state: Record<string, unknown>;
	children: Record<string, unknown>[] = [];
	/** Answer for component_nego; undefined = older firmware without it. */
	components?: string[];
	requests: { method: string; params?: unknown }[] = [];
	private server = http.createServer((req, res) => this.handle(req, res));
	private tpap?: { cipher: TpapCipher; stok: string };
	private tpapPending?: { w0: bigint; L: InstanceType<typeof Point>; userRandom: Buffer; deviceRandom: Buffer; y: bigint; Y: InstanceType<typeof Point> };
	private klap?: { cookie: string; cipher: KlapCipher; localSeed?: Buffer; remoteSeed?: Buffer };
	private readonly salt = randomBytes(16);
	failedLogins = 0;

	constructor(private readonly opts: MockOptions) {
		this.state = {
			device_id: "DEV1",
			model: opts.model ?? "L530",
			type: "SMART.TAPOBULB",
			nickname: Buffer.from("Schreibtisch").toString("base64"),
			device_on: false,
			brightness: 40,
			hue: 0,
			saturation: 0,
			color_temp: 2700,
		};
	}

	async start(): Promise<string> {
		await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
		return `127.0.0.1:${(this.server.address() as AddressInfo).port}`;
	}

	stop(): Promise<void> {
		return new Promise((r) => this.server.close(() => r()));
	}

	private port(): number {
		return (this.server.address() as AddressInfo).port;
	}

	private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
		const chunks: Buffer[] = [];
		for await (const c of req) chunks.push(c as Buffer);
		const body = Buffer.concat(chunks);
		const url = req.url ?? "/";
		const json = (o: unknown) => {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify(o));
		};

		try {
			if (this.opts.protocol === "TPAP") {
				if (url === "/" && req.headers["content-type"]?.includes("json")) {
					const msg = JSON.parse(body.toString());
					const sub = msg.params?.sub_method;
					if (sub === "discover") return json({ error_code: 0, result: { mac: "AABBCCDDEEFF", tpap: { tls: 0, port: this.port(), pake: [2], dac: 0 } } });
					if (sub === "pake_register") return json(this.pakeRegister(msg.params));
					if (sub === "pake_share") return json(this.pakeShare(msg.params));
				}
				const m = /^\/stok=([^/]+)\/ds$/.exec(url);
				if (m && this.tpap && m[1] === this.tpap.stok) {
					const seq = body.readInt32BE(0);
					const request = JSON.parse(this.tpap.cipher.decrypt(seq, body));
					const response = this.execute(request);
					// Encrypt the answer under the request's sequence number.
					const out = this.encryptAt(seq, JSON.stringify(response));
					res.writeHead(200);
					return res.end(out);
				}
				res.writeHead(404);
				return res.end();
			}

			// KLAP
			if (url === "/" ) {
				res.writeHead(404);
				return res.end();
			}
			const authHash = sha256(Buffer.concat([sha1(this.opts.username), sha1(this.opts.password)]));
			if (url === "/app/handshake1") {
				const remoteSeed = randomBytes(16);
				const cookie = `TP_SESSIONID=${randomBytes(8).toString("hex")}`;
				this.klap = { cookie, cipher: undefined as unknown as KlapCipher, localSeed: body, remoteSeed };
				res.writeHead(200, { "Set-Cookie": `${cookie};TIMEOUT=86400` });
				return res.end(Buffer.concat([remoteSeed, sha256(Buffer.concat([body, remoteSeed, authHash]))]));
			}
			if (url === "/app/handshake2" && this.klap && req.headers.cookie === this.klap.cookie) {
				const expected = sha256(Buffer.concat([this.klap.remoteSeed!, this.klap.localSeed!, authHash]));
				if (!expected.equals(body)) {
					res.writeHead(400);
					return res.end();
				}
				this.klap.cipher = new KlapCipher(this.klap.localSeed!, this.klap.remoteSeed!, authHash);
				res.writeHead(200);
				return res.end();
			}
			const km = /^\/app\/request\?seq=(-?\d+)$/.exec(url);
			if (km && this.klap?.cipher && req.headers.cookie === this.klap.cookie) {
				const seq = Number(km[1]);
				const request = JSON.parse(this.klap.cipher.decrypt(seq, body));
				const response = JSON.stringify(this.execute(request));
				// Server encrypts with the same key/iv/seq as the client request.
				const { aes128CbcEncrypt } = await import("../src/tapo/crypto");
				const k = this.klap.cipher as unknown as { key: Buffer; iv: Buffer };
				const iv = Buffer.alloc(16);
				k.iv.copy(iv);
				iv.writeInt32BE(seq, 12);
				const ct = aes128CbcEncrypt(k.key, iv, Buffer.from(response));
				res.writeHead(200);
				return res.end(Buffer.concat([Buffer.alloc(32), ct]));
			}
			res.writeHead(403);
			res.end();
		} catch (error) {
			res.writeHead(500);
			res.end(String(error));
		}
	}

	private encryptAt(seq: number, data: string): Buffer {
		const c = this.tpap!.cipher as unknown as { seq: number };
		const saved = c.seq;
		c.seq = seq;
		const { payload } = this.tpap!.cipher.encrypt(data);
		c.seq = saved;
		return payload;
	}

	private pakeRegister(params: { user_random: string; passcode_type: string }) {
		if (params.passcode_type !== "userpw") return { error_code: -2202 };
		const credential = sha1Hex(this.opts.password); // password_shadow / passwd_id 2
		const [w0, w1] = deriveW0W1(credential, this.salt, 1000);
		const L = Point.BASE.multiply(w1);
		const y = scalarFromWide(randomBytes(48));
		const Y = Point.BASE.multiply(y).add(N.multiply(w0));
		const deviceRandom = randomBytes(32);
		this.tpapPending = { w0, L, userRandom: Buffer.from(params.user_random, "base64"), deviceRandom, y, Y };
		return {
			error_code: 0,
			result: {
				dev_random: deviceRandom.toString("base64"),
				dev_salt: this.salt.toString("base64"),
				dev_share: Buffer.from(Y.toBytes(false)).toString("base64"),
				cipher_suites: 1,
				iterations: 1000,
				encryption: "aes_128_ccm",
				extra_crypt: { type: "password_shadow", params: { passwd_id: 2 } },
			},
		};
	}

	private pakeShare(params: { user_share: string; user_confirm: string }) {
		const p = this.tpapPending!;
		const X = Point.fromHex(Buffer.from(params.user_share, "base64").toString("hex"));
		const Z = X.subtract(M.multiply(p.w0)).multiply(p.y);
		const V = p.L.multiply(p.y);
		const u = (pt: InstanceType<typeof Point>) => Buffer.from(pt.toBytes(false));
		const context = sha256(Buffer.concat([Buffer.from("PAKE V1"), p.userRandom, p.deviceRandom]));
		const mainKey = sha256(
			transcript([context, Buffer.alloc(0), Buffer.alloc(0), u(M), u(N), u(X), u(p.Y), u(Z), u(V), scalarToBytes(p.w0)]),
		);
		const keys = hkdfSha256(mainKey, Buffer.alloc(0), "ConfirmationKeys", 64);
		const expectedUserConfirm = hmacSha256(keys.subarray(0, 32), u(p.Y));
		if (!expectedUserConfirm.equals(Buffer.from(params.user_confirm, "base64"))) {
			this.failedLogins++;
			return { error_code: -40401 };
		}
		const sharedKey = hkdfSha256(mainKey, Buffer.alloc(0), "SharedKey", 32);
		const startSeq = 12345;
		this.tpap = { cipher: new TpapCipher(sharedKey, startSeq), stok: randomBytes(8).toString("hex") };
		return {
			error_code: 0,
			result: { dev_confirm: hmacSha256(keys.subarray(32), u(X)).toString("base64"), stok: this.tpap.stok, start_seq: startSeq },
		};
	}

	private execute(request: { method: string; params?: Record<string, unknown> }): unknown {
		this.requests.push(request);
		switch (request.method) {
			case "get_device_info":
				return { error_code: 0, result: this.state };
			case "set_device_info":
				Object.assign(this.state, request.params);
				return { error_code: 0 };
			case "play_alarm":
				this.state.in_alarm = true;
				return { error_code: 0 };
			case "stop_alarm":
				this.state.in_alarm = false;
				return { error_code: 0 };
			case "component_nego":
				if (!this.components) return { error_code: -1002 };
				return { error_code: 0, result: { component_list: this.components.map((id) => ({ id, ver_code: 1 })) } };
			case "get_current_power":
				return { error_code: 0, result: { current_power: 42 } };
			case "get_child_device_list":
				return { error_code: 0, result: { child_device_list: this.children, start_index: 0, sum: this.children.length } };
			case "control_child": {
				const p = request.params as { device_id: string; requestData: { params: { requests: { method: string; params?: Record<string, unknown> }[] } } };
				const child = this.children.find((c) => c.device_id === p.device_id);
				if (!child) return { error_code: -1008 };
				const inner = p.requestData.params.requests[0];
				if (inner.method === "set_device_info") Object.assign(child, inner.params);
				if (inner.method === "get_trigger_logs") {
					const logs = ((child.logs as unknown[]) ?? []).slice().reverse();
					return { error_code: 0, result: { responseData: { result: { responses: [{ method: inner.method, error_code: 0, result: { start_id: 0, sum: logs.length, logs } }] } } } };
				}
				return { error_code: 0, result: { responseData: { result: { responses: [{ method: inner.method, error_code: 0, result: {} }] } } } };
			}
			default:
				return { error_code: -1002 };
		}
	}
}
