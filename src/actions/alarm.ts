import { type Action, action, type KeyDownEvent } from "@elgato/streamdeck";

import { type DeviceState, devices } from "../device-manager";
import { renderKey } from "../render";
import { type BaseSettings, TapoAction } from "./base";

type AlarmSettings = BaseSettings & {
	ringtone?: string; // "" = hub default, otherwise e.g. "Doorbell Ring 1"
	volume?: "" | "low" | "normal" | "high" | "mute";
	duration?: string | number; // seconds; 0 = play once, -1 = until stopped
	press?: "toggle" | "play" | "stop";
};

/** Rings the siren/chime of a Tapo hub (H100, H200 …), like a doorbell. Pressing again stops it. */
@action({ UUID: "com.tapo-control.streamdeck.alarm" })
export class AlarmAction extends TapoAction<AlarmSettings> {
	private ringing = new Map<string, boolean>();

	protected override async display(action: Action<AlarmSettings>, state: DeviceState): Promise<void> {
		this.ringing.set(action.id, state.alarm === true);
		if (!action.isKey()) return;
		await action.setImage(
			renderKey({ glyph: "bell", color: state.alarm ? "#e5484d" : "#ffc845", value: state.alarm ? "Klingelt" : undefined }),
		);
	}

	private params(s: AlarmSettings): Record<string, unknown> {
		const params: Record<string, unknown> = {};
		if (s.ringtone) params.alarm_type = s.ringtone;
		if (s.volume) params.alarm_volume = s.volume;
		const duration = Number(s.duration ?? 5);
		if (duration >= 0) params.alarm_duration = Math.round(duration); // 0 = once; omitted = until stopped
		return params;
	}

	override async onKeyDown(ev: KeyDownEvent<AlarmSettings>): Promise<void> {
		const s = { ...ev.payload.settings, childId: undefined };
		await this.run(ev.action, s, async () => {
			let stop = s.press === "stop";
			if (s.press !== "play" && s.press !== "stop") stop = (await devices.state(s)).alarm === true;
			if (stop) await devices.call(s, "stop_alarm");
			else await devices.call(s, "play_alarm", this.params(s));
		});
		// Show "ringing" until it is over: refresh again shortly after a timed alarm should have ended.
		const duration = Number(s.duration ?? 5);
		if (duration > 0) setTimeout(() => void this.refresh(ev.action), (duration + 1) * 1000);
	}
}
