import streamDeck from "@elgato/streamdeck";

import { type ChildInfo, type DeviceInfo, TapoDevice } from "./tapo/device";
import { type DiscoveredDevice, discoverDevices } from "./tapo/discovery";

export type GlobalSettings = {
	username?: string;
	password?: string;
	pollSeconds?: string | number;
	[key: string]: string | number | undefined;
};

/** Settings shared by all actions. */
export type DeviceSettings = {
	host?: string; // chosen from the discovery list
	manualHost?: string; // typed in by hand, wins over `host`
	childId?: string; // socket of a power strip, or sensor/thermostat behind a hub
};

/** A device-type-independent view of what a key can show. */
export type DeviceState = {
	name: string;
	model: string;
	kind: "plug" | "bulb" | "strip" | "switch" | "hub" | "sensor" | "thermostat" | "other";
	on?: boolean;
	brightness?: number;
	hue?: number;
	saturation?: number;
	colorTemp?: number;
	power?: number;
	temperature?: number;
	humidity?: number;
	targetTemperature?: number;
	open?: boolean;
	detected?: boolean;
	lowBattery?: boolean;
	/** Hub siren/chime is currently ringing. */
	alarm?: boolean;
};

export const resolveHost = (s: DeviceSettings): string | undefined => (s.manualHost?.trim() || s.host?.trim()) || undefined;

function kindOf(type: string | undefined, model: string, category?: string): DeviceState["kind"] {
	const m = model.toUpperCase();
	if (category === "subg.trv" || m.startsWith("KE100")) return "thermostat";
	if (category?.startsWith("subg.trigger") || /^T\d{3}/.test(m)) return "sensor";
	if (/^L9\d\d/.test(m)) return "strip";
	if (type?.includes("BULB") || /^L\d{3}/.test(m)) return "bulb";
	if (type?.includes("SWITCH") || /^S\d{3}/.test(m)) return "switch";
	if (type?.includes("HUB") || /^H\d{3}/.test(m)) return "hub";
	if (type?.includes("PLUG") || /^P\d{3}/.test(m)) return "plug";
	return "other";
}

function toState(info: DeviceInfo | ChildInfo): DeviceState {
	const model = String(info.model ?? "Tapo");
	return {
		name: info.nickname || model,
		model,
		kind: kindOf(info.type as string | undefined, model, (info as ChildInfo).category),
		on: typeof info.device_on === "boolean" ? info.device_on : undefined,
		brightness: typeof info.brightness === "number" ? info.brightness : undefined,
		hue: typeof info.hue === "number" ? info.hue : undefined,
		saturation: typeof info.saturation === "number" ? info.saturation : undefined,
		colorTemp: typeof info.color_temp === "number" ? info.color_temp : undefined,
		temperature: typeof info.current_temp === "number" ? info.current_temp : undefined,
		humidity: typeof info.current_humidity === "number" ? info.current_humidity : undefined,
		targetTemperature: typeof info.target_temp === "number" ? info.target_temp : undefined,
		open: typeof info.open === "boolean" ? info.open : undefined,
		detected: typeof info.detected === "boolean" ? info.detected : undefined,
		lowBattery: info.at_low_battery === true,
		alarm: typeof info.in_alarm === "boolean" ? info.in_alarm : undefined,
	};
}

class DeviceManager {
	private settings: GlobalSettings = {};
	private devices = new Map<string, TapoDevice>();
	private discovered: DiscoveredDevice[] = [];
	private names = new Map<string, string>();
	private discovering?: Promise<DiscoveredDevice[]>;

	async init(): Promise<void> {
		this.settings = await streamDeck.settings.getGlobalSettings<GlobalSettings>();
		streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>((ev) => this.updateSettings(ev.settings));
	}

	updateSettings(settings: GlobalSettings): void {
		const changed = settings.username !== this.settings.username || settings.password !== this.settings.password;
		this.settings = settings;
		if (changed) this.devices.clear();
	}

	get pollIntervalMs(): number {
		const seconds = Number(this.settings.pollSeconds ?? 10);
		return Math.max(2, Number.isFinite(seconds) ? seconds : 10) * 1000;
	}

