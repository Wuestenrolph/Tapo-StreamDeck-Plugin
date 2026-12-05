import { generateKeyPairSync, randomBytes } from "node:crypto";
import dgram from "node:dgram";
import os from "node:os";

import { broadcastAddress } from "../util";
import { crc32 } from "./crypto";
import { post, postJson, sessionCookie } from "./http";

export type DiscoveredDevice = {
	ip: string;
	model: string;
	type: string;
	mac: string;
	deviceId: string;
	encryption?: string;
};

let cachedQuery: Buffer | undefined;

/** Builds the UDP query that Tapo devices answer on port 20002. */
function discoveryQuery(): Buffer {
	if (cachedQuery) return cachedQuery;
	const { publicKey } = generateKeyPairSync("rsa", {
		modulusLength: 1024,
		publicKeyEncoding: { type: "pkcs1", format: "pem" },
		privateKeyEncoding: { type: "pkcs1", format: "pem" },
	});
	const payload = Buffer.from(JSON.stringify({ params: { rsa_key: publicKey } }));
	const header = Buffer.alloc(16);
	header.writeUInt8(2, 0); // version
	header.writeUInt8(0, 1); // msg type
	header.writeUInt16BE(1, 2); // op code
	header.writeUInt16BE(payload.length, 4);
	header.writeUInt8(17, 6); // flags
	header.writeUInt8(0, 7);
	randomBytes(4).copy(header, 8); // serial
	header.writeInt32BE(0x5a6b7c8d, 12); // initial CRC
	const query = Buffer.concat([header, payload]);
	query.writeUInt32BE(crc32(query), 12);
	cachedQuery = query;
	return query;
}

/** Broadcast addresses of all local IPv4 networks, plus the limited broadcast address. */
function broadcastAddresses(): string[] {
	const result = new Set<string>(["255.255.255.255"]);
	for (const addresses of Object.values(os.networkInterfaces())) {
		for (const a of addresses ?? []) {
			if (a.family !== "IPv4" || a.internal) continue;
			const ip = a.address.split(".").map(Number);
			const mask = a.netmask.split(".").map(Number);
			result.add(ip.map((octet, i) => (octet & mask[i]) | (~mask[i] & 255)).join("."));
		}
	}
	return [...result];
}

/** Finds Tapo devices in the local network(s) via UDP broadcast. */
export function discoverDevices(timeoutMs = 4000): Promise<DiscoveredDevice[]> {
	return new Promise((resolve) => {
		const found = new Map<string, DiscoveredDevice>();
		const socket = dgram.createSocket("udp4");
		let timer: NodeJS.Timeout | undefined;
		let resend: NodeJS.Timeout | undefined;

		const finish = () => {
			clearTimeout(timer);
			clearInterval(resend);
			try {
				socket.close();
			} catch {
				// already closed
			}
			resolve([...found.values()].sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true })));
		};

		socket.on("message", (message, remote) => {
			if (message.length <= 16) return;
			try {
				const json = JSON.parse(message.subarray(16).toString("utf8")) as {
					result?: {
						device_model?: string;
						device_type?: string;
						mac?: string;
						device_id?: string;
						ip?: string;
						mgt_encrypt_schm?: { encrypt_type?: string };
					};
				};
				const r = json.result ?? {};
				found.set(remote.address, {
					ip: remote.address,
					model: r.device_model ?? "Tapo",
					type: r.device_type ?? "",
					mac: r.mac ?? "",
					deviceId: r.device_id ?? "",
					encryption: r.mgt_encrypt_schm?.encrypt_type,
				});
			} catch {
				// not a Tapo answer
			}
		});
		socket.on("error", finish);

		socket.bind(0, () => {
			socket.setBroadcast(true);
			const send = () => {
				for (const address of broadcastAddresses()) socket.send(discoveryQuery(), 20002, address, () => undefined);
			};
			send();
			resend = setInterval(send, 1000);
			timer = setTimeout(finish, timeoutMs);
		});
	});
}

/** The /24 networks of all local IPv4 interfaces, as "a.b.c" prefixes. */
export function localSubnets(): string[] {
	const result = new Set<string>();
	for (const addresses of Object.values(os.networkInterfaces())) {
		for (const a of addresses ?? []) {
			if (a.family !== "IPv4" || a.internal || a.address.startsWith("169.254.")) continue;
			result.add(a.address.split(".").slice(0, 3).join("."));
		}
	}
	return [...result];
}

/**
 * Checks whether `ip` looks like a Tapo device without logging in: TPAP devices answer the
 * `discover` login sub-method, KLAP devices answer handshake1 with a 48-byte seed/hash and a
 * TP_SESSIONID cookie. Returns the protocol, or `undefined`.
 */
export async function probeTapo(host: string, timeoutMs = 900): Promise<"TPAP" | "KLAP" | undefined> {
	try {
		const r = await postJson(`http://${host}/`, { method: "login", params: { sub_method: "discover" } }, { timeoutMs });
		if (r.status === 200) {
			try {
				const body = JSON.parse(r.body.toString("utf8")) as { error_code?: number; result?: { tpap?: unknown } };
				if (body.error_code === 0 && body.result?.tpap) return "TPAP";
			} catch {
				// not JSON: maybe KLAP
			}
		}
	} catch {
		// nothing answers on port 80: not a Tapo device, skip the second probe (keeps the scan fast)
		return undefined;
	}
	try {
		const r = await post(`http://${host}/app/handshake1`, randomBytes(16), { timeoutMs });
		if (r.status === 200 && r.body.length === 48 && sessionCookie(r.headers)) return "KLAP";
	} catch {
		// not a Tapo device
	}
	return undefined;
}

/** Probes every address of the local /24 networks (or `prefixes`) with limited concurrency. */
export async function scanSubnets(
	prefixes = localSubnets(),
	onProgress?: (done: number, total: number) => void,
): Promise<{ ip: string; protocol: "TPAP" | "KLAP" }[]> {
	const targets = prefixes.flatMap((p) => Array.from({ length: 254 }, (_, i) => `${p}.${i + 1}`));
	const found: { ip: string; protocol: "TPAP" | "KLAP" }[] = [];
	let next = 0;
	let done = 0;
	const worker = async () => {
		while (next < targets.length) {
			const ip = targets[next++];
			const protocol = await probeTapo(ip);
			if (protocol) found.push({ ip, protocol });
			onProgress?.(++done, targets.length);
		}
	};
	await Promise.all(Array.from({ length: 64 }, worker));
	return found.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
}
