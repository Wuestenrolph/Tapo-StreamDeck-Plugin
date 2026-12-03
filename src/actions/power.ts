import { type Action, action, type KeyDownEvent } from "@elgato/streamdeck";

import { type DeviceState, devices } from "../device-manager";
import { type Glyph, lightColor, renderKey } from "../render";
import { type BaseSettings, TapoAction } from "./base";

type PowerSettings = BaseSettings & {
	mode?: "toggle" | "on" | "off";
};

export function glyphFor(state: DeviceState): Glyph {
	if (state.kind === "bulb" || state.kind === "strip") return "bulb";
	if (state.kind === "plug") return "plug";
	return "power";
}

/** Switches any Tapo device (or power strip socket) on, off, or toggles it. */
@action({ UUID: "com.tapo-control.streamdeck.power" })
export class PowerAction extends TapoAction<PowerSettings> {
	private lastState = new Map<string, boolean | undefined>();

	protected override async display(action: Action<PowerSettings>, state: DeviceState): Promise<void> {
		this.lastState.set(action.id, state.on);
		if (!action.isKey()) return;
		const color = state.on ? (lightColor(state) ?? undefined) : undefined;
		await action.setImage(renderKey({ glyph: glyphFor(state), on: state.on, color, value: state.on === undefined ? "?" : state.on ? "An" : "Aus" }));
	}

	override async onKeyDown(ev: KeyDownEvent<PowerSettings>): Promise<void> {
		const settings = ev.payload.settings;
		await this.run(ev.action, settings, async () => {
			let on: boolean;
			if (settings.mode === "on") on = true;
			else if (settings.mode === "off") on = false;
			else {
				// Read the real state first so toggling also works after changes from the app.
				const current = (await devices.state(settings)).on ?? this.lastState.get(ev.action.id);
				on = !current;
			}
			await devices.set(settings, { device_on: on });
		});
	}
}
