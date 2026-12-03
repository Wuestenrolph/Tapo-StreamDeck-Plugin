import assert from "node:assert/strict";
import { test } from "node:test";

import { crc32, sha256Crypt } from "../src/tapo/crypto";
import { decodeNickname } from "../src/tapo/device";
import { KlapCipher } from "../src/tapo/klap";
import { credential, deriveW0W1, proveWith, scalarFromWide, scalarToBytes, verifyProof } from "../src/tapo/spake2p";
import { TpapCipher } from "../src/tapo/tpap";

const hex = (s: string) => Buffer.from(s, "hex");

test("SPAKE2+ prover matches the RFC 9383 test vector", () => {
	const proof = proveWith(
		scalarFromWide(hex("bb8e1bbcf3c48f62c08db243652ae55d3e5586053fca77102994f23ad95491b3")),
		scalarFromWide(hex("7e945f34d78785b8a3ef44d0df5a1a97d6b3b460409a345ca7830387a74b1dba")),
		scalarFromWide(hex("d1232c8e8693d02368976c174e2088851b8365d0d79a9eee709c6a05a2fad539")),
		Buffer.from("SPAKE2+-P256-SHA256-HKDF-SHA256-HMAC-SHA256 Test Vectors"),
		Buffer.from("client"),
		Buffer.from("server"),
		hex(
			"04c0f65da0d11927bdf5d560c69e1d7d939a05b0e88291887d679fcadea75810fb5cc1ca7494db39e82ff2f50665255d76173e09986ab46742c798a9a68437b048",
		),
	);
	assert.equal(
		proof.share.toString("hex"),
		"04ef3bd051bf78a2234ec0df197f7828060fe9856503579bb1733009042c15c0c1de127727f418b5966afadfdd95a6e4591d171056b333dab97a79c7193e341727",
	);
	assert.equal(proof.confirm.toString("hex"), "926cc713504b9b4d76c9162ded04b5493e89109f6d89462cd33adc46fda27527");
	assert.equal(proof.sharedKey.toString("hex"), "0c5f8ccd1413423a54f6c1fb26ff01534a87f893779c6e68666d772bfd91f3e7");
	assert.ok(verifyProof(proof, hex("9747bcc4f8fe9f63defee53ac9b07876d907d55047e6ff2def2e7529089d3e68")));
	assert.ok(!verifyProof(proof, proof.confirm));
});

test("w0/w1 derivation reduces each PBKDF2 half modulo the group order", () => {
	const [w0, w1] = deriveW0W1("f3bbbd66a63d4bf1747940578ec3d0103530e21d", Buffer.from("0123456789abcdef"), 3000);
	assert.equal(scalarToBytes(w0).toString("hex"), "f01588c03f935783a7c530a83ab1ade1a3261b13005521b6946dc5c7ad259f2c");
	assert.equal(scalarToBytes(w1).toString("hex"), "de9bd4a17ba3b23e2a26fbf5ae94010c68f5e0e34388fe6ec227fcb45bd0b42e");
	assert.equal(
		scalarToBytes(scalarFromWide(hex("ff".repeat(40)))).toString("hex"),
		"fffffffe00000001431905529c0166cd22159165b6faae70f756a571fc632550",
	);
});

test("password transforms", () => {
	assert.equal(credential("hunter2", null, true), "2ab96390c7dbe3439de74d0c9b0b1767");
	assert.equal(
		credential("hunter2", { type: "password_shadow", params: { passwd_id: 2 } }, false),
		"f3bbbd66a63d4bf1747940578ec3d0103530e21d",
	);
	assert.equal(credential("hunter2", { type: "password_shadow", params: { passwd_id: 4 } }, false), "hunter2");
	assert.equal(
		credential(
			"hunter2",
			{ type: "password_shadow", params: { passwd_id: 5, passwd_rounds: 5000, passwd_salt: "SanLv2iJ5eS/8F85" } },
			true,
		),
		"$5$SanLv2iJ5eS/8F85$bpyBLtYAtKvh8tnNopK6r.tH3KYe39JLToe4minczu6",
	);
	assert.throws(() => credential("x", null, false));
});

test("SHA-256-crypt matches the specification vectors", () => {
	assert.equal(sha256Crypt("Hello world!", "saltstring"), "$5$saltstring$5B8vYYiY.CVt1RlTTf8KbXBH3hsxY/GNooZaBBGWEc5");
	assert.equal(
		sha256Crypt("Hello world!", "saltstringsaltstring", 10000),
		"$5$rounds=10000$saltstringsaltst$3xv.VbSHBb41AL9AvLeujZkZRBAwqFMz2.opqey6IcA",
	);
	assert.equal(
		sha256Crypt("a very much longer text to encrypt.  This one even stretches over morethan one line.", "anotherlongsaltstring", 1400),
		"$5$rounds=1400$anotherlongsalts$Rx.j8H.h8HjEDGomFU8bDkXm3XIUnzyxf12oP84Bnq1",
	);
});

test("TPAP cipher matches the known answer and round-trips", () => {
	const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
	const { payload, seq } = new TpapCipher(key, 0x01020304).encrypt('{"method":"get_device_info"}');
	assert.equal(seq, 0x01020304);
	assert.equal(
		payload.toString("hex"),
		"01020304c0331c1c36a5df4ce0c68e5a27b2667ebf842dc994a3fd24b9e860a60fab76d4b66b9b669d95cca10c012f13",
	);
	const c = new TpapCipher(key, 42);
	const e = c.encrypt("hello");
	assert.equal(c.decrypt(e.seq, e.payload), "hello");
	assert.throws(() => c.decrypt(e.seq + 1, e.payload));
});

test("KLAP cipher round-trips", () => {
	const c = new KlapCipher(Buffer.alloc(16, 1), Buffer.alloc(16, 2), Buffer.alloc(32, 3));
	const { payload, seq } = c.encrypt('{"method":"get_device_info"}');
	assert.equal(c.decrypt(seq, payload), '{"method":"get_device_info"}');
});

test("CRC-32 and nickname decoding", () => {
	assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
	assert.equal(decodeNickname(Buffer.from("Wohnzimmer Lampe").toString("base64")), "Wohnzimmer Lampe");
	assert.equal(decodeNickname("Wohnzimmer"), "Wohnzimmer");
});
