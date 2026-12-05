import streamDeck from "@elgato/streamdeck";

import { type DeviceSettings, devices, resolveHost } from "./device-manager";

export type Effect =
	| { kind: "red" }
	| { kind: "color"; hue: number; saturation: number; brightness?: number }
	| { kind: "white"; kelvin: number; brightness?: number }
	| { kind: "on" }
	| { kind: "off" }
	| { kind: "toggle" };

/**
 * Applies an effect to a lamp or plug and remembers how it was, so the previous state can be
 * restored later (e.g. after recording ends or after the doorbell signal times out).
 */
class SignalLights {
	private saved = new Map<string, Record<string, unknown>>();
	private timers = new Map<string, NodeJS.Timeout>();

	private key(t: DeviceSettings): string {
		return `${resolveHost(t)}|${t.childId ?? ""}`;
	}

	async apply(target: DeviceSettings, effect: Effect, seconds?: number): Promise<void> {
		const key = this.key(target);
		clearTimeout(this.timers.get(key));
		const s = await devices.state(target);
		if (!this.saved.has(key)) {
			const restore: Record<string, unknown> = { device_on: s.on ?? false };
			if (s.brightness !== undefined) restore.brightness = s.brightness;
			if (s.colorTemp) restore.color_temp = s.colorTemp;
			else if (s.hue !== undefined && s.saturation !== undefined) Object.assign(restore, { hue: s.hue, saturation: s.saturation, color_temp: 0 });
			this.saved.set(key, restore);
		}
		const isLight = s.hue !== undefined || s.colorTemp !== undefined || s.kind === "bulb" || s.kind === "strip";
		let params: Record<string, unknown>;
		switch (effect.kind) {
			case "red":
				params = { device_on: true, ...(isLight ? { hue: 0, saturation: 100, color_temp: 0 } : {}), ...(s.brightness !== undefined ? { brightness: 100 } : {}) };
				break;
			case "color":
				params = { device_on: true, hue: effect.hue, saturation: effect.saturation, color_temp: 0, ...(effect.brightness ? { brightness: effect.brightness } : {}) };
				break;
			case "white":
				params = { device_on: true, color_temp: effect.kelvin, ...(effect.brightness ? { brightness: effect.brightness } : {}) };
				break;
			case "on":
				params = { device_on: true };
				break;
			case "off":
				params = { device_on: false };
				break;
			case "toggle":
				params = { device_on: !s.on };
				break;
		}
		await devices.set(target, params);
		if (seconds && seconds > 0) this.timers.set(key, setTimeout(() => void this.restore(target), seconds * 1000));
	}

	/** Kept for the doorbell action. */
	on(target: DeviceSettings, opts: { seconds?: number } = {}): Promise<void> {
		return this.apply(target, { kind: "red" }, opts.seconds);
	}

	off(target: DeviceSettings): Promise<void> {
		return this.restore(target);
	}

	/** Restores the state the target had before the first `apply()`. */
	async restore(target: DeviceSettings): Promise<void> {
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
			if (device_on === false || !Object.keys(rest).length) await devices.set(target, { device_on });
		} catch (error) {
			streamDeck.logger.warn(`Gerät konnte nicht zurückgesetzt werden: ${String(error)}`);
		}
	}

	isActive(target: DeviceSettings): boolean {
		return this.saved.has(this.key(target));
	}
}

export const signalLights = new SignalLights();
