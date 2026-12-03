import { type Action, action, type KeyDownEvent } from "@elgato/streamdeck";

import { type DeviceState, devices } from "../device-manager";
import { hexToHueSat, kelvinToHex, renderKey } from "../render";
import { type BaseSettings, TapoAction } from "./base";

type ColorSettings = BaseSettings & {
	colorMode?: "color" | "white";
	color?: string; // #rrggbb
	kelvin?: number | string; // 2500–6500
	brightness?: number | string; // optional, 0 = keep
};

/** Sets a color or a white temperature on color bulbs and light strips. */
@action({ UUID: "com.tapo-control.streamdeck.color" })
export class ColorAction extends TapoAction<ColorSettings> {
	private target(s: ColorSettings): string {
		return s.colorMode === "white" ? kelvinToHex(Number(s.kelvin) || 4000) : s.color || "#ff8800";
	}

	protected override async display(action: Action<ColorSettings>, state: DeviceState, s: ColorSettings): Promise<void> {
		if (!action.isKey()) return;
		const label = s.colorMode === "white" ? `${Number(s.kelvin) || 4000}K` : undefined;
		await action.setImage(renderKey({ glyph: "color", color: this.target(s), value: label }));
		void state;
	}

	override async onKeyDown(ev: KeyDownEvent<ColorSettings>): Promise<void> {
		const s = ev.payload.settings;
		await this.run(ev.action, s, async () => {
			const params: Record<string, unknown> = { device_on: true };
			if (s.colorMode === "white") {
				params.color_temp = Math.max(2500, Math.min(6500, Number(s.kelvin) || 4000));
			} else {
				const { hue, saturation } = hexToHueSat(s.color || "#ff8800");
				params.hue = hue;
				params.saturation = saturation;
				params.color_temp = 0;
			}
			const brightness = Number(s.brightness);
			if (brightness > 0) params.brightness = Math.min(100, Math.round(brightness));
			await devices.set(s, params);
		});
	}
}
