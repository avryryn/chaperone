// Captures the panels of Figure 1 from the running dev server (npx vite --port 5199).
// Usage: node capture.mjs <outdir>   (playwright-core + a Chromium; CHROME overrides the path)
// Headless shots have no cursor, so a drawn pointer is injected. As in Hazel's Fig. 1, a
// panel shows the pointer on the next action and the following panel shows its result.
import { chromium } from "playwright-core";
const out = process.argv[2] ?? ".";
const exe = process.env.CHROME ?? process.env.HOME + "/Library/Caches/ms-playwright/chromium-1234/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const b = await chromium.launch({ executablePath: exe });
const p = await b.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 3 });
const url = (cells) => "http://localhost:5199/?baseline=orders.csv&cells=" + encodeURIComponent(cells.join("\n"));
const LOAD = 'df = pd.read_csv("orders.csv")';
const REV = 'revenue = df.groupby("region")["amount_usd"].sum()';
const UNITS = 'units = df.groupby("region")["quantity"].sum()';
// Figure-only chrome: a narrow notebook column, no add/delete buttons.
const FIG_CSS = `#workspace { width: auto; margin-left: 1rem; }
  #notebook-col { flex: 0 0 470px; }
  #schema-panel { flex: 0 0 330px; }
  #add-cell, .cell-delete { visibility: hidden !important; }`;

const POINTER = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="26" viewBox="0 0 12 18"><path d="M1 1 L1 15 L4.5 11.5 L7 17 L9 16 L6.6 10.6 L11 10.6 Z" fill="#000" stroke="#fff" stroke-width="1.1" stroke-linejoin="round"/></svg>`;
const drawCursor = (x, y) => p.evaluate(([x, y, svg]) => {
  const d = document.createElement("div");
  d.className = "fig-cursor";
  d.innerHTML = svg;
  Object.assign(d.style, { position: "fixed", left: x - 1 + "px", top: y - 1 + "px", zIndex: 99999, pointerEvents: "none" });
  document.body.appendChild(d);
}, [x, y, POINTER]);
const clearCursor = () => p.evaluate(() => document.querySelectorAll(".fig-cursor").forEach((e) => e.remove()));
const center = async (loc) => { const r = await loc.boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
async function shot(name, locs, pad = 6) {
  const bs = (await Promise.all(locs.map((l) => l.boundingBox()))).filter(Boolean);
  const x = Math.min(...bs.map((r) => r.x)) - pad, y = Math.min(...bs.map((r) => r.y)) - pad;
  const w = Math.max(...bs.map((r) => r.x + r.width)) + pad - x, h = Math.max(...bs.map((r) => r.y + r.height)) + pad - y;
  await p.screenshot({ path: `${out}/${name}.png`, clip: { x, y, width: w, height: h } });
}
async function open(cells, extraCss = "") {
  await p.goto(url(cells));
  await p.waitForTimeout(1200);
  await p.addStyleTag({ content: FIG_CSS + extraCss });
  await p.waitForTimeout(300);
}

// (a) The column pick is a hole: inspector + result pane evaluated around it,
// pointer on amount_usd (not yet hovered). Then (b): the hover's preview.
await open([LOAD, 'revenue = df.groupby("region")[].sum()'], " .cell:first-child .cell-result { display: none; } #schema-panel { visibility: hidden; }");
const cell2 = p.locator(".cell").nth(1);
await cell2.locator(".view-lines").click();
await p.keyboard.press("End");
for (let i = 0; i < 7; i++) await p.keyboard.press("ArrowLeft");
await p.waitForTimeout(400);
const insp = p.locator(".inspector[monaco-visible-content-widget=true]");
const row = insp.locator('.insp-row[data-col="amount_usd"] .insp-name');
const [hx, hy] = await center(row);
await drawCursor(hx + 10, hy);
await shot("a-hole", [cell2, insp, p.locator(".fig-cursor")]);
await clearCursor();
await p.mouse.move(hx + 10, hy);
await p.waitForTimeout(400);
await insp.evaluate((e) => (e.style.visibility = "hidden"));
await shot("a-preview", [cell2.locator(".result-table")], 8);

// (c) The finished script; the user points cell 1 at the next quarter's export.
// The drift shot spans banner → cell 3, so the edited path is in frame.
await open([LOAD, REV, UNITS], " .cell:first-child .cell-result { display: none; }");
const cell1 = p.locator(".cell").nth(0);
await cell1.locator(".view-lines").click();
await p.keyboard.press("End");
for (let i = 0; i < 6; i++) await p.keyboard.press("ArrowLeft"); // before .csv")
await p.keyboard.type("_q4");
await p.mouse.click(5, 880); // blur editors
await p.waitForTimeout(800);
await shot("c2-drift", [p.locator("#drift-banner"), p.locator(".cell").nth(2)]);

// (d) Show reasoning: the trace for quantity, pointer on the repair.
await p.locator(".schema-reasoning-toggle").click();
await p.waitForTimeout(400);
const qcard = p.locator(".schema-col").filter({ has: p.locator(".schema-col-name", { hasText: /^quantity$/ }) });
await qcard.scrollIntoViewIfNeeded();
// Elide the Currency..Bool rungs (Key stays: it also names "N/A") behind one ⋮ row.
await qcard.evaluate((card) => {
  const rows = [...card.querySelectorAll(".schema-attempt")];
  const elide = rows.filter((r) => /^.(Currency|Email|Date|Bool)/.test(r.textContent));
  const dots = elide[0].cloneNode(false);
  dots.innerHTML = '<span class="schema-glyph"></span><span class="schema-detname">⋮</span>';
  elide[0].before(dots);
  elide.forEach((r) => r.remove());
});
const btn = qcard.locator(".schema-attempt").filter({ hasText: /^.Int/ }).locator(".schema-coerce");
const bb = await btn.boundingBox();
await drawCursor(bb.x + bb.width - 10, bb.y + bb.height * 0.6);
await shot("c3-trace", [qcard, p.locator(".fig-cursor")], 4);
await b.close();
