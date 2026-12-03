# Tapo Control – Stream Deck Plugin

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

Alle Tasten werden regelmäßig abgefragt (einstellbar 5–60 s), damit Änderungen aus der Tapo-App oder durch Zeitpläne sichtbar werden.

## Einrichtung

1. `Tapo Control.streamDeckPlugin` doppelklicken (Stream Deck 7.1 oder neuer).
2. Eine Aktion auf eine Taste ziehen.
3. Im Einstellungsbereich **E-Mail und Passwort deines Tapo-Kontos** eintragen (gilt für alle Tasten). Die Daten bleiben lokal; die Geräte prüfen damit die lokale Anmeldung.
4. **Gerät** aus der Liste wählen („Netzwerk durchsuchen“ findet Geräte per UDP-Broadcast) oder die IP manuell eintragen.
5. Bei Mehrfachsteckdosen oder Hubs unter **Dose / Sensor** das Untergerät wählen.
6. **Verbindung testen** zeigt Gerätename, Modell und verwendetes Protokoll.

Tipp: Im Router eine feste IP für die Tapo-Geräte vergeben.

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
npm test          # Krypto-Testvektoren + Ende-zu-Ende-Tests gegen simulierte TPAP/KLAP-Geräte
npm run build     # bündelt nach com.tapo-control.streamdeck.sdPlugin/bin
npm run watch     # baut bei Änderungen neu und startet das Plugin in Stream Deck neu
npm run pack      # erzeugt dist/com.tapo-control.streamdeck.streamDeckPlugin
npx streamdeck link com.tapo-control.streamdeck.sdPlugin   # Entwicklungsversion in Stream Deck einbinden
```

`npx tsx test/sim-streamdeck.ts` startet das gebaute Plugin gegen eine simulierte Stream-Deck-App und ein simuliertes Tapo-Gerät.

## Danksagung

Die TPAP- und KLAP-Implementierung ist eine TypeScript-Portierung von Teilen der Rust-Bibliothek
[tapo](https://github.com/mihai-dinculescu/tapo) von Mihai Dinculescu (MIT-Lizenz), siehe `THIRD_PARTY_NOTICES.md`.
