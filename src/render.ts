/** Dynamic key images as SVG data URIs (144×144). */

export type Glyph = "power" | "bulb" | "brightness" | "color" | "plug" | "thermo" | "sensor" | "bolt" | "bell" | "alert";

const OFF = "#5b5b63";
const ON = "#ffc845";
const BG = "#17171a";

const glyphs: Record<Glyph, (c: string) => string> = {
	power: (c) =>
		`<path d="M72 30v38" stroke="${c}" stroke-width="10" stroke-linecap="round"/><path d="M50 44a34 34 0 1 0 44 0" fill="none" stroke="${c}" stroke-width="10" stroke-linecap="round"/>`,
	bulb: (c) =>
		`<path d="M72 26a28 28 0 0 0-16 51c4 3 6 7 6 11v4h20v-4c0-4 2-8 6-11a28 28 0 0 0-16-51z" fill="${c}"/><rect x="60" y="96" width="24" height="6" rx="3" fill="${c}"/><rect x="63" y="105" width="18" height="6" rx="3" fill="${c}"/>`,
	brightness: (c) => {
		let rays = "";
		for (let i = 0; i < 8; i++) {
			const a = (i * Math.PI) / 4;
			const x1 = 72 + Math.cos(a) * 34, y1 = 64 + Math.sin(a) * 34;
			const x2 = 72 + Math.cos(a) * 46, y2 = 64 + Math.sin(a) * 46;
			rays += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${c}" stroke-width="8" stroke-linecap="round"/>`;
		}
		return `<circle cx="72" cy="64" r="22" fill="${c}"/>${rays}`;
	},
	color: (c) =>
		`<circle cx="72" cy="64" r="38" fill="${c}"/><circle cx="72" cy="64" r="38" fill="none" stroke="#fff" stroke-opacity=".25" stroke-width="4"/>`,
	plug: (c) =>
		`<rect x="44" y="38" width="56" height="56" rx="16" fill="${c}"/><circle cx="62" cy="66" r="6" fill="${BG}"/><circle cx="82" cy="66" r="6" fill="${BG}"/>`,
	thermo: (c) =>
		`<path d="M64 28a8 8 0 0 1 16 0v46a18 18 0 1 1-16 0z" fill="none" stroke="${c}" stroke-width="7"/><circle cx="72" cy="88" r="10" fill="${c}"/><rect x="69" y="50" width="6" height="36" fill="${c}"/>`,
	sensor: (c) =>
		`<circle cx="72" cy="64" r="10" fill="${c}"/><path d="M50 42a32 32 0 0 0 0 44M94 42a32 32 0 0 1 0 44" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round"/>`,
	bolt: (c) => `<path d="M80 22 46 72h22l-6 42 36-54H74z" fill="${c}"/>`,
	bell: (c) =>
		`<path d="M72 24c-17 0-28 13-28 30v20l-10 16h76l-10-16V54c0-17-11-30-28-30z" fill="${c}"/><path d="M60 98a12 12 0 0 0 24 0z" fill="${c}"/>`,
	alert: () =>
		`<path d="M72 26 30 102h84z" fill="#e5484d"/><rect x="68" y="50" width="8" height="30" rx="4" fill="#fff"/><circle cx="72" cy="90" r="5" fill="#fff"/>`,
};

const escape = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

export type KeyImage = {
	glyph: Glyph;
	/** Glyph color; defaults to on/off colors. */
	color?: string;
	on?: boolean;
	/** Large text below the glyph, e.g. "75%". */
	value?: string;
	/** 0–100: draws a level bar at the bottom. */
	level?: number;
};

export function renderKey(img: KeyImage): string {
	const color = img.color ?? (img.on === false ? OFF : img.on === undefined ? "#c9c9cf" : ON);
	const hasText = !!img.value;
	const scale = hasText ? 0.72 : 1;
	const offsetY = hasText ? 4 : 8;
	const glyph = `<g transform="translate(${72 - 72 * scale} ${offsetY}) scale(${scale})">${glyphs[img.glyph](color)}</g>`;
	const text = hasText
		? `<text x="72" y="${img.level !== undefined ? 116 : 124}" font-family="Helvetica, Arial, sans-serif" font-size="26" font-weight="700" fill="#fff" text-anchor="middle">${escape(img.value!)}</text>`
		: "";
	const level =
		img.level !== undefined
			? `<rect x="22" y="126" width="100" height="8" rx="4" fill="#33333a"/><rect x="22" y="126" width="${Math.max(0, Math.min(100, img.level))}" height="8" rx="4" fill="${color}"/>`
			: "";
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144"><rect width="144" height="144" fill="${BG}"/>${glyph}${text}${level}</svg>`;
	return `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
}

export const renderError = (message = "Fehler") => renderKey({ glyph: "alert", value: message });

/** HSV (hue 0–360, saturation 0–100, value 0–100) to #rrggbb. */
export function hsvToHex(h: number, s: number, v = 100): string {
	const sat = s / 100, val = v / 100;
	const k = (n: number) => (n + h / 60) % 6;
	const f = (n: number) => val - val * sat * Math.max(0, Math.min(k(n), 4 - k(n), 1));
	return "#" + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
}

/** #rrggbb to hue (0–360) and saturation (0–100). */
export function hexToHueSat(hex: string): { hue: number; saturation: number } {
	const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
	if (!m) return { hue: 0, saturation: 0 };
	const n = parseInt(m[1], 16);
	const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
	const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
	let hue = 0;
	if (d) {
		if (max === r) hue = ((g - b) / d) % 6;
		else if (max === g) hue = (b - r) / d + 2;
		else hue = (r - g) / d + 4;
		hue = Math.round(hue * 60);
		if (hue < 0) hue += 360;
	}
	return { hue, saturation: max === 0 ? 0 : Math.round((d / max) * 100) };
}

/** Approximate color of a white light at `kelvin`, for key display. */
export function kelvinToHex(kelvin: number): string {
	const t = kelvin / 100;
	const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
	const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * Math.pow(t - 60, -0.0755);
	const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
	const c = (x: number) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0");
	return `#${c(r)}${c(g)}${c(b)}`;
}

/** The color a light currently shows, for key display. */
export function lightColor(state: { hue?: number; saturation?: number; colorTemp?: number }): string | undefined {
	if (state.colorTemp) return kelvinToHex(state.colorTemp);
	if (state.hue !== undefined && state.saturation !== undefined) return hsvToHex(state.hue, state.saturation);
	return undefined;
}
