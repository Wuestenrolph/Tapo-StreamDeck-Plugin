import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, pbkdf2Sync, timingSafeEqual } from "node:crypto";

export const sha1 = (data: Buffer | string): Buffer => createHash("sha1").update(data).digest();
export const sha256 = (data: Buffer | string): Buffer => createHash("sha256").update(data).digest();
export const md5Hex = (data: Buffer | string): string => createHash("md5").update(data).digest("hex");
export const sha1Hex = (data: Buffer | string): string => createHash("sha1").update(data).digest("hex");

export const hmacSha256 = (key: Buffer, data: Buffer): Buffer => createHmac("sha256", key).update(data).digest();

export function hmacSha256Verify(key: Buffer, data: Buffer, tag: Buffer): boolean {
	const expected = hmacSha256(key, data);
	return expected.length === tag.length && timingSafeEqual(expected, tag);
}

export function hkdfSha256(ikm: Buffer, salt: Buffer | string, info: Buffer | string, length: number): Buffer {
	return Buffer.from(hkdfSync("sha256", ikm, Buffer.from(salt), Buffer.from(info), length));
}

export const pbkdf2Sha256 = (password: Buffer | string, salt: Buffer, iterations: number, length: number): Buffer =>
	pbkdf2Sync(password, salt, iterations, length, "sha256");

export function aes128CbcEncrypt(key: Buffer, iv: Buffer, data: Buffer): Buffer {
	const cipher = createCipheriv("aes-128-cbc", key, iv);
	return Buffer.concat([cipher.update(data), cipher.final()]);
}

export function aes128CbcDecrypt(key: Buffer, iv: Buffer, data: Buffer): Buffer {
	const decipher = createDecipheriv("aes-128-cbc", key, iv);
	return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** AES-128-CCM with a 12-byte nonce and a 16-byte tag. Returns ciphertext followed by the tag. */
export function aes128CcmEncrypt(key: Buffer, nonce: Buffer, data: Buffer): Buffer {
	const cipher = createCipheriv("aes-128-ccm", key, nonce, { authTagLength: 16 });
	const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
	return Buffer.concat([encrypted, cipher.getAuthTag()]);
}

export function aes128CcmDecrypt(key: Buffer, nonce: Buffer, data: Buffer): Buffer {
	if (data.length < 16) throw new Error(`Ciphertext of ${data.length} bytes is shorter than its tag`);
	const decipher = createDecipheriv("aes-128-ccm", key, nonce, { authTagLength: 16 });
	decipher.setAuthTag(data.subarray(data.length - 16));
	const decrypted = decipher.update(data.subarray(0, data.length - 16));
	decipher.final();
	return decrypted;
}

/**
 * SHA-256-crypt (`$5$`) as specified by Ulrich Drepper ("Unix crypt using SHA-256 and SHA-512").
 * Returns the full `$5$salt$hash` string; `rounds=` is only included when it differs from 5000.
 */
export function sha256Crypt(password: string, saltInput: string, rounds?: number): string {
	const ALPHABET = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
	const DEFAULT_ROUNDS = 5000;
	const customRounds = rounds !== undefined && rounds !== DEFAULT_ROUNDS;
	const r = Math.min(999_999_999, Math.max(1000, rounds ?? DEFAULT_ROUNDS));
	const salt = Buffer.from(saltInput.slice(0, 16));
	const pw = Buffer.from(password);
	const h = () => createHash("sha256");

	const digestB = h().update(pw).update(salt).update(pw).digest();
	const ctxA = h().update(pw).update(salt);
	let i: number;
	for (i = pw.length; i > 32; i -= 32) ctxA.update(digestB);
	ctxA.update(digestB.subarray(0, i));
	for (i = pw.length; i > 0; i >>= 1) ctxA.update(i & 1 ? digestB : pw);
	let digestA = ctxA.digest();

	const ctxDP = h();
	for (i = 0; i < pw.length; i++) ctxDP.update(pw);
	const dp = ctxDP.digest();
	const p = Buffer.alloc(pw.length);
	for (i = 0; i + 32 <= pw.length; i += 32) dp.copy(p, i);
	dp.copy(p, i, 0, pw.length - i);

	const ctxDS = h();
	for (i = 0; i < 16 + digestA[0]; i++) ctxDS.update(salt);
	const ds = ctxDS.digest();
	const s = Buffer.alloc(salt.length);
	ds.copy(s, 0, 0, salt.length);

	for (i = 0; i < r; i++) {
		const c = h();
		c.update(i & 1 ? p : digestA);
		if (i % 3) c.update(s);
		if (i % 7) c.update(p);
		c.update(i & 1 ? digestA : p);
		digestA = c.digest();
	}

	const groups: [number, number, number][] = [
		[0, 10, 20], [21, 1, 11], [12, 22, 2], [3, 13, 23], [24, 4, 14],
		[15, 25, 5], [6, 16, 26], [27, 7, 17], [18, 28, 8], [9, 19, 29],
	];
	let out = "";
	const push = (value: number, chars: number) => {
		for (let k = 0; k < chars; k++) out += ALPHABET[(value >> (6 * k)) & 0x3f];
	};
	for (const [a, b, c] of groups) push((digestA[a] << 16) | (digestA[b] << 8) | digestA[c], 4);
	push((digestA[31] << 8) | digestA[30], 3);

	const saltStr = salt.toString();
	return customRounds ? `$5$rounds=${r}$${saltStr}$${out}` : `$5$${saltStr}$${out}`;
}

/** Standard CRC-32 (IEEE 802.3). */
export function crc32(data: Buffer): number {
	let crc = 0xffffffff;
	for (const byte of data) {
		crc ^= byte;
		for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	return (crc ^ 0xffffffff) >>> 0;
}
