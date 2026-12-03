import streamDeck, { type Action, action, type KeyAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

import { type DeviceSettings, type DeviceState, devices, resolveHost } from "../device-manager";
import { renderKey } from "../render";
import { signalLights } from "../signal-light";
import { type BaseSettings, shortError, TapoAction, targetOf } from "./base";

type DoorbellSettings = BaseSettings & {
	events?: "click" | "single" | "double" | "any";
	seconds?: string | number; // how long the key flashes; 0 = until pressed
	lampAction?: "none" | "red" | "on" | "toggle";
	targetHost?: string;
	targetManualHost?: string;
	targetChildId?: string;
};

type TriggerLog = { id: number; timestamp: number; event: string };

const EVENT_LABEL: Record<string, string> = {
	singleClick: "Klingel!",
	doubleClick: "2× Klingel!",
	open: "Offen!",
	close: "Zu",
	motion: "Bewegung!",
	keepOpen: "Offen!",
	rotation: "Gedreht",
};

function matches(event: string, filter: DoorbellSettings["events"]): boolean {
	switch (filter ?? "click") {
		case "single":
			return event === "singleClick";
		case "double":
			return event === "doubleClick";
		case "any":
			return event !== "lowBattery";
		default:
			return event === "singleClick" || event === "doubleClick" || event === "open" || event === "motion";
	}
}

const target = (s: DoorbellSettings): DeviceSettings => targetOf(s);

/**
 * Watches a hub button/sensor (S200B/S200D, T100, T110 …) and makes the key flash when it fires,
 * optionally switching a lamp (e.g. red) as a visual doorbell.
 */
@action({ UUID: "com.tapo-control.streamdeck.doorbell" })
export class DoorbellAction extends TapoAction<DoorbellSettings> {
	private lastId = new Map<string, number>(); // per action: newest log id seen
	private alerts = new Map<string, { until: number; label: string; blink: NodeJS.Timeout; phase: boolean }>();
	private watcher?: NodeJS.Timeout;
	private watching = false;

	protected override async display(action: Action<DoorbellSettings>, state: DeviceState): Promise<void> {
		if (!action.isKey() || this.alerts.has(action.id)) return;
		await action.setImage(renderKey({ glyph: "bell", color: "#5b5b63", value: state.name.slice(0, 9) || "Bereit" }));
	}

	override async onWillAppear(ev: WillAppearEvent<DoorbellSettings>): Promise<void> {
		await super.onWillAppear(ev);
		this.startWatching();
	}

	override onWillDisappear(ev: WillDisappearEvent<DoorbellSettings>): void {
		this.stopAlert(ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent<DoorbellSettings>): Promise<void> {
		// Pressing acknowledges the alert.
		if (this.alerts.has(ev.action.id)) {
			this.stopAlert(ev.action.id);
			if (ev.payload.settings.lampAction === "red") await signalLights.off(target(ev.payload.settings));
			await this.refresh(ev.action, ev.payload.settings);
		} else {
			await this.refresh(ev.action, ev.payload.settings);
		}
	}

	private startWatching(): void {
		if (this.watcher) return;
		const tick = async () => {
			if (!this.watching) {
				this.watching = true;
				try {
					await Promise.all([...this.actions].map((a) => this.check(a)));
				} finally {
					this.watching = false;
				}
			}
			this.watcher = [...this.actions].length ? setTimeout(tick, 1500) : undefined;
		};
		this.watcher = setTimeout(tick, 500);
	}

	private async check(action: Action<DoorbellSettings>): Promise<void> {
		const s = await action.getSettings();
		const host = resolveHost(s);
		if (!host || !s.childId || !devices.hasCredentials) return;
		let logs: TriggerLog[];
		try {
			const r = await devices.device(host).controlChild<{ logs?: TriggerLog[] }>(s.childId, "get_trigger_logs", { page_size: 5, start_id: 0 });
			logs = r.logs ?? [];
		} catch (error) {
			streamDeck.logger.debug(`Trigger-Logs nicht lesbar: ${shortError(error)}`);
			return;
		}
		const newest = logs.reduce((m, l) => Math.max(m, l.id), 0);
		const seen = this.lastId.get(action.id);
		this.lastId.set(action.id, Math.max(newest, seen ?? 0));
		if (seen === undefined) return; // first look: only remember where we are
		const fresh = logs.filter((l) => l.id > seen && matches(l.event, s.events)).sort((a, b) => a.id - b.id);
		if (!fresh.length) return;
		await this.fire(action, s, fresh[fresh.length - 1]);
	}

	private async fire(action: Action<DoorbellSettings>, s: DoorbellSettings, log: TriggerLog): Promise<void> {
		const seconds = Number(s.seconds ?? 15);
		const label = EVENT_LABEL[log.event] ?? log.event;
		streamDeck.logger.info(`Ereignis ${log.event} von ${s.childId}`);

		if (action.isKey()) this.startAlert(action, label, seconds);

		const t = target(s);
		if (resolveHost(t) && s.lampAction && s.lampAction !== "none") {
			try {
				if (s.lampAction === "red") await signalLights.on(t, { seconds: seconds > 0 ? seconds : 30 });
				else if (s.lampAction === "on") await devices.set(t, { device_on: true });
				else await devices.set(t, { device_on: !(await devices.state(t)).on });
			} catch (error) {
				streamDeck.logger.warn(`Lampe konnte nicht geschaltet werden: ${String(error)}`);
			}
		}
	}

	private startAlert(action: KeyAction<DoorbellSettings>, label: string, seconds: number): void {
		this.stopAlert(action.id);
		const until = seconds > 0 ? Date.now() + seconds * 1000 : Number.POSITIVE_INFINITY;
		const state = { until, label, phase: false, blink: undefined as unknown as NodeJS.Timeout };
		const step = () => {
			if (Date.now() > state.until) {
				this.stopAlert(action.id);
				void this.refresh(action);
				return;
			}
			state.phase = !state.phase;
			void action.setImage(renderKey({ glyph: "bell", color: state.phase ? "#e5484d" : "#ffc845", value: label }));
		};
		state.blink = setInterval(step, 500);
		this.alerts.set(action.id, state);
		step();
	}

	private stopAlert(id: string): void {
		const a = this.alerts.get(id);
		if (a) clearInterval(a.blink);
		this.alerts.delete(id);
	}
}
