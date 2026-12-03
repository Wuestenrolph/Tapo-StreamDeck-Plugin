import streamDeck from "@elgato/streamdeck";

import { AlarmAction } from "./actions/alarm";
import { DoorbellAction } from "./actions/doorbell";
import { BrightnessAction } from "./actions/brightness";
import { ColorAction } from "./actions/color";
import { PowerAction } from "./actions/power";
import { StatusAction } from "./actions/status";
import { devices } from "./device-manager";

streamDeck.logger.setLevel("info");

const actions = [new PowerAction(), new BrightnessAction(), new ColorAction(), new StatusAction(), new AlarmAction(), new DoorbellAction()];
for (const a of actions) streamDeck.actions.registerAction(a);

await streamDeck.connect();
await devices.init();

// Keep keys in sync with changes made in the Tapo app, by schedules or by other keys.
let polling = false;
const poll = async () => {
	if (!polling) {
		polling = true;
		try {
			await Promise.all(actions.map((a) => a.refreshAll()));
		} finally {
			polling = false;
		}
	}
	setTimeout(poll, devices.pollIntervalMs);
};
setTimeout(poll, devices.pollIntervalMs);
