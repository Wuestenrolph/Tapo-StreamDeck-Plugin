import streamDeck from "@elgato/streamdeck";

import { type ChildInfo, type DeviceInfo, TapoDevice } from "./tapo/device";
import { randomBytes } from "node:crypto";

import { type DiscoveredDevice, discoverDevices, scanSubnets } from "./tapo/discovery";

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

/** One device as the overview page shows it. */
export type InventoryDevice = {
	ip: string;
	name: string;
	model: string;
	kind: DeviceState["kind"];
	protocol?: string;
	on?: boolean;
	brightness?: number;
	power?: number;
	capabilities: string[];
	actions: string[];
	children: { id: string; name: string; model: string; kind: DeviceState["kind"]; on?: boolean; detail?: string; actions: string[] }[];
	error?: string;
};

const CAPABILITY_LABEL: Record<string, string> = {
	brightness: "Helligkeit",
	color: "Farbe",
	color_temperature: "Weißton",
	light_strip_lighting_effect: "Lichteffekte",
	light_effect: "Lichteffekte",
	segment_effect: "Segment-Effekte",
	music_rhythm: "Musik-Sync",
	energy_monitoring: "Strommessung",
	realtime_emeter: "Strommessung",
	child_device: "Untergeräte",
	control_child: "Untergeräte",
	alarm: "Sirene / Klingel",
	countdown: "Timer",
	on_off_gradually: "Sanftes Ein/Aus",
	led: "Status-LED",
	matter: "Matter",
	homekit: "HomeKit",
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
	private scanning?: Promise<number>;
	scanProgress?: { done: number; total: number };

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

	/** Adds devices found by the subnet scan to the list (UDP broadcast can be blocked by mesh/guest networks). */
	scanSubnet(): Promise<number> {
		this.scanning ??= scanSubnets(undefined, (done, total) => (this.scanProgress = { done, total })).then((found) => {
			let added = 0;
			for (const f of found) {
				if (this.discovered.some((d) => d.ip === f.ip)) continue;
				this.discovered.push({ ip: f.ip, model: "Tapo", type: "", mac: "", deviceId: "", encryption: f.protocol });
				added++;
			}
			this.discovered.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
			this.scanning = undefined;
			this.scanProgress = undefined;
			return added;
		});
		return this.scanning;
	}

	/** Adds a host typed in on the overview page (after checking it answers like a Tapo device). */
	addHost(ip: string, protocol?: string): void {
		if (this.discovered.some((d) => d.ip === ip)) return;
		this.discovered.push({ ip, model: "Tapo", type: "", mac: "", deviceId: "", encryption: protocol });
		this.discovered.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
	}

	get isScanning(): boolean {
		return !!this.scanning || !!this.discovering;
	}

	knownHosts(): string[] {
		return this.discovered.map((d) => d.ip);
	}

	/** Reads everything the overview page shows about one device. */
	async describe(host: string): Promise<InventoryDevice> {
		const base = this.discovered.find((d) => d.ip === host);
		const result: InventoryDevice = { ip: host, name: base?.model ?? "Tapo", model: base?.model ?? "Tapo", kind: kindOf(base?.type, base?.model ?? ""), capabilities: [], actions: [], children: [] };
		if (!this.hasCredentials) {
			result.error = "Zugangsdaten fehlen";
			return result;
		}
		try {
			const device = this.device(host);
			const info = await device.getDeviceInfo();
			const state = toState(info);
			this.names.set(host, `${info.nickname || info.model} (${info.model})`);
			Object.assign(result, { name: state.name, model: state.model, kind: state.kind, on: state.on, brightness: state.brightness, protocol: device.protocol });

			let components: string[] = [];
			try {
				const nego = await device.request<{ component_list?: { id: string }[] }>("component_nego");
				components = (nego.component_list ?? []).map((c) => c.id);
			} catch {
				// older firmware: fall back to what get_device_info shows
			}
			const caps = new Set<string>();
			if (state.on !== undefined) caps.add("Ein/Aus");
			for (const c of components) if (CAPABILITY_LABEL[c]) caps.add(CAPABILITY_LABEL[c]);
			if (state.brightness !== undefined) caps.add("Helligkeit");
			if (state.hue !== undefined) caps.add("Farbe");
			if (state.colorTemp !== undefined) caps.add("Weißton");
			if (state.kind === "hub") caps.add("Sirene / Klingel");
			result.capabilities = [...caps];

			if (caps.has("Strommessung")) result.power = await device.getCurrentPower().catch(() => undefined);

			const actions: string[] = [];
			if (caps.has("Ein/Aus")) actions.push("Ein / Aus");
			if (caps.has("Helligkeit")) actions.push("Helligkeit");
			if (caps.has("Farbe") || caps.has("Weißton")) actions.push("Farbe / Weißton");
			if (caps.has("Strommessung")) actions.push("Status / Messwert");
			if (caps.has("Sirene / Klingel")) actions.push("Klingel / Alarm");
			if (caps.has("Ein/Aus") || caps.has("Sirene / Klingel")) actions.push("Wenn → Dann (Ziel)");
			result.actions = actions;

			if (caps.has("Untergeräte") || state.kind === "hub" || /^P3\d\d/i.test(state.model)) {
				for (const c of await device.getChildren()) {
					const cs = toState(c);
					const childActions: string[] = [];
					let detail: string | undefined;
					if (cs.on !== undefined) childActions.push("Ein / Aus", "Wenn → Dann (Ziel)");
					if (cs.temperature !== undefined) {
						detail = `${cs.temperature} °C${cs.humidity !== undefined ? ` · ${cs.humidity} %` : ""}${cs.targetTemperature !== undefined ? ` · Soll ${cs.targetTemperature} °C` : ""}`;
						childActions.push("Status / Messwert");
					}
					if (cs.open !== undefined) detail = cs.open ? "offen" : "geschlossen";
					if (cs.detected !== undefined) detail = cs.detected ? "Bewegung" : "ruhig";
					if ((cs.kind === "sensor" && cs.temperature === undefined) || /^S200|^T1\d\d/i.test(cs.model)) childActions.push("Klingelknopf / Sensor-Signal", "Wenn → Dann (Auslöser)");
					result.children.push({ id: c.device_id, name: cs.name, model: cs.model, kind: cs.kind, on: cs.on, detail, actions: childActions });
				}
			}
		} catch (error) {
			result.error = String((error as Error)?.message ?? error);
		}
		return result;
	}

	/** A random token for the optional LAN access to the webhook server, stored in the global settings. */
	async ensureToken(): Promise<string> {
		const existing = typeof this.settings.webhookToken === "string" ? this.settings.webhookToken : "";
		if (existing.length >= 16) return existing;
		const token = randomBytes(18).toString("base64url");
		this.settings = { ...this.settings, webhookToken: token };
		await streamDeck.settings.setGlobalSettings(this.settings);
		return token;
	}

	get lanAccess(): boolean {
		return this.settings.lanAccess === "yes";
	}

	get token(): string | undefined {
		return typeof this.settings.webhookToken === "string" && this.settings.webhookToken ? this.settings.webhookToken : undefined;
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