	get webhookPort(): number {
		const port = Number(this.settings.webhookPort ?? 8787);
		return Number.isInteger(port) && port > 0 && port < 65536 ? port : 8787;
	}

	get hasCredentials(): boolean {
		return !!this.settings.username && !!this.settings.password;
	}

	device(host: string): TapoDevice {
		if (!this.hasCredentials) throw new Error("Bitte Tapo-Zugangsdaten in den Einstellungen eintragen");
		let device = this.devices.get(host);
		if (!device) {
			device = new TapoDevice(host, String(this.settings.username).trim(), String(this.settings.password));
			this.devices.set(host, device);
		}
		return device;
	}

	async state(settings: DeviceSettings, opts: { power?: boolean } = {}): Promise<DeviceState> {
		const host = resolveHost(settings);
		if (!host) throw new Error("Kein Gerät gewählt");
		const device = this.device(host);
		if (settings.childId) {
			const child = (await device.getChildren()).find((c) => c.device_id === settings.childId);
			if (!child) throw new Error("Untergerät nicht gefunden");
			return toState(child);
		}
		const info = await device.getDeviceInfo();
		this.names.set(host, `${info.nickname || info.model} (${info.model})`);
		const state = toState(info);
		if (opts.power) state.power = await device.getCurrentPower().catch(() => undefined);
		return state;
	}

	/** Sends a raw request to the main device (not a child), e.g. play_alarm on a hub. */
	async call(settings: DeviceSettings, method: string, params?: unknown): Promise<void> {
		const host = resolveHost(settings);
		if (!host) throw new Error("Kein Gerät gewählt");
		await this.device(host).request(method, params);
	}

	async set(settings: DeviceSettings, params: Record<string, unknown>): Promise<void> {
		const host = resolveHost(settings);
		if (!host) throw new Error("Kein Gerät gewählt");
		const device = this.device(host);
		if (settings.childId) await device.controlChild(settings.childId, "set_device_info", params);
		else await device.setDeviceInfo(params);
	}

	/** Runs (or joins) a UDP discovery and remembers the result for the device list. */
	discover(): Promise<DiscoveredDevice[]> {
		this.discovering ??= discoverDevices().then((list) => {
			this.discovered = list;
			this.discovering = undefined;
			return list;
		});
		return this.discovering;
	}

	/** Fetches the nickname of each discovered device, best effort. */
	async resolveNames(): Promise<void> {
		if (!this.hasCredentials) return;
		await Promise.all(
			this.discovered
				.filter((d) => !this.names.has(d.ip))
				.map(async (d) => {
					try {
						const info = await this.device(d.ip).getDeviceInfo();
						this.names.set(d.ip, `${info.nickname || info.model} (${info.model})`);
					} catch {
						// keep the model name
					}
				}),
		);
	}

	deviceItems(currentHost?: string): { label: string; value: string }[] {
		const items = this.discovered.map((d) => ({ label: `${this.names.get(d.ip) ?? d.model} – ${d.ip}`, value: d.ip }));
		if (currentHost && !items.some((i) => i.value === currentHost)) {
			items.unshift({ label: `${this.names.get(currentHost) ?? "Gespeichert"} – ${currentHost}`, value: currentHost });
		}
		return items;
	}

	async childItems(settings: DeviceSettings): Promise<{ label: string; value: string }[]> {
		const items = [{ label: "– Hauptgerät –", value: "" }];
		const host = resolveHost(settings);
		if (!host || !this.hasCredentials) return items;
		try {
			const info = await this.device(host).getDeviceInfo();
			const kind = kindOf(info.type, info.model);
			const isParent = kind === "hub" || /^P3\d\d/i.test(info.model);
			if (!isParent) return items;
			const children = await this.device(host).getChildren();
			for (const c of children) {
				const pos = typeof c.position === "number" ? `Dose ${c.position}: ` : "";
				items.push({ label: `${pos}${c.nickname || c.model} (${c.model})`, value: c.device_id });
			}
		} catch (error) {
			streamDeck.logger.warn(`Untergeräte von ${host} nicht lesbar: ${String(error)}`);
		}
		return items;
	}
}

export const devices = new DeviceManager();
