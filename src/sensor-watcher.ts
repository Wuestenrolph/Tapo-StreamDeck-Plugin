import streamDeck from "@elgato/streamdeck";

import { devices } from "./device-manager";

export type SensorEvent = { host: string; childId: string; event: string; id: number };
type Listener = (e: SensorEvent) => void;

/**
 * Polls the trigger logs of hub children (S200B/S200D buttons, T100 motion, T110 contact …)
 * and reports new events. Every (hub, child) pair is polled once, however many keys watch it.
 */
class SensorWatcher {
	private subs = new Map<string, Set<Listener>>();
	private lastId = new Map<string, number>();
	private timer?: NodeJS.Timeout;
	private busy = false;

	subscribe(host: string, childId: string, listener: Listener): () => void {
		const key = `${host}|${childId}`;
		if (!this.subs.has(key)) this.subs.set(key, new Set());
		this.subs.get(key)!.add(listener);
		this.timer ??= setTimeout(() => void this.tick(), 300);
		return () => {
			const set = this.subs.get(key);
			set?.delete(listener);
			if (set && !set.size) {
				this.subs.delete(key);
				this.lastId.delete(key);
			}
		};
	}

	private async tick(): Promise<void> {
		if (!this.busy) {
			this.busy = true;
			try {
				await Promise.all([...this.subs.keys()].map((key) => this.poll(key)));
			} finally {
				this.busy = false;
			}
		}
		this.timer = this.subs.size ? setTimeout(() => void this.tick(), 1500) : undefined;
	}

	private async poll(key: string): Promise<void> {
		const [host, childId] = key.split("|");
		if (!devices.hasCredentials) return;
		let logs: { id: number; event: string }[];
		try {
			const r = await devices.device(host).controlChild<{ logs?: { id: number; event: string }[] }>(childId, "get_trigger_logs", {
				page_size: 5,
				start_id: 0,
			});
			logs = r.logs ?? [];
		} catch (error) {
			streamDeck.logger.debug(`Trigger-Logs von ${childId} nicht lesbar: ${String(error)}`);
			return;
		}
		const newest = logs.reduce((m, l) => Math.max(m, l.id), 0);
		const seen = this.lastId.get(key);
		this.lastId.set(key, Math.max(newest, seen ?? 0));
		if (seen === undefined) return; // first look: only remember where we are
		for (const log of logs.filter((l) => l.id > seen).sort((a, b) => a.id - b.id)) {
			for (const listener of this.subs.get(key) ?? []) listener({ host, childId, event: log.event, id: log.id });
		}
	}
}

export const sensorWatcher = new SensorWatcher();

export const EVENT_LABEL: Record<string, string> = {
	singleClick: "Klingel!",
	doubleClick: "2× Klingel!",
	open: "Offen!",
	close: "Zu",
	motion: "Bewegung!",
	keepOpen: "Offen!",
	rotation: "Gedreht",
};

export type EventFilter = "click" | "single" | "double" | "any";

export function eventMatches(event: string, filter: EventFilter | undefined): boolean {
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
