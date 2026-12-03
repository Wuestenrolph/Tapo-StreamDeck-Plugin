// Renders a preview sheet of key images (docs/preview.png).
import { writeFileSync, mkdirSync } from "node:fs";
import { renderKey, renderError, kelvinToHex } from "../src/render";
const keys = [
  ["Steckdose an", renderKey({ glyph: "plug", on: true, value: "An" })],
  ["Lampe aus", renderKey({ glyph: "bulb", on: false, value: "Aus" })],
  ["Lampe an (warm)", renderKey({ glyph: "bulb", on: true, color: kelvinToHex(2700), value: "An" })],
  ["Helligkeit", renderKey({ glyph: "brightness", on: true, value: "75%", level: 75 })],
  ["Farbe", renderKey({ glyph: "color", color: "#7b5cff" })],
  ["Verbrauch", renderKey({ glyph: "bolt", on: true, value: "42,5 W" })],
  ["Temperatur", renderKey({ glyph: "thermo", color: "#ff8a4c", value: "21,5°" })],
  ["Offline", renderError("Offline")],
];
mkdirSync("docs", { recursive: true });
writeFileSync("docs/preview.html", `<html><body style="margin:0;background:#2b2b2e;font:13px Helvetica;color:#ddd;display:flex;flex-wrap:wrap;gap:18px;padding:20px;width:760px">${keys.map(([l, s]) => `<div style="text-align:center"><img src="${s}" style="width:72px;height:72px;border-radius:10px;display:block;margin-bottom:6px"><span>${l}</span></div>`).join("")}</body></html>`);
