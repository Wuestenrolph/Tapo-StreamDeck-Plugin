/**
 * Prover side of SPAKE2+ (RFC 9383) on P-256 with SHA-256 / HKDF-SHA256 / HMAC-SHA256,
 * as used by the Tapo TPAP login. Ported from the MIT-licensed `tapo` crate by Mihai Dinculescu.
 */
import { randomBytes } from "node:crypto";

import { p256 } from "@noble/curves/nist.js";

import { hkdfSha256, hmacSha256, hmacSha256Verify, md5Hex, pbkdf2Sha256, sha1Hex, sha256, sha256Crypt } from "./crypto";
import { TapoError } from "./errors";

const Point = p256.Point;
type P = InstanceType<typeof Point>;
const ORDER = Point.Fn.ORDER;

const M = Point.fromHex("02886e2f97ace46e55ba9dd7242579f2993b64e16ef3dcab95afd497333d8fa12f");
const N = Point.fromHex("03d8bbd6c639c62937b04d997f38c3770719c629d7014d49a24b4f98baa1292b49");

export type Proof = {
	share: Buffer;
	confirm: Buffer;
	sharedKey: Buffer;
	verifierConfirmKey: Buffer;
};

export const verifyProof = (proof: Proof, confirm: Buffer): boolean =>
	hmacSha256Verify(proof.verifierConfirmKey, proof.share, confirm);

const toBigInt = (bytes: Uint8Array): bigint => (bytes.length ? BigInt("0x" + Buffer.from(bytes).toString("hex")) : 0n);

export const scalarFromWide = (bytes: Uint8Array): bigint => toBigInt(bytes) % ORDER;

export const scalarToBytes = (s: bigint): Buffer => Buffer.from(s.toString(16).padStart(64, "0"), "hex");

const mul = (point: P, scalar: bigint): P => (scalar === 0n ? Point.ZERO : point.multiply(scalar));

const uncompressed = (point: P): Buffer => Buffer.from(point.toBytes(false));

function transcript(items: Buffer[]): Buffer {
	const parts: Buffer[] = [];
	for (const item of items) {
		const len = Buffer.alloc(8);
		len.writeBigUInt64LE(BigInt(item.length));
		parts.push(len, item);
	}
	return Buffer.concat(parts);
}

export function deriveW0W1(credential: string, salt: Buffer, iterations: number): [bigint, bigint] {
	const key = pbkdf2Sha256(credential, salt, iterations, 80);
	return [scalarFromWide(key.subarray(0, 40)), scalarFromWide(key.subarray(40))];
}

export function proveWith(
	w0: bigint,
	w1: bigint,
	x: bigint,
	context: Buffer,
	proverIdentity: Buffer,
	verifierIdentity: Buffer,
	verifierShareBytes: Buffer,
): Proof {
	const share = Point.BASE.multiply(x).add(mul(M, w0));

	let verifierShare: P;
	try {
		verifierShare = Point.fromHex(verifierShareBytes.toString("hex"));
		verifierShare.assertValidity();
		if (verifierShare.is0()) throw new Error("identity");
	} catch {
		throw new TapoError("PROTOCOL", "Gerät hat einen ungültigen SPAKE2+-Share gesendet");
	}

	const unmasked = verifierShare.subtract(mul(N, w0));
	const z = mul(unmasked, x);
	const v = mul(unmasked, w1);
	if (z.is0() || v.is0()) throw new TapoError("PROTOCOL", "Gerät hat einen unsicheren SPAKE2+-Share gesendet");

	const shareBytes = uncompressed(share);
	const verifierShareU = uncompressed(verifierShare);
	const mainKey = sha256(
		transcript([
			context,
			proverIdentity,
			verifierIdentity,
			uncompressed(M),
			uncompressed(N),
			shareBytes,
			verifierShareU,
			uncompressed(z),
			uncompressed(v),
			scalarToBytes(w0),
		]),
	);

	const confirmKeys = hkdfSha256(mainKey, Buffer.alloc(0), "ConfirmationKeys", 64);
	const sharedKey = hkdfSha256(mainKey, Buffer.alloc(0), "SharedKey", 32);

	return {
		share: shareBytes,
		confirm: hmacSha256(confirmKeys.subarray(0, 32), verifierShareU),
		sharedKey,
		verifierConfirmKey: confirmKeys.subarray(32),
	};
}

function randomScalar(): bigint {
	for (;;) {
		const s = scalarFromWide(randomBytes(48));
		if (s !== 0n) return s;
	}
}

export function prove(
	credential: string,
	salt: Buffer,
	iterations: number,
	userRandom: Buffer,
	deviceRandom: Buffer,
	deviceShare: Buffer,
): Proof {
	const [w0, w1] = deriveW0W1(credential, salt, iterations);
	const context = sha256(Buffer.concat([Buffer.from("PAKE V1"), userRandom, deviceRandom]));
	return proveWith(w0, w1, randomScalar(), context, Buffer.alloc(0), Buffer.alloc(0), deviceShare);
}

type ExtraCrypt = { type?: string; params?: { passwd_id?: number; passwd_salt?: string; passwd_rounds?: number } };

/** The string that stands in for the password, depending on the device's `extra_crypt`. */
export function credential(password: string, extraCrypt: ExtraCrypt | undefined | null, isCamera: boolean): string {
	if (!extraCrypt) {
		if (isCamera) return md5Hex(password);
		throw new TapoError("PROTOCOL", "Gerät verlangt keine Passwort-Transformation (extra_crypt) – nicht unterstützt");
	}
	const id = extraCrypt.params?.passwd_id;
	if (extraCrypt.type === "password_shadow") {
		if (id === 2) return sha1Hex(password);
		if (id === 4) return password;
		if (id === 5 && extraCrypt.params?.passwd_salt) {
			return sha256Crypt(password, extraCrypt.params.passwd_salt, extraCrypt.params.passwd_rounds);
		}
	}
	throw new TapoError("PROTOCOL", `Nicht unterstützte Passwort-Transformation: ${JSON.stringify(extraCrypt)}`);
}
