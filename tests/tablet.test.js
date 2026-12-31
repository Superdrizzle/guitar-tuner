// Tablet layout, left-rail wiring and cabinet images (static checks:
// every rail target exists, cab images ship, tablet CSS is full-width).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const www = path.join(__dirname, "..", "app/src/main/assets/www");
const html = fs.readFileSync(path.join(www, "index.html"), "utf8");
const css = fs.readFileSync(path.join(www, "style.css"), "utf8");
const app = fs.readFileSync(path.join(www, "app.js"), "utf8");

test("every left-rail icon targets an existing panel", () => {
  const targets = [...html.matchAll(/data-rail="([^"]+)"/g)].map(m => m[1]);
  assert.deepStrictEqual(targets,
    ["pedals", "tunerCard", "metroCard", "inputCard", "recorderCard", "videoCard", "looperCard", "cabs"]);
  for (const t of targets) {
    if (t === "pedals" || t === "cabs") continue;
    assert.ok(html.includes(`id="${t}"`), "missing panel #" + t);
  }
  assert.ok(html.includes('id="pedalCard"') && html.includes('id="cabPage"'));
  // Rail handler covers home, cabs and drawers, syncs aria-pressed.
  assert.match(app, /function railGo/);
  assert.match(app, /aria-pressed/);
  assert.match(app, /setRailActive\("pedals"\)/);
});

test("cabinet cards show real cab images that ship in assets", () => {
  const imgs = [...html.matchAll(/class="cabImg" src="cabs\/(\w+)\.jpg"/g)].map(m => m[1]);
  assert.deepStrictEqual(imgs, ["twin", "ac30", "greenback", "champ", "slant",
    "orange412", "tweed410", "britstack", "recto412", "evh412",
    "friedman412", "hiwatt412", "deluxe112", "bogner212", "metalstack", "bass810"]);
  for (const name of imgs) {
    const f = path.join(www, "cabs", name + ".jpg");
    assert.ok(fs.existsSync(f) && fs.statSync(f).size > 10000, name + ".jpg");
  }
});

test("tablet layout is full width, not a narrow phone column", () => {
  const tablet = css.slice(css.indexOf("@media (min-width:700px)"));
  assert.match(tablet, /body\{max-width:none;width:100%/);
  assert.match(tablet, /#pedalGrid\{display:grid;grid-template-columns:repeat\(auto-fit/);
  assert.match(tablet, /body\.rail-open section\.card\.rail-show/);
  assert.match(tablet, /body\.cabs #cabPage\{display:block\}/);
});
