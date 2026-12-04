import http from "node:http";
import https from "node:https";

import { TapoError } from "./errors";

export type HttpResponse = {
	status: number;
	headers: http.IncomingHttpHeaders;
	body: Buffer;
};

export type HttpOptions = {
	headers?: Record<string, string>;
	timeoutMs?: number;
};

/**
 * Minimal HTTP(S) POST. Tapo devices use self-signed certificates on their TLS port, so
 * certificate validation is disabled for HTTPS (the TPAP layer authenticates the device itself
 * via SPAKE2+). Connections are not kept alive because devices drop idle sockets aggressively.
 */
export function post(url: string, body: Buffer | string, options: HttpOptions = {}): Promise<HttpResponse> {
	const target = new URL(url);
	const isHttps = target.protocol === "https:";
	const payload = typeof body === "string" ? Buffer.from(body) : body;

	return new Promise((resolve, reject) => {
		const request = (isHttps ? https : http).request(
			{
				method: "POST",
				hostname: target.hostname,
				port: target.port || (isHttps ? 443 : 80),
				path: target.pathname + target.search,
				headers: {
					"Content-Length": String(payload.length),
					Connection: "close",
					...options.headers,
				},
				agent: false,
				...(isHttps ? { rejectUnauthorized: false } : {}),
			},
			(response) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () =>
					resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }),
				);
				response.on("error", reject);
			},
		);

		// Hard deadline for the whole request (socket timeouts only count idle time).
		const deadline = setTimeout(() => request.destroy(new TapoError("UNREACHABLE", `Zeitüberschreitung bei ${target.host}`)), options.timeoutMs ?? 5000);
		request.on("close", () => clearTimeout(deadline));
		request.on("error", (error: NodeJS.ErrnoException) => {
			if (error instanceof TapoError) return reject(error);
			reject(new TapoError("UNREACHABLE", `Gerät ${target.host} nicht erreichbar (${error.code ?? error.message})`));
		});
		request.end(payload);
	});
}

export function postJson(url: string, json: unknown, options: HttpOptions = {}): Promise<HttpResponse> {
	return post(url, JSON.stringify(json), {
		...options,
		headers: { "Content-Type": "application/json", ...options.headers },
	});
}

/** Extracts `TP_SESSIONID=...` from Set-Cookie headers. */
export function sessionCookie(headers: http.IncomingHttpHeaders): string | undefined {
	for (const cookie of headers["set-cookie"] ?? []) {
		const match = /^(TP_SESSIONID=[^;]+)/.exec(cookie);
		if (match) return match[1];
	}
	return undefined;
}
