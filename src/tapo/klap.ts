import { randomBytes } from "node:crypto";

import { aes128CbcDecrypt, aes128CbcEncrypt, sha1, sha256 } from "./crypto";
import { TapoError } from "./errors";
import { post, sessionCookie } from "./http";
import type { Transport } from "./transport";

/** KLAP session cipher (AES-128-CBC with a SHA-256 signature and a running sequence number). */
export class KlapCipher {
	private readonly key: Buffer;
	private readonly iv: Buffer;
	private readonly sig: Buffer;
	private seq: number;

	constructor(localSeed: Buffer, remoteSeed: Buffer, authHash: Buffer) {
		const localHash = Buffer.concat([localSeed, remoteSeed, authHash]);
		this.key = sha256(Buffer.concat([Buffer.from("lsk"), localHash])).subarray(0, 16);
		const ivHash = sha256(Buffer.concat([Buffer.from("iv"), localHash]));
		this.iv = ivHash.subarray(0, 12);
		this.seq = ivHash.readInt32BE(28);
		this.sig = sha256(Buffer.concat([Buffer.from("ldk"), localHash])).subarray(0, 28);
	}

	private ivSeq(seq: number): Buffer {
		const seqBytes = Buffer.alloc(4);
		seqBytes.writeInt32BE(seq);
		return Buffer.concat([this.iv, seqBytes]);
	}

	encrypt(data: string): { payload: Buffer; seq: number } {
		this.seq = (this.seq + 1) | 0;
		const seq = this.seq;
		const cipherBytes = aes128CbcEncrypt(this.key, this.ivSeq(seq), Buffer.from(data));
		const seqBytes = Buffer.alloc(4);
		seqBytes.writeInt32BE(seq);
		const signature = sha256(Buffer.concat([this.sig, seqBytes, cipherBytes]));
		return { payload: Buffer.concat([signature, cipherBytes]), seq };
	}

	decrypt(seq: number, body: Buffer): string {
		if (body.length < 32) throw new TapoError("PROTOCOL", "KLAP-Antwort zu kurz");
		return aes128CbcDecrypt(this.key, this.ivSeq(seq), body.subarray(32)).toString("utf8");
	}
}

export const klapAuthHash = (username: string, password: string): Buffer =>
	sha256(Buffer.concat([sha1(username), sha1(password)]));

/** KLAP v2 transport, used by plugs/bulbs with "Third-Party Compatibility" enabled and older firmware. */
export class KlapTransport implements Transport {
	readonly name = "KLAP";
	private cipher?: KlapCipher;
	private cookie?: string;

	constructor(
		private readonly baseUrl: string, // e.g. http://192.168.1.20/app
		private readonly username: string,
		private readonly password: string,
	) {}

	async login(): Promise<void> {
		const authHash = klapAuthHash(this.username, this.password);
		const localSeed = randomBytes(16);

		const r1 = await post(`${this.baseUrl}/handshake1`, localSeed);
		if (r1.status === 403) {
			throw new TapoError(
				"FORBIDDEN",
				"Gerät lehnt KLAP ab (403). In der Tapo-App unter Ich › Dienste von Drittanbietern die Drittanbieter-Kompatibilität prüfen.",
			);
		}
		if (r1.status !== 200) throw new TapoError("PROTOCOL", `KLAP handshake1 fehlgeschlagen (HTTP ${r1.status})`);
		const cookie = sessionCookie(r1.headers);
		if (!cookie) throw new TapoError("PROTOCOL", "KLAP handshake1 ohne Session-Cookie");
		if (r1.body.length < 48) throw new TapoError("PROTOCOL", "KLAP handshake1-Antwort zu kurz");

		const remoteSeed = r1.body.subarray(0, 16);
		const serverHash = r1.body.subarray(16, 48);
		if (!sha256(Buffer.concat([localSeed, remoteSeed, authHash])).equals(serverHash)) {
			throw new TapoError("CREDENTIALS", "Tapo-Login abgelehnt: E-Mail oder Passwort falsch");
		}

		const r2 = await post(`${this.baseUrl}/handshake2`, sha256(Buffer.concat([remoteSeed, localSeed, authHash])), {
			headers: { Cookie: cookie },
		});
		if (r2.status !== 200) throw new TapoError("PROTOCOL", `KLAP handshake2 fehlgeschlagen (HTTP ${r2.status})`);

		this.cookie = cookie;
		this.cipher = new KlapCipher(localSeed, remoteSeed, authHash);
	}

	async send(request: string): Promise<string> {
		if (!this.cipher || !this.cookie) throw new TapoError("SESSION_EXPIRED", "Nicht angemeldet");
		const { payload, seq } = this.cipher.encrypt(request);
		const response = await post(`${this.baseUrl}/request?seq=${seq}`, payload, { headers: { Cookie: this.cookie } });
		if (response.status === 401 || response.status === 403) throw new TapoError("SESSION_EXPIRED", "Sitzung abgelaufen");
		if (response.status !== 200) throw new TapoError("PROTOCOL", `Anfrage fehlgeschlagen (HTTP ${response.status})`);
		return this.cipher.decrypt(seq, response.body);
	}
}
