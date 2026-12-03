/**
 * TPAP transport: SPAKE2+ login and AES-128-CCM session encryption, used by Tapo firmware from
 * late 2025 on (plugs 1.4.0+, bulbs 1.4.1+, hubs) while "Third-Party Compatibility" is off.
 * Ported from the MIT-licensed `tapo` crate by Mihai Dinculescu.
 */
import { randomBytes } from "node:crypto";

import { aes128CcmDecrypt, aes128CcmEncrypt, hkdfSha256, md5Hex } from "./crypto";
import { checkErrorCode, TapoError } from "./errors";
import { post, postJson } from "./http";
import { credential, prove, verifyProof } from "./spake2p";
import type { Transport } from "./transport";

const CIPHER_SUITE = 1;
const ENCRYPTION = "aes_128_ccm";
const MAX_ITERATIONS = 100_000;

export type TpapInfo = { tls?: number; port: number; pake?: number[]; dac?: number };

export class TpapCipher {
	private readonly key: Buffer;
	private readonly baseNonce: Buffer;
	private seq: number;

	constructor(sharedKey: Buffer, startSeq: number) {
		this.key = hkdfSha256(sharedKey, "tp-kdf-salt-aes128-key", "tp-kdf-info-aes128-key", 16);
		this.baseNonce = hkdfSha256(sharedKey, "tp-kdf-salt-aes128-iv", "tp-kdf-info-aes128-iv", 12);
		this.seq = startSeq | 0;
	}

	private nonce(seq: number): Buffer {
		const nonce = Buffer.alloc(12);
		this.baseNonce.copy(nonce, 0, 0, 8);
		nonce.writeInt32BE(seq, 8);
		return nonce;
	}

	encrypt(data: string): { payload: Buffer; seq: number } {
		const seq = this.seq;
		this.seq = (this.seq + 1) | 0;
		const seqBytes = Buffer.alloc(4);
		seqBytes.writeInt32BE(seq);
		return { payload: Buffer.concat([seqBytes, aes128CcmEncrypt(this.key, this.nonce(seq), Buffer.from(data))]), seq };
	}

	decrypt(seq: number, body: Buffer): string {
		if (body.length < 4 + 16) throw new TapoError("PROTOCOL", "TPAP-Antwort zu kurz");
		const bodySeq = body.readInt32BE(0);
		if (bodySeq !== seq) throw new TapoError("PROTOCOL", `TPAP-Antwort hat Sequenz ${bodySeq}, erwartet ${seq}`);
		return aes128CcmDecrypt(this.key, this.nonce(seq), body.subarray(4)).toString("utf8");
	}
}

/**
 * Asks the device whether it speaks TPAP. Returns its TPAP info, or `undefined` when it does not
 * (then KLAP is used).
 */
export async function discoverTpap(host: string): Promise<{ info: TpapInfo; mac?: string } | undefined> {
	const response = await postJson(`http://${host}/`, { method: "login", params: { sub_method: "discover" } });
	if (response.status !== 200) return undefined;
	let body: { error_code?: number; result?: { tpap?: TpapInfo; mac?: string } };
	try {
		body = JSON.parse(response.body.toString("utf8"));
	} catch {
		return undefined;
	}
	if (typeof body.error_code !== "number") return undefined;
	if (body.error_code === -2101) checkErrorCode(body.error_code);
	if (body.error_code !== 0) return undefined;
	const tpap = body.result?.tpap;
	if (!tpap || typeof tpap !== "object" || typeof tpap.port !== "number") return undefined;
	return { info: tpap, mac: body.result?.mac };
}

export function tpapUrl(host: string, info: TpapInfo): string {
	const scheme = info.tls === 1 ? "https" : info.tls === 0 || info.tls === undefined ? "http" : undefined;
	if (!scheme) throw new TapoError("PROTOCOL", `Nicht unterstützte TPAP-Einstellung tls=${info.tls}`);
	// A host that already names a port (manually entered "ip:port") is used as is.
	if (/:\d+$/.test(host)) return `${scheme}://${host}`;
	return `${scheme}://${host}:${info.port}`;
}

export class TpapTransport implements Transport {
	readonly name = "TPAP";
	private cipher?: TpapCipher;
	private sessionUrl?: string;

	constructor(
		private readonly url: string,
		private readonly info: TpapInfo,
		private readonly password: string,
		private readonly isCamera = false,
	) {}

