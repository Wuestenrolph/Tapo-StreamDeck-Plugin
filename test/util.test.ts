import assert from "node:assert/strict";
import { test } from "node:test";

import { broadcastAddress, fillPlaceholders, isLoopback, isSafeHost, jsonEscape, parseState, sameToken } from "../src/util";

test("parseState accepts on/off/toggle/pulse, 1/0, true/false and defaults to pulse", () => {
	assert.equal(parseState("ON"), "on");
	assert.equal(parseState("off"), "off");
	assert.equal(parseState("toggle"), "toggle");
	assert.equal(parseState("1"), "on");
	assert.equal(parseState("true"), "on");
	assert.equal(parseState("0"), "off");
	assert.equal(parseState("false"), "off");
	assert.equal(parseState("whatever"), "pulse");
	assert.equal(parseState(undefined), "pulse");
	assert.equal(parseState(null), "pulse");
});

test("fillPlaceholders replaces known keys case-insensitively and keeps unknown ones", () => {
	const values = { name: "rec", label: "ON AIR", state: "on" };
	assert.equal(fillPlaceholders("/t/{name}?l={Label}&x={unknown}", values, encodeURIComponent), "/t/rec?l=ON%20AIR&x={unknown}");
	assert.equal(fillPlaceholders("{STATE}{state}", values, (v) => v), "onon");
});

test("jsonEscape keeps a filled JSON body valid", () => {
	const body = fillPlaceholders('{"text":"{label}"}', { label: 'say "hi"\n\\' }, jsonEscape);
	assert.deepEqual(JSON.parse(body), { text: 'say "hi"\n\\' });
});

test("isLoopback recognizes IPv4, IPv6 and mapped loopback only", () => {
	for (const a of ["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"]) assert.ok(isLoopback(a), a);
	for (const a of ["192.168.1.2", "::ffff:192.168.1.2", "", undefined]) assert.ok(!isLoopback(a), String(a));
});

test("sameToken needs an exact, non-empty match", () => {
	assert.ok(sameToken("abc123", "abc123"));
	assert.ok(!sameToken("abc124", "abc123"));
	assert.ok(!sameToken("abc", "abc123"));
	assert.ok(!sameToken("", ""));
	assert.ok(!sameToken(undefined, "x"));
	assert.ok(!sameToken("x", undefined));
});

test("broadcastAddress computes the network broadcast", () => {
	assert.equal(broadcastAddress("192.168.178.40", "255.255.255.0"), "192.168.178.255");
	assert.equal(broadcastAddress("10.1.2.3", "255.255.0.0"), "10.1.255.255");
	assert.equal(broadcastAddress("172.16.5.9", "255.255.255.252"), "172.16.5.11");
});

test("isSafeHost allows localhost and IP literals only (DNS rebinding)", () => {
	for (const h of ["localhost", "localhost:8787", "127.0.0.1:8787", "192.168.1.5", "[::1]:8787"]) assert.ok(isSafeHost(h), h);
	for (const h of ["evil.example", "evil.example:8787", "127.0.0.1.nip.io", "", undefined]) assert.ok(!isSafeHost(h), String(h));
});
