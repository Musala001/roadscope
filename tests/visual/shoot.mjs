// Screenshot real pages (no fixtures) with the installed Chrome.
// Usage: node shoot.mjs <outdir> <width> [cookiejar] "<url>|<name>|<full?>|<action?>" ...
import fs from "node:fs";
import { chromium } from "playwright-core";
const [out, width, jar, ...paths] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const mobile = Number(width) < 700;
const ctx = await browser.newContext({ viewport: { width: Number(width), height: mobile ? 844 : 938 }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
if (jar && jar !== "-" && fs.existsSync(jar)) {
  const cookies = fs.readFileSync(jar, "utf8").split("\n").filter((l) => l.includes("rs_ws")).map((l) => {
    const f = l.split("\t"); return { name: f[5], value: f[6].trim(), domain: "127.0.0.1", path: "/", httpOnly: true };
  });
  await ctx.addCookies(cookies);
}
const page = await ctx.newPage();
for (const p of paths) {
  const [url, name, full, action] = p.split("|");
  await page.goto(`http://127.0.0.1:3000${url}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  if (action) { for (const a of action.split(";")) { const [kind, arg] = a.split(":"); if (kind === "click") await page.getByText(arg, { exact: true }).first().click(); if (kind === "tab") await page.getByRole("tab", { name: arg }).click(); if (kind === "wait") await page.waitForTimeout(Number(arg)); } await page.waitForTimeout(1200); }
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: full === "full" });
  console.log("shot", name);
}
await browser.close();
