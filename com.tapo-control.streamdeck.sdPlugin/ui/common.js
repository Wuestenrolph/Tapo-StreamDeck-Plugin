// Shared property-inspector sections: Tapo account (global settings) and device selection.
(function () {
	const account = `
		<details class="tapo-account" open>
			<summary>Tapo-Konto (gilt für alle Tasten)</summary>
			<sdpi-item label="E-Mail"><sdpi-textfield setting="username" global placeholder="name@beispiel.de"></sdpi-textfield></sdpi-item>
			<sdpi-item label="Passwort"><sdpi-password setting="password" global></sdpi-password></sdpi-item>
			<sdpi-item label="Abfrage alle"><sdpi-select setting="pollSeconds" global default="10">
				<option value="5">5 Sekunden</option><option value="10">10 Sekunden</option><option value="30">30 Sekunden</option><option value="60">60 Sekunden</option>
			</sdpi-select></sdpi-item>
			<sdpi-item label="Webhook-Port"><sdpi-textfield setting="webhookPort" global placeholder="8787"></sdpi-textfield></sdpi-item>
			<sdpi-item label="Heimnetz">
				<sdpi-select setting="lanAccess" global default="no">
					<option value="no">Aus: nur dieser Rechner</option>
					<option value="yes">An: andere Geräte mit Token</option>
				</sdpi-select>
			</sdpi-item>
			<sdpi-item label="Token" class="tapo-lan"><sdpi-textfield setting="webhookToken" global placeholder="wird automatisch erzeugt"></sdpi-textfield></sdpi-item>
			<p class="tapo-note tapo-lan">Andere Geräte im Heimnetz (Handy, NAS, Home Assistant …) hängen <b>?token=…</b> an die URL oder senden den Header <b>X-Tapo-Token</b>.</p>
		</details>
		<sdpi-item label="">
			<button type="button" class="tapo-btn" id="tapo-dashboard">Übersicht öffnen</button>
			<span class="tapo-hint">Alle Geräte, Funktionen und Webhook-URLs im Browser</span>
		</sdpi-item>
		<hr>`;
	const device = `
		<sdpi-item label="Gerät">
			<sdpi-select setting="host" datasource="getDevices" hot-reload loading="Suche Geräte …" placeholder="Gerät wählen"></sdpi-select>
		</sdpi-item>
		<sdpi-item label="">
			<button type="button" class="tapo-btn" id="tapo-discover">Netzwerk durchsuchen</button>
			<span class="tapo-hint" id="tapo-discover-status"></span>
		</sdpi-item>
		<sdpi-item label="IP manuell"><sdpi-textfield setting="manualHost" placeholder="z. B. 192.168.178.40 (optional)"></sdpi-textfield></sdpi-item>
		<sdpi-item label="Dose / Sensor">
			<sdpi-select setting="childId" datasource="getChildren" hot-reload default="" loading="Lade …"></sdpi-select>
		</sdpi-item>
		<sdpi-item label="">
			<button type="button" class="tapo-btn" id="tapo-test">Verbindung testen</button>
		</sdpi-item>
		<div class="tapo-hint" id="tapo-test-result"></div>
		<hr>`;

	const style = document.createElement("style");
	style.textContent = `
		details.tapo-account summary { cursor: pointer; padding: 4px 0 6px 8px; color: #d8d8d8; font-size: 9pt; }
		.tapo-btn { background: #3d3d3d; color: #d8d8d8; border: 1px solid #5a5a5a; border-radius: 3px; padding: 3px 10px; font-size: 9pt; cursor: pointer; }
		.tapo-btn:hover { background: #4a4a4a; }
		.tapo-hint { color: #9a9a9a; font-size: 8pt; margin-left: 6px; }
		#tapo-test-result { margin: 0 12px 6px 104px; }
		#tapo-test-result.ok { color: #5fd38d; } #tapo-test-result.err { color: #ff7b7b; }
		hr { border: none; border-top: 1px solid #3a3a3a; margin: 8px 0; }
		.tapo-note { color: #9a9a9a; font-size: 8pt; margin: 6px 12px; line-height: 1.4; }`;
	document.head.appendChild(style);

	const accountSlot = document.getElementById("tapo-account");
	const deviceSlot = document.getElementById("tapo-device");
	if (accountSlot) accountSlot.outerHTML = account;
	if (deviceSlot) deviceSlot.outerHTML = device;

	const { streamDeckClient } = SDPIComponents;
	const send = (payload) => streamDeckClient.send("sendToPlugin", payload);

	document.getElementById("tapo-dashboard")?.addEventListener("click", () => send({ event: "openDashboard" }));
	document.getElementById("tapo-discover")?.addEventListener("click", () => send({ event: "discover" }));
	document.getElementById("tapo-test")?.addEventListener("click", () => {
		const el = document.getElementById("tapo-test-result");
		el.className = "tapo-hint";
		el.textContent = "Verbinde …";
		send({ event: "test" });
	});

	streamDeckClient.sendToPropertyInspector.subscribe((ev) => {
		const p = ev.payload || {};
		if (p.event === "discoverStatus") {
			document.getElementById("tapo-discover-status").textContent = p.text;
		} else if (p.event === "testResult") {
			const el = document.getElementById("tapo-test-result");
			el.className = "tapo-hint " + (p.ok ? "ok" : "err");
			el.textContent = p.text;
		}
	});

	// Collapse the account section once credentials exist; search the network on first open.
	const showLan = (s) => document.querySelectorAll(".tapo-lan").forEach((el) => (el.style.display = s.lanAccess === "yes" ? "" : "none"));
	streamDeckClient.getGlobalSettings().then((g) => {
		const s = (g && g.settings) || g || {};
		if (s.username && s.password) document.querySelector("details.tapo-account")?.removeAttribute("open");
		showLan(s);
	});
	try {
		streamDeckClient.didReceiveGlobalSettings.subscribe((ev) => showLan((ev.payload && ev.payload.settings) || {}));
	} catch (e) {
		/* keep the token field visible */
	}
	send({ event: "discover" });
})();