	private async loginRequest<T>(subMethod: string, params: Record<string, unknown>): Promise<T> {
		const response = await postJson(`${this.url}/`, { method: "login", params: { sub_method: subMethod, ...params } });
		if (response.status !== 200) throw new TapoError("PROTOCOL", `TPAP ${subMethod} fehlgeschlagen (HTTP ${response.status})`);
		const body = JSON.parse(response.body.toString("utf8")) as { error_code: number; result?: T };
		if (subMethod === "pake_share" && body.error_code === -40401) {
			throw new TapoError("CREDENTIALS", "Tapo-Login abgelehnt: E-Mail oder Passwort falsch", body.error_code);
		}
		checkErrorCode(body.error_code);
		if (!body.result) throw new TapoError("PROTOCOL", `TPAP ${subMethod}: leere Antwort`);
		return body.result;
	}

	async login(): Promise<void> {
		const pake = this.info.pake ?? [];
		if (!(pake.includes(2) && !pake.includes(0))) {
			throw new TapoError("PROTOCOL", `Nicht unterstützter TPAP-Modus pake=${JSON.stringify(pake)} (Gerät im Einrichtungsmodus?)`);
		}

		const userRandom = randomBytes(32);
		const reg = await this.loginRequest<{
			dev_random: string;
			dev_salt: string;
			dev_share: string;
			cipher_suites: number;
			iterations: number;
			encryption: string;
			extra_crypt?: Parameters<typeof credential>[1];
		}>("pake_register", {
			username: md5Hex("admin"),
			user_random: userRandom.toString("base64"),
			cipher_suites: [CIPHER_SUITE],
			encryption: [ENCRYPTION],
			passcode_type: "userpw",
		});

		if (reg.cipher_suites !== CIPHER_SUITE || reg.encryption !== ENCRYPTION) {
			throw new TapoError("PROTOCOL", `Gerät wählte nicht unterstützte Verschlüsselung (${reg.cipher_suites}/${reg.encryption})`);
		}
		if (!Number.isInteger(reg.iterations) || reg.iterations < 1 || reg.iterations > MAX_ITERATIONS) {
			throw new TapoError("PROTOCOL", `Ungültige PBKDF2-Iterationen: ${reg.iterations}`);
		}
		const deviceRandom = Buffer.from(reg.dev_random, "base64");
		if (deviceRandom.length !== 32) throw new TapoError("PROTOCOL", "Ungültiges dev_random");

		const proof = prove(
			credential(this.password, reg.extra_crypt, this.isCamera),
			Buffer.from(reg.dev_salt, "base64"),
			reg.iterations,
			userRandom,
			deviceRandom,
			Buffer.from(reg.dev_share, "base64"),
		);

		const share = await this.loginRequest<{ dev_confirm: string; stok: string; start_seq: number }>("pake_share", {
			user_share: proof.share.toString("base64"),
			user_confirm: proof.confirm.toString("base64"),
		});

		if (!verifyProof(proof, Buffer.from(share.dev_confirm, "base64"))) {
			throw new TapoError("CREDENTIALS", "Gerät konnte das Passwort nicht bestätigen (TPAP_HASH_MISMATCH)");
		}

		this.sessionUrl = `${this.url}/stok=${share.stok}/ds`;
		this.cipher = new TpapCipher(proof.sharedKey, share.start_seq);
	}

	async send(request: string): Promise<string> {
		if (!this.cipher || !this.sessionUrl) throw new TapoError("SESSION_EXPIRED", "Nicht angemeldet");
		const { payload, seq } = this.cipher.encrypt(request);
		const response = await post(this.sessionUrl, payload, { headers: { "Content-Type": "application/octet-stream" } });
		if (response.status === 401 || response.status === 403) throw new TapoError("SESSION_EXPIRED", "Sitzung abgelaufen");
		if (response.status !== 200) throw new TapoError("PROTOCOL", `Anfrage fehlgeschlagen (HTTP ${response.status})`);
		try {
			return this.cipher.decrypt(seq, response.body);
		} catch (error) {
			// A device that forgot the session answers in plain JSON with an error code.
			try {
				const plain = JSON.parse(response.body.toString("utf8")) as { error_code?: number };
				if (plain.error_code) throw new TapoError("SESSION_EXPIRED", "Sitzung abgelaufen", plain.error_code);
			} catch (inner) {
				if (inner instanceof TapoError) throw inner;
			}
			throw error;
		}
	}
}
