import streamDeck from "@elgato/streamdeck";

import { AlarmAction } from "./actions/alarm";
import { DoorbellAction } from "./actions/doorbell";
import { RuleAction } from "./actions/rule";
import { BrightnessAction } from "./actions/brightness";
import { ColorAction } from "./actions/color";
import { PowerAction } from "./actions/power";
import { StatusAction } from "./actions/status";
import { devices } from "./device-manager";
import { webhooks } from "./webhook";

streamDeck.logger.setLevel("info");

const actions = [new PowerAction(), new BrightnessAction(), new ColorAction(), new StatusAction(), new AlarmAction(), new DoorbellAction(), new RuleAction()];
for (const a of actions) streamDeck.actions.registerAction(a);

await streamDeck.connect();
await devices.init();
const startServer = async () => {
	// Home network access needs a token; create one the first time it is switched on.
	const token = devices.lanAccess ? await devices.ensureToken() : devices.token;
	webhooks.start({ port: devices.webhookPort, lan: devices.lanAccess, token });
};
await startServer();
streamDeck.settings.onDidReceiveGlobalSettings(() => void startServer());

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
