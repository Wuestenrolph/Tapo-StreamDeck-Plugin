import streamDeck, {
	type Action,
	type DidReceiveSettingsEvent,
	type SendToPluginEvent,
	SingletonAction,
	type WillAppearEvent,
} from "@elgato/streamdeck";
import type { JsonObject, JsonValue } from "@elgato/utils";

import { type DeviceSettings, type DeviceState, devices, resolveHost } from "../device-manager";
import { renderError } from "../render";
import { TapoError } from "../tapo/errors";
import { webhooks } from "../webhook";

export type BaseSettings = DeviceSettings & JsonObject;

/** The second device some actions switch (e.g. the lamp a doorbell or recording signal turns red). */
export const targetOf = (s: JsonObject): DeviceSettings => ({
	host: typeof s.targetHost === "string" ? s.targetHost : undefined,
	manualHost: typeof s.targetManualHost === "string" ? s.targetManualHost : undefined,
	childId: typeof s.targetChildId === "string" && s.targetChildId ? s.targetChildId : undefined,
});

/** Short text for the key when something goes wrong; details go to the log. */
export function shortError(error: unknown): string {
	if (error instanceof TapoError) {
		switch (error.kind) {
			case "CREDENTIALS":
				return "Login?";
			case "LOCKED":
				return "Gesperrt";
			case "UNREACHABLE":
				return "Offline";
			case "FORBIDDEN":
				return "403";
			default:
				return "Fehler";
		}
	}
	const message = String((error as Error)?.message ?? error);
	if (message.includes("Zugangsdaten")) return "Login?";
	if (message.includes("Kein Gerät")) return "Setup";
	return "Fehler";
}

/** Common behavior: polling, error display and the property inspector data sources. */
export abstract class TapoAction<S extends BaseSettings> extends SingletonAction<S> {
	/** Whether the state should include the current power draw. */
	protected wantsPower(_settings: S): boolean {
		return false;
	}

	protected abstract display(action: Action<S>, state: DeviceState, settings: S): Promise<void>;

	protected async showError(action: Action<S>, error: unknown): Promise<void> {
		const text = shortError(error);
		streamDeck.logger.warn(`[${this.manifestId}] ${(error as Error)?.stack ?? String(error)}`);
		if (action.isKey()) await action.setImage(renderError(text));
		else if (action.isDial()) await action.setFeedback({ title: "Tapo", value: text, indicator: { value: 0 } });
	}

	async refresh(action: Action<S>, settings?: S): Promise<void> {
		const s = settings ?? (await action.getSettings());
		if (!resolveHost(s)) {
			await this.showError(action, new Error("Kein Gerät gewählt"));
			return;
		}
		try {
			const state = await devices.state(s, { power: this.wantsPower(s) });
			await this.display(action, state, s);
		} catch (error) {
			await this.showError(action, error);
		}
	}

	async refreshAll(): Promise<void> {
		await Promise.all([...this.actions].map((a) => this.refresh(a)));
	}

	/** Runs a command, then shows the new state (or the error). */
	protected async run(action: Action<S>, settings: S, command: () => Promise<void>): Promise<void> {
		try {
			await command();
			await this.refresh(action, settings);
		} catch (error) {
			await this.showError(action, error);
			if (action.isKey() || action.isDial()) await action.showAlert();
		}
	}

	override async onWillAppear(ev: WillAppearEvent<S>): Promise<void> {
		await this.refresh(ev.action, ev.payload.settings);
	}

	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<S>): Promise<void> {
		await this.refresh(ev.action, ev.payload.settings);
		// The chosen device may have changed: offer its sockets/sensors.
		await streamDeck.ui.sendToPropertyInspector({ event: "getChildren", items: await devices.childItems(ev.payload.settings) });
		if (ev.payload.settings.targetHost || ev.payload.settings.targetManualHost) {
			await streamDeck.ui.sendToPropertyInspector({ event: "getTargetChildren", items: await devices.childItems(targetOf(ev.payload.settings)) });
		}
	}

	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, S>): Promise<void> {
		const payload = ev.payload as { event?: string } | null;
		const settings = await ev.action.getSettings();
		switch (payload?.event) {
			case "getDevices":
				await streamDeck.ui.sendToPropertyInspector({ event: "getDevices", items: devices.deviceItems(settings.host) });
				break;
			case "discover": {
				await streamDeck.ui.sendToPropertyInspector({ event: "discoverStatus", text: "Suche läuft …" });
				const found = await devices.discover();
				await streamDeck.ui.sendToPropertyInspector({ event: "getDevices", items: devices.deviceItems(settings.host) });
				await devices.resolveNames();
				await streamDeck.ui.sendToPropertyInspector({ event: "getDevices", items: devices.deviceItems(settings.host) });
				await streamDeck.ui.sendToPropertyInspector({
					event: "discoverStatus",
					text: found.length ? `${found.length} Tapo-Gerät(e) gefunden` : "Keine Geräte gefunden – IP manuell eintragen",
				});
				break;
			}
			case "openDashboard":
				await streamDeck.system.openUrl(webhooks.url);
				break;
			case "getChildren":
				await streamDeck.ui.sendToPropertyInspector({ event: "getChildren", items: await devices.childItems(settings) });
				break;
			case "getTargetChildren":
				await streamDeck.ui.sendToPropertyInspector({ event: "getTargetChildren", items: await devices.childItems(targetOf(settings)) });
				break;
			case "test": {
				try {
					const state = await devices.state(settings);
					const host = resolveHost(settings)!;
					await streamDeck.ui.sendToPropertyInspector({
						event: "testResult",
						ok: true,
						text: `Verbunden mit „${state.name}“ (${state.model}) über ${devices.device(host).protocol}`,
					});
				} catch (error) {
					await streamDeck.ui.sendToPropertyInspector({
						event: "testResult",
						ok: false,
						text: String((error as Error)?.message ?? error),
					});
				}
				break;
			}
		}
	}
}
