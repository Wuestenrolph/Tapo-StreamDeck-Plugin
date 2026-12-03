// Renders the plugin SVG icon to marketplace PNGs (256 and 512 px).
const { chromium } = require("playwright");
const fs = require("fs");
(async () => {
  const [svgPath, outBase] = process.argv.slice(2);
  const svg = fs.readFileSync(svgPath, "utf8").replace(/width="\d+" height="\d+"/, 'width="100%" height="100%"');
  const browser = await chromium.launch();
  for (const [size, suffix] of [[256, ""], [512, "@2x"]]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
    await page.screenshot({ path: `${outBase}${suffix}.png`, omitBackground: true });
  }
  await browser.close();
})();
