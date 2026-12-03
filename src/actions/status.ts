import { type Action, action, type KeyDownEvent } from "@elgato/streamdeck";

import { type DeviceState, devices } from "../device-manager";
import { type KeyImage, renderKey } from "../render";
import { type BaseSettings, TapoAction } from "./base";
import { glyphFor } from "./power";

type StatusSettings = BaseSettings & {
	show?: "auto" | "power" | "temperature" | "humidity" | "state";
	press?: "refresh" | "toggle";
};

const fmt = (n: number, digits = 1) => n.toLocaleString("de-DE", { maximumFractionDigits: digits, minimumFractionDigits: 0 });

/** Shows live values: power draw (P110/P115), temperature/humidity (T310/T315, KE100), contact/motion sensors or on/off. */
@action({ UUID: "com.tapo-control.streamdeck.status" })
export class StatusAction extends TapoAction<StatusSettings> {
	protected override wantsPower(s: StatusSettings): boolean {
		return !s.childId && (s.show === undefined || s.show === "auto" || s.show === "power");
	}

	private image(state: DeviceState, s: StatusSettings): KeyImage {
		const show = s.show ?? "auto";
		if ((show === "auto" || show === "power") && state.power !== undefined) {
			return { glyph: "bolt", on: state.on !== false && state.power > 0.5, value: `${fmt(state.power)} W` };
		}
		if ((show === "auto" || show === "temperature") && state.temperature !== undefined) {
			const target = state.targetTemperature !== undefined && show === "auto" ? ` →${fmt(state.targetTemperature)}` : "";
			return { glyph: "thermo", color: "#ff8a4c", value: `${fmt(state.temperature)}°${target}` };
		}
		if ((show === "auto" || show === "humidity") && state.humidity !== undefined) {
			return { glyph: "sensor", color: "#4cc3ff", value: `${fmt(state.humidity, 0)} %` };
		}
		if (state.open !== undefined) return { glyph: "sensor", color: state.open ? "#e5484d" : "#30a46c", value: state.open ? "Offen" : "Zu" };
		if (state.detected !== undefined) return { glyph: "sensor", color: state.detected ? "#ffc845" : "#5b5b63", value: state.detected ? "Bewegung" : "Ruhe" };
		return { glyph: glyphFor(state), on: state.on, value: state.on === undefined ? state.model : state.on ? "An" : "Aus" };
	}

	protected override async display(action: Action<StatusSettings>, state: DeviceState, s: StatusSettings): Promise<void> {
		if (action.isKey()) await action.setImage(renderKey(this.image(state, s)));
	}

	override async onKeyDown(ev: KeyDownEvent<StatusSettings>): Promise<void> {
		const s = ev.payload.settings;
		if (s.press === "toggle") {
			await this.run(ev.action, s, async () => {
				const state = await devices.state(s);
				await devices.set(s, { device_on: !state.on });
			});
		} else {
			await this.refresh(ev.action, s);
		}
	}
}
