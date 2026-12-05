import { timingSafeEqual } from "node:crypto";

/** Pure helpers without Stream Deck dependencies, so they can be unit-tested. */

export type TriggerState = "on" | "off" | "toggle" | "pulse";

/** `state` of a webhook call: on/off/toggle/pulse, also 1/0 and true/false; anything else is pulse. */
export function parseState(raw: string | undefined | null): TriggerState {
	const s = (raw ?? "pulse").toLowerCase();
	if (s === "1" || s === "true") return "on";
	if (s === "0" || s === "false") return "off";
	return (["on", "off", "toggle", "pulse"].includes(s) ? s : "pulse") as TriggerState;
}

/** Fills `{key}` placeholders (case-insensitive); unknown ones stay as they are. */
export function fillPlaceholders(template: string, values: Record<string, string>, encode: (v: string) => string): string {
	return template.replace(/\{(\w+)\}/g, (all, key: string) => (key.toLowerCase() in values ? encode(values[key.toLowerCase()]) : all));
}

/** Escapes a value for use inside a JSON string literal. */
export const jsonEscape = (v: string): string => JSON.stringify(v).slice(1, -1);

export const isLoopback = (address: string | undefined): boolean =>
	!!address && (address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127."));

/** Constant-time token comparison; an empty expected token never matches. */
export function sameToken(given: string | undefined, expected: string | undefined): boolean {
	if (!given || !expected) return false;
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

/** Broadcast address of an IPv4 network. */
export function broadcastAddress(ip: string, netmask: string): string {
	const a = ip.split(".").map(Number);
	const m = netmask.split(".").map(Number);
	return a.map((octet, i) => (octet & m[i]) | (~m[i] & 255)).join(".");
}

/** Host header check against DNS rebinding: only localhost or a literal IP. */
export function isSafeHost(hostHeader: string | undefined): boolean {
	const host = (hostHeader ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
	return host === "localhost" || /^[\d.]+$/.test(host) || host === "::1";
}
