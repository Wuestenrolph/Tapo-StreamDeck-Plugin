import streamDeck from "@elgato/streamdeck";

import { type DeviceSettings, devices, resolveHost } from "./device-manager";

/** Turns a lamp (or plug) into a signal light and restores its previous state afterwards. */
class SignalLights {
	private saved = new Map<string, Record<string, unknown>>();
	private timers = new Map<string, NodeJS.Timeout>();

	private key(t: DeviceSettings): string {
		return `${resolveHost(t)}|${t.childId ?? ""}`;
	}

	/**
	 * Switches the target to the signal color. Lamps with color go red (or `color`), others just turn on.
	 * When `seconds` is given, the previous state comes back after that time.
	 */
	async on(target: DeviceSettings, opts: { hue?: number; saturation?: number; brightness?: number; seconds?: number } = {}): Promise<void> {
		const key = this.key(target);
		clearTimeout(this.timers.get(key));
		if (!this.saved.has(key)) {
			const s = await devices.state(target);
			const restore: Record<string, unknown> = { device_on: s.on ?? false };
			if (s.brightness !== undefined) restore.brightness = s.brightness;
			if (s.colorTemp) restore.color_temp = s.colorTemp;
			else if (s.hue !== undefined && s.saturation !== undefined) Object.assign(restore, { hue: s.hue, saturation: s.saturation, color_temp: 0 });
			this.saved.set(key, restore);
		}
		const s = await devices.state(target);
		const params: Record<string, unknown> = { device_on: true };
		if (s.hue !== undefined || s.kind === "bulb" || s.kind === "strip") {
			Object.assign(params, { hue: opts.hue ?? 0, saturation: opts.saturation ?? 100, color_temp: 0 });
		}
		if (s.brightness !== undefined) params.brightness = opts.brightness ?? 100;
		await devices.set(target, params);
		if (opts.seconds) this.timers.set(key, setTimeout(() => void this.off(target), opts.seconds * 1000));
	}

	/** Restores the state the target had before `on()`. */
	async off(target: DeviceSettings): Promise<void> {
		const key = this.key(target);
		clearTimeout(this.timers.get(key));
		this.timers.delete(key);
		const restore = this.saved.get(key);
		if (!restore) return;
		this.saved.delete(key);
		try {
			// Color first while on, then switch off if it was off, so the lamp keeps its old color.
			const { device_on, ...rest } = restore;
			if (Object.keys(rest).length) await devices.set(target, { ...rest, device_on: true });
			if (device_on === false) await devices.set(target, { device_on: false });
		} catch (error) {
			streamDeck.logger.warn(`Signal-Licht konnte nicht zurückgesetzt werden: ${String(error)}`);
		}
	}

	isOn(target: DeviceSettings): boolean {
		return this.saved.has(this.key(target));
	}
}

export const signalLights = new SignalLights();
