const ERROR_CODES: Record<number, string> = {
	[-1002]: "UNKNOWN_METHOD",
	[-1003]: "JSON_DECODE_FAIL",
	[-1008]: "PARAMS",
	[-1010]: "PUBLIC_KEY",
	[-1501]: "LOGIN",
	[9999]: "SESSION_TIMEOUT",
	[-2101]: "TPAP_AUTH_ATTEMPTS_LIMIT",
	[-2201]: "TPAP_CIPHER_SUITES_UNSUPPORTED",
	[-2202]: "TPAP_PASSCODE_TYPE_UNSUPPORTED",
	[-2203]: "TPAP_CREDENTIALS",
	[-2402]: "TPAP_SESSION_INVALID",
	[-40106]: "UNSUPPORTED_METHOD",
	[-40109]: "ONE_SECOND_REPEAT_REQUEST",
	[-40210]: "PROTOCOL_FORMAT_ERROR",
	[-40401]: "SESSION_EXPIRED",
	[-40404]: "DEVICE_BLOCKED",
};

export type TapoErrorKind =
	| "CREDENTIALS"
	| "LOCKED"
	| "SESSION_EXPIRED"
	| "FORBIDDEN"
	| "UNREACHABLE"
	| "PROTOCOL"
	| "DEVICE";

/** An error raised while talking to a Tapo device. */
export class TapoError extends Error {
	constructor(
		readonly kind: TapoErrorKind,
		message: string,
		readonly code?: number,
	) {
		super(message);
		this.name = "TapoError";
	}

	/** Whether a fresh login may fix the error. */
	get needsRelogin(): boolean {
		return this.kind === "SESSION_EXPIRED";
	}
}

/** Throws when a device `error_code` is not 0. */
export function checkErrorCode(code: number | undefined): void {
	if (code === undefined || code === 0) return;
	const name = ERROR_CODES[code] ?? `ERROR_${code}`;
	switch (name) {
		case "LOGIN":
		case "TPAP_CREDENTIALS":
			throw new TapoError("CREDENTIALS", "Tapo-Login abgelehnt: E-Mail oder Passwort falsch", code);
		case "TPAP_AUTH_ATTEMPTS_LIMIT":
		case "DEVICE_BLOCKED":
			throw new TapoError("LOCKED", "Gerät hat sich nach zu vielen Fehlversuchen gesperrt – später erneut versuchen", code);
		case "SESSION_TIMEOUT":
		case "SESSION_EXPIRED":
		case "TPAP_SESSION_INVALID":
			throw new TapoError("SESSION_EXPIRED", "Sitzung abgelaufen", code);
		default:
			throw new TapoError("DEVICE", `Gerät meldet Fehler ${name} (${code})`, code);
	}
}
