import streamDeck, {
	type Action,
	action,
	type DidReceiveSettingsEvent,
	type KeyDownEvent,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import { type DeviceSettings, type DeviceState, devices, resolveHost } from "../device-manager";
import { hexToHueSat, type KeyImage, renderKey } from "../render";
import { EVENT_LABEL, type EventFilter, eventMatches, sensorWatcher } from "../sensor-watcher";
import { type Effect, signalLights } from "../signal-light";
import { type TriggerState, webhooks } from "../webhook";
import { type BaseSettings, TapoAction } from "./base";

export type RuleSettings = BaseSettings & {
	trigger?: "webhook" | "sensor";
	triggerName?: string;
	sourceHost?: string;
	sourceManualHost?: string;
	sourceChildId?: string;
	events?: EventFilter;
	then?: "red" | "color" | "white" | "on" | "off" | "toggle" | "alarm" | "keyonly";
	color?: string;
	kelvin?: string | number;
	brightness?: string | number;
	ringtone?: string;
	duration?: string | number; // seconds a one-shot trigger stays active; 0 = until "off" or key press
	label?: string;
	blink?: "yes" | "no";
};

type Active = { label: string; timer?: NodeJS.Timeout; blink?: NodeJS.Timeout; phase: boolean };

const normName = (s: RuleSettings) => (s.triggerName ?? "").trim().toLowerCase() || "rec";

/**
 * "Wenn → Dann": when a webhook is called (DAWDeck/Cubase, Streamer.bot/Twitch, OBS, scripts …)
 * or a Tapo button/sensor fires, do something with a Tapo device and light up the key.
 * When the trigger ends (`state=off`, timeout or key press) the device returns to its previous state.
 */
@action({ UUID: "com.tapo-control.streamdeck.rule" })
export class RuleAction extends TapoAction<RuleSettings> {
	private settings = new Map<string, { action: Action<RuleSettings>; s: RuleSettings }>();
	private active = new Map<string, Active>();
	private unsub = new Map<string, () => void>();

	constructor() {
		super();
		webhooks.onTrigger((e) => {
			let count = 0;
			for (const [id, { action, s }] of this.settings) {
				if ((s.trigger ?? "webhook") !== "webhook" || normName(s) !== e.name) continue;
				count++;
				void this.handle(id, action, s, e.state);
			}
			return count;
		});
	}

	// ---- lifecycle -------------------------------------------------------------------------

	private track(action: Action<RuleSettings>, s: RuleSettings): void {
		this.settings.set(action.id, { action, s });
		webhooks.setNames([...this.settings.values()].filter((x) => (x.s.trigger ?? "webhook") === "webhook").map((x) => normName(x.s)));
		this.unsub.get(action.id)?.();
		this.unsub.delete(action.id);
		const source: DeviceSettings = { host: s.sourceHost, manualHost: s.sourceManualHost };
		const host = resolveHost(source);
		if (s.trigger === "sensor" && host && s.sourceChildId) {
			this.unsub.set(
				action.id,
				sensorWatcher.subscribe(host, s.sourceChildId, (e) => {
					if (eventMatches(e.event, s.events)) void this.handle(action.id, action, s, "pulse", EVENT_LABEL[e.event]);
				}),
			);
		}
	}

	override async onWillAppear(ev: WillAppearEvent<RuleSettings>): Promise<void> {
		this.track(ev.action, ev.payload.settings);
		await super.onWillAppear(ev);
	}

	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<RuleSettings>): Promise<void> {
		this.track(ev.action, ev.payload.settings);
		await super.onDidReceiveSettings(ev);
		await streamDeck.ui.sendToPropertyInspector({ event: "getSourceChildren", items: await devices.childItems({ host: ev.payload.settings.sourceHost, manualHost: ev.payload.settings.sourceManualHost }) });
		await streamDeck.ui.sendToPropertyInspector({ event: "webhookUrl", text: `${webhooks.url}/trigger/${encodeURIComponent(normName(ev.payload.settings))}` });
	}

	override onWillDisappear(ev: WillDisappearEvent<RuleSettings>): void {
		// Keep listening for webhooks while the key is on another page: rules should still fire.
		// Only the blinking stops, it resumes on the next display.
		const a = this.active.get(ev.action.id);
		if (a?.blink) clearInterval(a.blink);
		if (a) a.blink = undefined;
	}

	override async onSendToPlugin(ev: Parameters<TapoAction<RuleSettings>["onSendToPlugin"]>[0]): Promise<void> {
		const p = ev.payload as { event?: string } | null;
		if (p?.event === "getSourceChildren") {
			const s = await ev.action.getSettings();
			await streamDeck.ui.sendToPropertyInspector({ event: "getSourceChildren", items: await devices.childItems({ host: s.sourceHost, manualHost: s.sourceManualHost }) });
			return;
		}
		if (p?.event === "webhookUrl") {
			const s = await ev.action.getSettings();
			await streamDeck.ui.sendToPropertyInspector({
				event: "webhookUrl",
				text: webhooks.lastError ? `⚠ ${webhooks.lastError}` : `${webhooks.url}/trigger/${encodeURIComponent(normName(s))}`,
			});
			return;
		}
		await super.onSendToPlugin(ev);
	}

	// ---- trigger handling ------------------------------------------------------------------

	private effect(s: RuleSettings): Effect | undefined {
		const brightness = Number(s.brightness) > 0 ? Math.min(100, Math.round(Number(s.brightness))) : undefined;
		switch (s.then ?? "red") {
			case "red":
				return { kind: "red" };
			case "color":
				return { kind: "color", ...hexToHueSat(s.color || "#ff0000"), brightness };
			case "white":
				return { kind: "white", kelvin: Math.max(2500, Math.min(6500, Number(s.kelvin) || 4000)), brightness };
			case "on":
				return { kind: "on" };
			case "off":
				return { kind: "off" };
			case "toggle":
				return { kind: "toggle" };
			default:
				return undefined;
		}
	}

	private async handle(id: string, action: Action<RuleSettings>, s: RuleSettings, state: TriggerState, label?: string): Promise<void> {
		const isActive = this.active.has(id);
		if (state === "toggle") state = isActive ? "off" : "on";
		if (state === "off") return this.deactivate(id, action, s);
		if (state === "on" && isActive) return;
		await this.activate(id, action, s, state === "pulse", label);
	}

	private async activate(id: string, action: Action<RuleSettings>, s: RuleSettings, pulse: boolean, label?: string): Promise<void> {
		const previous = this.active.get(id);
		if (previous?.timer) clearTimeout(previous.timer);
		const a: Active = previous ?? { label: label ?? s.label?.trim() ?? "", phase: false };
		if (label) a.label = label;
		this.active.set(id, a);

		const duration = Number(s.duration ?? 10);
		if (pulse && duration > 0) a.timer = setTimeout(() => void this.deactivate(id, action, s), duration * 1000);
		this.showActive(id, action, s);

		if (previous) return; // already applied
		try {
			const then = s.then ?? "red";
			if (then === "alarm") {
				const params: Record<string, unknown> = {};
				if (s.ringtone) params.alarm_type = s.ringtone;
				if (pulse && duration > 0) params.alarm_duration = Math.round(duration);
				await devices.call(s, "play_alarm", params);
			} else {
				const effect = this.effect(s);
				if (effect && resolveHost(s)) await signalLights.apply(s, effect);
			}
		} catch (error) {
			await this.showError(action, error);
		}
	}

	private async deactivate(id: string, action: Action<RuleSettings>, s: RuleSettings): Promise<void> {
		const a = this.active.get(id);
		if (!a) return;
		clearTimeout(a.timer);
		clearInterval(a.blink);
		this.active.delete(id);
		try {
			if ((s.then ?? "red") === "alarm") await devices.call(s, "stop_alarm");
			else if (resolveHost(s)) await signalLights.restore(s);
		} catch (error) {
			await this.showError(action, error);
			return;
		}
		await this.refresh(action, s);
	}

	// ---- display ---------------------------------------------------------------------------

	private idleImage(s: RuleSettings, state?: DeviceState): KeyImage {
		const name = s.trigger === "sensor" ? "Sensor" : normName(s).toUpperCase().slice(0, 8);
		return { glyph: (s.then ?? "red") === "alarm" ? "bell" : "bulb", color: "#5b5b63", value: s.label?.trim() ? `${s.label.trim()}` : name, on: state?.on };
	}

	private showActive(id: string, action: Action<RuleSettings>, s: RuleSettings): void {
		const a = this.active.get(id);
		if (!a || !action.isKey()) return;
		const text = a.label || s.label?.trim() || (s.trigger === "sensor" ? "Signal!" : normName(s).toUpperCase().slice(0, 8));
		const glyph = (s.then ?? "red") === "alarm" ? "bell" : "bulb";
		const draw = () => {
			a.phase = !a.phase;
			void action.setImage(renderKey({ glyph, color: a.phase || s.blink === "no" ? "#e5484d" : "#7a1f22", value: text }));
		};
		clearInterval(a.blink);
		a.blink = s.blink === "no" ? undefined : setInterval(draw, 500);
		draw();
	}

	protected override async display(action: Action<RuleSettings>, state: DeviceState, s: RuleSettings): Promise<void> {
		if (this.active.has(action.id)) {
			if (!this.active.get(action.id)!.blink) this.showActive(action.id, action, s);
			return;
		}
		if (action.isKey()) await action.setImage(renderKey(this.idleImage(s, state)));
	}

	override async refresh(action: Action<RuleSettings>, settings?: RuleSettings): Promise<void> {
		const s = settings ?? (await action.getSettings());
		if (!resolveHost(s) && (s.then ?? "red") === "keyonly") {
			if (this.active.has(action.id)) this.showActive(action.id, action, s);
			else if (action.isKey()) await action.setImage(renderKey(this.idleImage(s)));
			return;
		}
		await super.refresh(action, s);
	}

	override async onKeyDown(ev: KeyDownEvent<RuleSettings>): Promise<void> {
		// Manual test / acknowledge: toggles the rule.
		await this.handle(ev.action.id, ev.action, ev.payload.settings, this.active.has(ev.action.id) ? "off" : "pulse");
	}
}
