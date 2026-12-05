// Generates the static SVG icons for the manifest (action list + default key images).
import { writeFileSync } from "node:fs";
const dir = process.argv[2];
const W = "#ffffff";
const glyph = {
  power: (c) => `<path d="M72 30v38" stroke="${c}" stroke-width="10" stroke-linecap="round" fill="none"/><path d="M50 44a34 34 0 1 0 44 0" fill="none" stroke="${c}" stroke-width="10" stroke-linecap="round"/>`,
  brightness: (c) => { let r=""; for (let i=0;i<8;i++){const a=i*Math.PI/4; r+=`<line x1="${(72+Math.cos(a)*34).toFixed(1)}" y1="${(72+Math.sin(a)*34).toFixed(1)}" x2="${(72+Math.cos(a)*46).toFixed(1)}" y2="${(72+Math.sin(a)*46).toFixed(1)}" stroke="${c}" stroke-width="8" stroke-linecap="round"/>`;} return `<circle cx="72" cy="72" r="22" fill="${c}"/>${r}`; },
  color: (c) => `<circle cx="72" cy="72" r="40" fill="none" stroke="${c}" stroke-width="9"/><circle cx="72" cy="50" r="9" fill="${c}"/><circle cx="52" cy="82" r="9" fill="${c}"/><circle cx="92" cy="82" r="9" fill="${c}"/>`,
  alarm: (c) => `<path d="M72 26c-17 0-28 13-28 30v20l-10 16h76l-10-16V56c0-17-11-30-28-30z" fill="${c}"/><path d="M60 100a12 12 0 0 0 24 0z" fill="${c}"/>`,
  doorbell: (c) => `<circle cx="72" cy="72" r="40" fill="none" stroke="${c}" stroke-width="9"/><circle cx="72" cy="72" r="18" fill="${c}"/>`,
  rule: (c) => `<path d="M30 52h46l-12-12M30 52h46l-12 12" fill="none" stroke="${c}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="98" cy="88" r="18" fill="${c}"/><path d="M42 88h30" stroke="${c}" stroke-width="8" stroke-linecap="round"/>`,
  status: (c) => `<path d="M80 26 46 76h22l-6 42 36-54H74z" fill="${c}"/>`,
  plugin: (c) => `<path d="M72 30v38" stroke="${c}" stroke-width="10" stroke-linecap="round" fill="none"/><path d="M50 44a34 34 0 1 0 44 0" fill="none" stroke="${c}" stroke-width="10" stroke-linecap="round"/>`,
};
const svg = (size, body, bg) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144">${bg ? `<rect width="144" height="144" fill="${bg}"/>` : ""}${body}</svg>`;
for (const name of ["power", "brightness", "color", "status", "alarm", "doorbell", "rule"]) {
  writeFileSync(`${dir}/actions/${name}.svg`, svg(20, glyph[name](W)));            // action list icon (monochrome white, transparent)
  writeFileSync(`${dir}/actions/${name}-key.svg`, svg(72, glyph[name]("#ffc845"), "#17171a")); // default key image
}
writeFileSync(`${dir}/plugin/category.svg`, svg(28, glyph.plugin(W)));
writeFileSync(`${dir}/plugin/marketplace.svg`, svg(256, glyph.plugin("#ffc845"), "#17171a"));
