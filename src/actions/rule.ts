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
	/** "Dann: URL aufrufen", in addition to the device action. */
	urlOn?: string;
	urlOff?: string;
	urlMethod?: "GET" | "POST";
	urlBody?: string;
};

/** Fills `{name}`, `{state}`, `{event}`, `{label}`, `{zeit}`, `{datum}`, `{iso}`, `{ip}` into a URL or body. */
export function fillPlaceholders(template: string, values: Record<string, string>, encode: (v: string) => string): string {
	return template.replace(/\{(\w+)\}/g, (all, key: string) => (key.toLowerCase() in values ? encode(values[key.toLowerCase()]) : all));
}

const jsonEscape = (v: string) => JSON.stringify(v).slice(1, -1);

/** Calls the rule's URL (GET or POST with body). Errors are logged, never thrown. */
export async function callRuleUrl(s: RuleSettings, which: "on" | "off", info: { event: string; label: string }): Promise<number | undefined> {
	const template = (which === "on" ? s.urlOn : s.urlOff)?.trim();
	if (!template) return undefined;
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	const values: Record<string, string> = {
		name: normName(s),
		state: which,
		event: info.event,
		label: info.label,
		zeit: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
		datum: `${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()}`,
		iso: now.toISOString(),
		ip: resolveHost(s) ?? "",
	};
	let url = fillPlaceholders(template, values, encodeURIComponent);
	if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
	const method = s.urlMethod === "POST" ? "POST" : "GET";
	const init: RequestInit = { method, signal: AbortSignal.timeout(5000) };
	if (method === "POST") {
		const raw = s.urlBody?.trim() ?? "";
		const looksJson = raw.startsWith("{") || raw.startsWith("[");
		const body = fillPlaceholders(raw, values, looksJson ? jsonEscape : (v) => v);
		init.body = body;
		init.headers = { "Content-Type": looksJson ? "application/json" : "text/plain; charset=utf-8" };
	}
	try {
		const r = await fetch(url, init);
		streamDeck.logger.info(`URL ${method} ${url} → ${r.status}`);
		return r.status;
	} catch (error) {
		streamDeck.logger.warn(`URL ${method} ${url} fehlgeschlagen: ${String((error as Error)?.message ?? error)}`);
		return 0;
	}
}

type Active = { label: string; event: string; timer?: NodeJS.Timeout; blink?: NodeJS.Timeout; phase: boolean };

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
		this.publishRules();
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

	/** Tells the overview page which rules exist and which are active. */
	private publishRules(): void {
		webhooks.setRules(
			[...this.settings.entries()].map(([id, { s }]) => ({
				name: normName(s),
				trigger: s.trigger === "sensor" ? ("sensor" as const) : ("webhook" as const),
				then: s.then ?? "red",
				label: s.label?.trim() || undefined,
				active: this.active.has(id),
			})),
		);
	}

	private webhookText(s: RuleSettings): string {
		if (webhooks.lastError) return `⚠ ${webhooks.lastError}`;
		const path = `/trigger/${encodeURIComponent(normName(s))}`;
		const lan = webhooks.lanUrls[0];
		return `${webhooks.url}${path}${lan ? `\nHeimnetz: ${lan}${path}?token=…` : ""}`;
	}

	override async onWillAppear(ev: WillAppearEvent<RuleSettings>): Promise<void> {
		this.track(ev.action, ev.payload.settings);
		await super.onWillAppear(ev);
	}

	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<RuleSettings>): Promise<void> {
		this.track(ev.action, ev.payload.settings);
		await super.onDidReceiveSettings(ev);
		await streamDeck.ui.sendToPropertyInspector({ event: "getSourceChildren", items: await devices.childItems({ host: ev.payload.settings.sourceHost, manualHost: ev.payload.settings.sourceManualHost }) });
		await streamDeck.ui.sendToPropertyInspector({ event: "webhookUrl", text: this.webhookText(ev.payload.settings) });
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
			await streamDeck.ui.sendToPropertyInspector({ event: "webhookUrl", text: this.webhookText(s) });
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
		await this.activate(id, action, s, state === "pulse", label, label ?? state);
	}

	private async activate(id: string, action: Action<RuleSettings>, s: RuleSettings, pulse: boolean, label?: string, event = "pulse"): Promise<void> {
		const previous = this.active.get(id);
		if (previous?.timer) clearTimeout(previous.timer);
		const a: Active = previous ?? { label: label ?? s.label?.trim() ?? "", event, phase: false };
		if (label) a.label = label;
		this.active.set(id, a);

		const duration = Number(s.duration ?? 10);
		if (pulse && duration > 0) a.timer = setTimeout(() => void this.deactivate(id, action, s), duration * 1000);
		this.showActive(id, action, s);

		if (previous) return; // already applied
		this.publishRules();
		void callRuleUrl(s, "on", { event, label: a.label || s.label?.trim() || "" });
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
		this.publishRules();
		void callRuleUrl(s, "off", { event: a.event, label: a.label || s.label?.trim() || "" });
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
