import { checkErrorCode, TapoError } from "./errors";
import { KlapTransport } from "./klap";
import { discoverTpap, TpapTransport, tpapUrl } from "./tpap";
import type { Transport } from "./transport";

export type DeviceInfo = {
	device_id: string;
	model: string;
	type: string; // SMART.TAPOPLUG, SMART.TAPOBULB, SMART.TAPOSWITCH, SMART.TAPOHUB, ...
	nickname: string; // already base64-decoded
	device_on?: boolean;
	brightness?: number;
	hue?: number;
	saturation?: number;
	color_temp?: number;
	[key: string]: unknown;
};

export type ChildInfo = {
	device_id: string;
	model: string;
	type?: string;
	category?: string;
	nickname: string;
	device_on?: boolean;
	brightness?: number;
	position?: number;
	// hub sensors / thermostats
	current_temp?: number;
	current_humidity?: number;
	target_temp?: number;
	temp_unit?: string;
	open?: boolean;
	detected?: boolean;
	at_low_battery?: boolean;
	[key: string]: unknown;
};

const TERMINAL_UUID = "00-00-00-00-00-00";

export function decodeNickname(value: unknown): string {
	if (typeof value !== "string" || !value) return "";
	try {
		const decoded = Buffer.from(value, "base64").toString("utf8");
		// Only accept the decoded form if it round-trips (i.e. the field really was base64).
		return Buffer.from(decoded, "utf8").toString("base64") === value ? decoded : value;
	} catch {
		return value;
	}
}

/** A connection to one Tapo device (plug, bulb, light strip, switch, power strip or hub). */
export class TapoDevice {
	private transport?: Transport;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		readonly host: string,
		private readonly username: string,
		private readonly password: string,
	) {}

	get protocol(): string | undefined {
		return this.transport?.name;
	}

	/** Detects TPAP vs. KLAP and logs in. */
	private async connect(): Promise<Transport> {
		const tpap = await discoverTpap(this.host).catch((error) => {
			if (error instanceof TapoError && (error.kind === "UNREACHABLE" || error.kind === "LOCKED")) throw error;
			return undefined;
		});

		const transport: Transport = tpap
			? new TpapTransport(tpapUrl(this.host, tpap.info), tpap.info, this.password)
			: new KlapTransport(`http://${this.host}/app`, this.username, this.password);

		await transport.login();
		this.transport = transport;
		return transport;
	}

	/** Runs `fn` after all previously queued requests have finished. */
	private serialize<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.catch(() => undefined);
		return run;
	}

	private async rawRequest<T>(body: Record<string, unknown>): Promise<T> {
		let relogged = false;
		for (;;) {
			const transport = this.transport ?? (await this.connect());
			try {
				const responseText = await transport.send(JSON.stringify(body));
				const response = JSON.parse(responseText) as { error_code: number; result?: T };
				checkErrorCode(response.error_code);
				return response.result as T;
			} catch (error) {
				if (!relogged && error instanceof TapoError && (error.needsRelogin || error.kind === "PROTOCOL")) {
					this.transport = undefined;
					relogged = true;
					continue;
				}
				if (error instanceof TapoError && error.kind === "UNREACHABLE") this.transport = undefined;
				throw error;
			}
		}
	}

	request<T = Record<string, unknown>>(method: string, params?: unknown): Promise<T> {
		return this.serialize(() =>
			this.rawRequest<T>({
				method,
				...(params === undefined ? {} : { params }),
				requestTimeMils: Date.now(),
				terminalUUID: TERMINAL_UUID,
			}),
		);
	}

	async getDeviceInfo(): Promise<DeviceInfo> {
		const info = await this.request<DeviceInfo>("get_device_info");
		return { ...info, nickname: decodeNickname(info.nickname) };
	}

	setDeviceInfo(params: Record<string, unknown>): Promise<unknown> {
		return this.request("set_device_info", params);
	}

	/** Children of a power strip (P300/P304M/P306) or hub (H100/H200). */
	async getChildren(): Promise<ChildInfo[]> {
		const children: ChildInfo[] = [];
		for (let start = 0; start < 200; ) {
			const page = await this.request<{ child_device_list?: ChildInfo[]; sum?: number }>("get_child_device_list", {
				start_index: start,
			});
			const list = page.child_device_list ?? [];
			children.push(...list.map((c) => ({ ...c, nickname: decodeNickname(c.nickname) })));
			start += list.length;
			if (!list.length || start >= (page.sum ?? 0)) break;
		}
		return children;
	}

	/** Sends a request to a child device through its parent (power strip socket, hub sensor, thermostat ...). */
	async controlChild<T = Record<string, unknown>>(childId: string, method: string, params?: unknown): Promise<T> {
		const result = await this.request<{
			responseData?: { result?: { responses?: { method: string; error_code: number; result?: T }[] } };
		}>("control_child", {
			device_id: childId,
			requestData: {
				method: "multipleRequest",
				params: { requests: [{ method, ...(params === undefined ? {} : { params }) }] },
			},
		});
		const response = result.responseData?.result?.responses?.[0];
		if (!response) throw new TapoError("PROTOCOL", "Leere Antwort vom Untergerät");
		checkErrorCode(response.error_code);
		return response.result as T;
	}

	/** Current power draw in watts (P110/P115/P110M/KP125M ...). */
	async getCurrentPower(): Promise<number | undefined> {
		try {
			const r = await this.request<{ current_power?: number }>("get_current_power");
			if (typeof r.current_power === "number") return r.current_power;
		} catch (error) {
			if (!(error instanceof TapoError) || error.kind !== "DEVICE") throw error;
		}
		const usage = await this.request<{ current_power?: number }>("get_energy_usage");
		return typeof usage.current_power === "number" ? usage.current_power / 1000 : undefined;
	}
}
