# Tapo Control – Stream Deck Plugin

[![CI](https://github.com/Wuestenrolph/Tapo-StreamDeck-Plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/Wuestenrolph/Tapo-StreamDeck-Plugin/actions/workflows/ci.yml)

Steuert TP-Link Tapo Geräte **lokal** (ohne Cloud) vom Elgato Stream Deck aus.

![Tastenvorschau](docs/preview.png)

## Aktionen

| Aktion | Was sie tut | Geräte |
|---|---|---|
| **Ein / Aus** | Umschalten, nur ein, nur aus. Zeigt den Zustand (bei Lampen in der aktuellen Farbe). | Steckdosen (P100/P105/P110/P115/P125…), Lampen (L5xx/L6xx), LED-Strips (L9xx), Schalter (S500/S505), einzelne Dosen von Mehrfachsteckdosen (P300/P304M/P306) |
| **Helligkeit** | Auf Wert setzen, heller, dunkler. Auf dem Stream Deck + per Drehregler (Drücken = ein/aus). | Lampen, LED-Strips, Dimmer (S500D) |
| **Farbe / Weißton** | Farbe per Farbwähler oder Weißton 2500–6500 K, optional mit Helligkeit. | Farblampen (L530/L535/L630), LED-Strips |
| **Status / Messwert** | Live-Anzeige: Watt (P110/P115), Temperatur/Luftfeuchte (T310/T315), Ist/Soll-Temperatur (KE100), Tür offen/zu (T110), Bewegung (T100) oder Ein/Aus. | Energiemess-Steckdosen, Hub-Sensoren (über H100/H200) |
| **Klingel / Alarm** | Lässt den Hub klingeln: 20 Töne (u. a. 10 Türklingeln), Lautstärke, Dauer (einmal bis Dauerton). Erneut drücken stoppt; die Taste wird rot, solange es klingelt. | Hubs (H100, H200 …) |
| **Klingelknopf / Sensor-Signal** | Taste blinkt rot, wenn ein Tapo-Knopf gedrückt wird (Klick/Doppelklick) oder ein Sensor auslöst (Tür auf, Bewegung). Optional leuchtet eine Lampe rot und geht danach in ihren alten Zustand zurück. Reaktionszeit ca. 1–2 s. | S200B/S200D, T100, T110 am Hub; beliebige Lampe/Steckdose als Signal |
| **Wenn → Dann** | Tapo-„IFTTT“: **Wenn** eine Webhook-URL aufgerufen wird oder ein Tapo-Knopf/Sensor auslöst, **dann** Lampe rot/Farbe/Weißton/an/aus/umschalten, Hub klingeln lassen oder nur die Taste leuchten lassen. Beim Ende kommt der alte Zustand zurück. | alle |

Alle Tasten werden regelmäßig abgefragt (einstellbar 5–60 s), damit Änderungen aus der Tapo-App oder durch Zeitpläne sichtbar werden.

## Einrichtung

1. `Tapo Control.streamDeckPlugin` doppelklicken (Stream Deck 7.1 oder neuer).
2. Eine Aktion auf eine Taste ziehen.
3. Im Einstellungsbereich **E-Mail und Passwort deines Tapo-Kontos** eintragen (gilt für alle Tasten). Die Daten bleiben lokal; die Geräte prüfen damit die lokale Anmeldung.
4. **Gerät** aus der Liste wählen („Netzwerk durchsuchen“ findet Geräte per UDP-Broadcast) oder die IP manuell eintragen.
5. Bei Mehrfachsteckdosen oder Hubs unter **Dose / Sensor** das Untergerät wählen.
6. **Verbindung testen** zeigt Gerätename, Modell und verwendetes Protokoll.

Tipp: Im Router eine feste IP für die Tapo-Geräte vergeben.

## Geräte-Übersicht

**Übersicht öffnen** (in jeder Taste) öffnet `http://127.0.0.1:8787/` im Browser:

- **Netzwerk scannen** sucht per UDP-Broadcast und prüft danach jede Adresse der lokalen /24-Netze (findet Geräte auch, wenn Mesh- oder Gastnetze den Broadcast schlucken; dauert ein paar Sekunden). Einzelne IPs lassen sich von Hand hinzufügen.
- Pro Gerät: Name, Modell, IP, Protokoll (TPAP/KLAP), Zustand, Verbrauch, was es kann (aus `component_nego`), welche Tasten dazu passen, Untergeräte am Hub oder der Mehrfachsteckdose mit Messwerten.
- Testknöpfe: Ein, Aus, Umschalten, Helligkeit, Hub klingeln lassen.
- Alle Wenn → Dann-Regeln mit ihren Webhook-URLs zum Kopieren und Testknöpfen (on/off/pulse).

![Übersicht](docs/overview.png)

## Webhooks (Wenn → Dann)

Das Plugin startet einen lokalen Server (`127.0.0.1`, Port 8787, im Einstellungsbereich änderbar). Jede **Wenn → Dann**-Taste hat einen Namen, z. B. `rec`:

| URL | Wirkung |
|---|---|
| `http://127.0.0.1:8787/trigger/rec?state=on` | aktivieren (bleibt an) |
| `http://127.0.0.1:8787/trigger/rec?state=off` | beenden, Gerät bekommt den alten Zustand zurück |
| `http://127.0.0.1:8787/trigger/rec?state=pulse` | für die eingestellte Dauer aktivieren |
| `http://127.0.0.1:8787/trigger/rec?state=toggle` | umschalten |

GET und POST gehen beide; `state=1/0` geht auch. Mehrere Tasten können denselben Namen haben. `http://127.0.0.1:8787/` zeigt alle Regeln in der Übersicht.

Beispiele:
- **Twitch über Streamer.bot:** Sub-Action *Network › Fetch URL* mit `http://127.0.0.1:8787/trigger/follow?state=pulse`.
- **OBS (Advanced Scene Switcher):** Makro-Aktion *HTTP* bei Aufnahme-Start/Stopp.
- **Skript/Terminal:** `curl "http://127.0.0.1:8787/trigger/rec?state=on"`

### Dann auch: URL aufrufen

Jede Regel kann zusätzlich zur Tapo-Aktion eine URL aufrufen, getrennt für Start und Ende, per GET oder POST mit Body (JSON wird erkannt). Platzhalter: `{name}`, `{state}` (on/off), `{event}` (z. B. Klick, pulse), `{label}`, `{zeit}`, `{datum}`, `{iso}`, `{ip}`. Damit lassen sich Home Assistant, ntfy, Discord, OBS, Streamer.bot oder andere Regeln anstoßen.

### Heimnetz-Zugang (optional)

Standardmäßig ist der Server nur auf diesem Rechner erreichbar. Mit **Heimnetz: An** lauscht er im ganzen LAN; Anfragen von anderen Geräten brauchen dann `?token=…` oder den Header `X-Tapo-Token` (der Token wird beim Einschalten erzeugt und steht in den Einstellungen). Die Übersichts-API (`/api/…`) nimmt nur Anfragen der Übersichtsseite an, damit fremde Webseiten im Browser keine Geräte schalten können.

## Protokolle

Tapo-Geräte nutzen je nach Firmware unterschiedliche lokale Anmeldungen. Das Plugin erkennt automatisch, welche:

- **TPAP** (Firmware ab ca. Okt. 2025: Steckdosen ab 1.4.0, Lampen ab 1.4.1–1.4.3, Hubs): Anmeldung per SPAKE2+ (RFC 9383, P-256), Verschlüsselung AES-128-CCM. Funktioniert mit **ausgeschalteter** „Drittanbieter-Kompatibilität“ – die sicherere Einstellung.
- **KLAP** (ältere Firmware oder mit eingeschalteter „Drittanbieter-Kompatibilität“ in der Tapo-App unter *Ich › Dienste von Drittanbietern*).

Nicht unterstützt: sehr alte Firmware mit dem früheren „securePassthrough“-Verfahren, Kameras, Geräte im Einrichtungsmodus.

### Fehleranzeigen auf der Taste

| Anzeige | Bedeutung |
|---|---|
| `Login?` | E-Mail/Passwort falsch oder fehlen |
| `Offline` | Gerät unter der IP nicht erreichbar |
| `403` | Gerät lehnt KLAP ab – Firmware/Drittanbieter-Einstellung prüfen |
| `Gesperrt` | Zu viele Fehlversuche, Gerät sperrt kurzzeitig |
| `Setup` | Kein Gerät gewählt |

Details stehen im Plugin-Log (`com.tapo-control.streamdeck.sdPlugin/logs`).

## Entwicklung

```bash
npm install
npm run typecheck # TypeScript-Prüfung
npm test          # Unit-Tests: Krypto-Testvektoren, Protokolle, Erkennung, Hilfsfunktionen
npm run test:sim  # baut das Plugin und lässt es gegen eine simulierte Stream-Deck-App und simulierte Tapo-Geräte laufen
npm run ci        # alles zusammen, wie in der CI
npm run build     # bündelt nach com.tapo-control.streamdeck.sdPlugin/bin
npm run watch     # baut bei Änderungen neu und startet das Plugin in Stream Deck neu
npm run pack      # erzeugt dist/com.tapo-control.streamdeck.streamDeckPlugin
npx streamdeck link com.tapo-control.streamdeck.sdPlugin   # Entwicklungsversion in Stream Deck einbinden
```

### CI/CD

- **CI** (`.github/workflows/ci.yml`) läuft bei jedem Push auf `main` und jedem Pull Request: Versionsabgleich, Typprüfung, Unit-Tests (Linux, Windows, macOS), Simulationen, `streamdeck validate` und ein fertiges `.streamDeckPlugin` als Download-Artefakt.
- **Release** (`.github/workflows/release.yml`): Version in `package.json` und `manifest.json` erhöhen (`0.6.0` bzw. `0.6.0.0`) und mergen. Dann auf GitHub ein Release mit dem Tag `v0.6.0` veröffentlichen (oder `git tag v0.6.0 && git push origin v0.6.0`). Die Pipeline prüft alles erneut und hängt die installierbare Plugin-Datei an das Release.
- Dependabot schlägt monatlich Updates vor (TypeScript 7 ist ausgenommen, es bricht den Build).

## Danksagung

Die TPAP- und KLAP-Implementierung ist eine TypeScript-Portierung von Teilen der Rust-Bibliothek
[tapo](https://github.com/mihai-dinculescu/tapo) von Mihai Dinculescu (MIT-Lizenz), siehe `THIRD_PARTY_NOTICES.md`.
