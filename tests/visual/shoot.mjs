// Screenshot pages at a given width with the installed Chrome. Usage: node shoot.mjs <outdir> <width> <path...>
import { chromium } from "playwright-core";
const [out, width, ...paths] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: Number(width), height: 940 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
for (const p of paths) {
  const [url, name, full] = p.split("|");
  await page.goto(`http://127.0.0.1:3000${url}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: full === "full" });
  console.log("shot", name);
}
await browser.close();
