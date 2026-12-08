// Checks that package.json, manifest.json and (optionally) a release tag agree.
// Usage: node scripts/check-version.mjs [v0.5.0]
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8")).version;
const manifest = JSON.parse(readFileSync("com.tapo-control.streamdeck.sdPlugin/manifest.json", "utf8")).Version;
const tag = process.argv[2]?.replace(/^refs\/tags\//, "");
const errors = [];
if (`${pkg}.0` !== manifest) errors.push(`package.json ${pkg} passt nicht zu manifest.json ${manifest} (erwartet ${pkg}.0)`);
if (tag && tag.replace(/^v/, "") !== pkg) errors.push(`Tag ${tag} passt nicht zu Version v${pkg}`);
if (errors.length) {
	for (const e of errors) console.error(`✗ ${e}`);
	process.exit(1);
}
console.log(`✓ Version ${pkg} (manifest ${manifest})${tag ? `, Tag ${tag}` : ""}`);
