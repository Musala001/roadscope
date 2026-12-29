// Debug helper (test only): report what sits on top of a point on the inspection page.
import { chromium } from "playwright-core";
import { fixtureRoute } from "./fixtures.mjs";
const b = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 938 } });
await ctx.route("**/api/**", fixtureRoute);
const p = await ctx.newPage();
await p.goto("http://127.0.0.1:3000/app/inspections/fx?d=PH-007", { waitUntil: "networkidle" });
await p.waitForTimeout(1500);
console.log(await p.evaluate(() => {
  const t = [...document.querySelectorAll('[role=tab]')][1].getBoundingClientRect();
  const el = document.elementFromPoint(t.x + t.width / 2, t.y + t.height / 2);
  const vb = document.querySelector(".view-body").getBoundingClientRect();
  const st = document.querySelector(".frame-stage");
  const chain = []; let e = st; while (e && e !== document.body) { const cs = getComputedStyle(e); chain.push(`${e.className || e.tagName}|pos=${cs.position}|ov=${cs.overflow}|h=${Math.round(e.getBoundingClientRect().height)}|y=${Math.round(e.getBoundingClientRect().y)}`); e = e.parentElement; }
  const banners = [...document.querySelectorAll('.banner')].map(b => b.textContent.slice(0, 80));
  return { tab: [t.x, t.y], top: el.tagName, viewBody: [vb.y, vb.height], chain, banners };
}));
await b.close();
