import {
	type Action,
	action,
	type DialDownEvent,
	type DialRotateEvent,
	type KeyDownEvent,
	type TouchTapEvent,
	type WillAppearEvent,
} from "@elgato/streamdeck";

import { type DeviceState, devices } from "../device-manager";
import { lightColor, renderKey } from "../render";
import { type BaseSettings, TapoAction } from "./base";

type BrightnessSettings = BaseSettings & {
	mode?: "set" | "up" | "down";
	value?: number | string; // target for "set"
	step?: number | string; // step for up/down and per dial tick
};

const clamp = (v: number) => Math.max(1, Math.min(100, Math.round(v)));
const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) && v !== "" ? Number(v) : fallback);

/** Sets or steps brightness of bulbs, light strips and dimmer switches. Works on keys and dials. */
@action({ UUID: "com.tapo-control.streamdeck.brightness" })
export class BrightnessAction extends TapoAction<BrightnessSettings> {
	private cache = new Map<string, DeviceState>();
	private pending = new Map<string, { target: number; timer: NodeJS.Timeout }>();

	override async onWillAppear(ev: WillAppearEvent<BrightnessSettings>): Promise<void> {
		if (ev.action.isDial()) {
			await ev.action.setFeedbackLayout("$B1");
			await ev.action.setTriggerDescription({ rotate: "Helligkeit", push: "Ein/Aus", touch: "Ein/Aus" });
		}
		await super.onWillAppear(ev);
	}

	protected override async display(action: Action<BrightnessSettings>, state: DeviceState, settings: BrightnessSettings): Promise<void> {
		this.cache.set(action.id, state);
		const level = state.brightness ?? 0;
		const color = state.on ? (lightColor(state) ?? "#ffc845") : "#5b5b63";
		if (action.isDial()) {
			await action.setFeedback({
				title: state.name,
				value: state.on ? `${level}%` : "Aus",
				indicator: { value: state.on ? level : 0, bar_fill_c: color },
			});
		} else if (action.isKey()) {
			const mode = settings.mode ?? "set";
			const label = mode === "set" ? `${clamp(num(settings.value, 50))}%` : mode === "up" ? `+${num(settings.step, 10)}` : `−${num(settings.step, 10)}`;
			await action.setImage(
				renderKey({ glyph: "brightness", on: state.on, color, value: state.on ? `${level}%` : label, level: state.on ? level : 0 }),
			);
		}
	}

	override async onKeyDown(ev: KeyDownEvent<BrightnessSettings>): Promise<void> {
		const s = ev.payload.settings;
		await this.run(ev.action, s, async () => {
			const mode = s.mode ?? "set";
			if (mode === "set") {
				await devices.set(s, { device_on: true, brightness: clamp(num(s.value, 50)) });
				return;
			}
			const state = await devices.state(s);
			const step = num(s.step, 10) * (mode === "up" ? 1 : -1);
			const base = state.on ? (state.brightness ?? 50) : mode === "up" ? 0 : (state.brightness ?? 50);
			await devices.set(s, { device_on: true, brightness: clamp(base + step) });
		});
	}

	override async onDialRotate(ev: DialRotateEvent<BrightnessSettings>): Promise<void> {
		const s = ev.payload.settings;
		const id = ev.action.id;
		const cached = this.cache.get(id);
		const step = num(s.step, 5);
		const current = this.pending.get(id)?.target ?? (cached?.on ? (cached.brightness ?? 50) : 0);
		const target = clamp(current + ev.payload.ticks * step);

		// Show the new value right away, send it once the dial rests (avoids flooding the device).
		await ev.action.setFeedback({ value: `${target}%`, indicator: { value: target } });
		clearTimeout(this.pending.get(id)?.timer);
		const timer = setTimeout(() => {
			this.pending.delete(id);
			void this.run(ev.action, s, () => devices.set(s, { device_on: true, brightness: target }));
		}, 250);
		this.pending.set(id, { target, timer });
	}

	private async toggle(action: Action<BrightnessSettings>, s: BrightnessSettings): Promise<void> {
		await this.run(action, s, async () => {
			const state = await devices.state(s);
			await devices.set(s, { device_on: !state.on });
		});
	}

	override async onDialDown(ev: DialDownEvent<BrightnessSettings>): Promise<void> {
		await this.toggle(ev.action, ev.payload.settings);
	}

	override async onTouchTap(ev: TouchTapEvent<BrightnessSettings>): Promise<void> {
		await this.toggle(ev.action, ev.payload.settings);
	}
}
