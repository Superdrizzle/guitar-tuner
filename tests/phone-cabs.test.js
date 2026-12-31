// Phone cabinet selection: obvious Cabs button, back button, sync.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const www = path.join(__dirname, "..", "app/src/main/assets/www");
const html = fs.readFileSync(path.join(www, "index.html"), "utf8");
const css = fs.readFileSync(path.join(www, "style.css"), "utf8");
const app = fs.readFileSync(path.join(www, "app.js"), "utf8");

test("phone has an obvious Cabs button + current cab label in Pedals", () => {
  assert.match(html, /id="phoneCabsBtn"[^>]*aria-controls="cabPage"[^>]*>🔊 Cabs</);
  assert.match(html, /id="currentCabLabel"/);
  assert.match(html, /id="cabsBackBtn"[^>]*>← Back to pedals</);
  assert.strictEqual([...html.matchAll(/class="cabCard"/g)].length, 15);
});

test("phone CSS hides cab page until opened, hides phone button on tablet", () => {
  const phone = css.slice(css.indexOf("@media (max-width:699px)"),
    css.indexOf("/* Tablet layout"));
  assert.match(phone, /#cabPage\{display:none\}/);
  assert.match(phone, /body\.cabs #cabPage\{display:block\}/);
  assert.match(phone, /body\.cabs section\.card:not\(#cabPage\)\{display:none\}/);
  const tablet = css.slice(css.indexOf("@media (min-width:700px)"));
  assert.match(tablet, /#phoneCabsBtn,#currentCabLabel\{display:none\}/);
  assert.match(tablet, /body\.cabs #cabPage\{display:block\}/);
});

test("cab open/close + preset sync wiring", () => {
  assert.match(app, /phoneCabsBtn\.addEventListener\("click",function\(\)\{setCabsOpen\(true\)/);
  assert.match(app, /cabsBackBtn\.addEventListener\("click",function\(\)\{setCabsOpen\(false\)/);
  assert.match(app, /function syncCabUI\(\)/);
  // aria-pressed + label synced from the single helper; preset load uses it.
  assert.match(app, /c\.setAttribute\("aria-pressed",on\?"true":"false"\)/);
  assert.ok((app.match(/syncCabUI\(\);/g) || []).length >= 4);
});
