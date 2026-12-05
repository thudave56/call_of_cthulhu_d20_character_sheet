// Browser smoke test for Investigator Sheets (run in CI by .github/workflows/rules-tests.yml).
// Needs a static server on BASE_URL (default http://localhost:8790) and the `playwright` package.
// Run: python3 -m http.server 8790 & node v2/tests/browser/smoke.js
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL || "http://localhost:8790") + "/v2/index.html";

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const step = (name) => console.log("✓ " + name);

  await page.goto(BASE + "#/");
  await page.waitForSelector(".list-view");
  await page.click('[data-action="sample"]');
  await page.waitForSelector(".char-card");
  const id = await page.evaluate(() => Store.list()[0].id);
  step("list and sample character");

  // The worked sample in v2/DESIGNS.md: Fort +2, Ref +3, Will +7, HP 16, Sanity 75.
  for (const design of ["tracker", "sheet", "pocket"]) {
    await page.selectOption('[data-action="design"]', design);
    await page.goto(BASE + "#/play/" + id);
    await page.waitForSelector(`.design-${design}`);
    const d = await page.evaluate(() => { const x = CoC.derive(App.state.ch); return [x.saves.fort.total, x.saves.ref.total, x.saves.will.total, x.hp.max, x.sanity.current]; });
    assert.deepEqual(d, [2, 3, 7, 16, 75]);
  }
  step("all three layouts render the sample's numbers");

  await page.selectOption('[data-action="design"]', "tracker");
  await page.waitForSelector(".design-tracker");
  await page.fill("#hpAmt-t", "5");
  await page.press("#hpAmt-t", "Enter");
  await page.waitForFunction(() => CoC.derive(App.state.ch).hp.current === 11);
  await page.click('[data-action="undo"]');
  await page.waitForFunction(() => CoC.derive(App.state.ch).hp.current === 16);
  step("damage with Enter, then undo");

  // Rolls in between keep Undo available, and stay in the log.
  await page.click('.vital.hp [data-action="hp-damage"][data-n="5"]');
  await page.click('.design-tracker [data-action="roll-init"]');
  await page.click('[data-action="undo"]');
  await page.waitForFunction(() => CoC.derive(App.state.ch).hp.current === 16);
  assert.ok(await page.evaluate(() => App.state.ch.log.some((l) => l.text.startsWith("Initiative"))), "roll kept in the log");
  // Undo never rolls back a newer edit (here: notes typed after the damage).
  await page.click('.vital.hp [data-action="hp-damage"][data-n="1"]');
  await page.fill('[data-live="session-notes"]', "clue: the cellar");
  await page.click('[data-action="undo"]');
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => App.state.ch.sessionNotes), "clue: the cellar");
  assert.equal(await page.evaluate(() => CoC.derive(App.state.ch).hp.current), 15);
  // Undoing "Clear log" brings the entries back, and a roll made since stays.
  const before = await page.evaluate(() => App.state.ch.log.length);
  await page.click('[data-action="clear-log"]');
  await page.click('.design-tracker [data-action="roll-init"]');
  await page.click('[data-action="undo"]');
  await page.waitForFunction((n) => App.state.ch.log.length >= n + 2, before);
  step("undo keeps newer edits and rolls");

  await page.click('.wcard [data-action="roll-attack"]');
  await page.waitForFunction(() => App.state.ch.weapons[0].ammo === 8);
  step("attack spends a round");

  // Equipment & money: add, quantity, spend; weapons can be put away and equipped again.
  await page.fill("#gearNew", "Lantern");
  await page.press("#gearNew", "Enter");
  await page.waitForFunction(() => App.state.ch.equipment.some((e) => e.name === "Lantern"));
  const lantern = await page.evaluate(() => App.state.ch.equipment.findIndex((e) => e.name === "Lantern"));
  await page.click(`[data-action="gear-qty"][data-i="${lantern}"][data-v="1"]`);
  await page.waitForFunction((i) => App.state.ch.equipment[i].qty === 2, lantern);
  const cash0 = await page.evaluate(() => Number(document.querySelector('[data-live="cash"]').value));
  await page.fill("#cashAmt", "12.50");
  await page.press("#cashAmt", "Enter");
  await page.waitForFunction((c0) => Math.abs(App.state.ch.money.cash - (c0 - 12.5)) < 0.001, cash0);
  await page.click('[data-action="weapon-equip"][data-i="0"]');
  await page.waitForFunction(() => App.state.ch.weapons[0].equipped === false && !document.querySelector('.wcard [data-action="roll-attack"][data-i="0"]'));
  await page.click('[data-action="weapon-equip"][data-i="0"]');
  await page.waitForSelector('.wcard [data-action="roll-attack"][data-i="0"]');
  // Renaming an item, then pressing a button next to it at human speed, must not lose the click.
  await page.fill('input[data-action="gear-name"][data-i="0"]', "Big flashlight");
  const plus = await page.locator('[data-action="gear-qty"][data-i="1"][data-v="1"]').boundingBox();
  const qty1 = await page.evaluate(() => App.state.ch.equipment[1].qty);
  await page.mouse.move(plus.x + plus.width / 2, plus.y + plus.height / 2);
  await page.mouse.down(); await page.waitForTimeout(80); await page.mouse.up();
  await page.waitForFunction((q) => App.state.ch.equipment[1].qty === q + 1 && App.state.ch.equipment[0].name === "Big flashlight", qty1);
  step("equipment, money and equipping weapons");

  await page.reload();
  await page.waitForSelector(".design-tracker");
  assert.equal(await page.evaluate(() => App.state.ch.weapons[0].ammo), 8);
  step("changes survive a reload");

  await page.goto(BASE + "#/new");
  await page.waitForSelector('[data-bind="name"]');
  await page.fill('[data-bind="name"]', "Smoke Test");
  await page.press('[data-bind="name"]', "Tab");
  // A fresh character changes profession without a confirmation (nothing to lose yet).
  await page.selectOption('[data-action="profession"]', "Antiquarian");
  await page.waitForFunction(() => App.state.ch.profession === "Antiquarian");
  assert.equal(await page.$("dialog[open]"), null, "no confirmation for a fresh character");
  // Tab out of the last ability score keeps keyboard focus on the page (the Next button).
  await page.click('.steps a[href$="/abilities"]');
  await page.waitForSelector('[data-bind="abilities.Cha"]');
  // Typing each score and pressing Tab, at a person's pace: the redraw after each change must
  // not leave the caret at the start of the next field (typing 14 over 10 once gave 1410).
  await page.click('[data-bind="abilities.Str"]');
  await page.keyboard.press("Control+A");
  for (const v of ["11", "13", "14", "15", "12"]) { await page.waitForTimeout(120); await page.keyboard.type(v, { delay: 50 }); await page.keyboard.press("Tab"); }
  await page.waitForTimeout(150);
  assert.deepEqual(await page.evaluate(() => { const a = App.state.ch.abilities; return [a.Str, a.Dex, a.Con, a.Int, a.Wis]; }), [11, 13, 14, 15, 12]);
  await page.fill('[data-bind="abilities.Cha"]', "12");
  await page.press('[data-bind="abilities.Cha"]', "Tab");
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => !!document.activeElement.closest(".editor-foot")), true, "Tab from the last score goes to the Back/Next buttons");
  // The hidden roll/toast bubble is invisible, not peeking at the bottom of the screen.
  assert.equal(await page.$eval("#toast", (t) => t.classList.contains("show") || getComputedStyle(t).visibility), "hidden");
  step("new investigator: profession, Tab focus, hidden toast");

  // "Any one" template skills are picked from a dropdown of the rulebook's specialties.
  await page.click('.steps a[href$="/skills"]');
  const pick = 'select[data-action="core-spec"][data-kind="pick"]';
  await page.waitForSelector(pick);
  const slot = await page.$eval(pick, (el) => el.dataset.slot);
  await page.selectOption(`${pick}[data-slot="${slot}"]`, "occult");
  await page.waitForSelector('[data-action="ranks"][data-id="Knowledge (occult)"]');
  step("specialty dropdowns");

  // Buying equipment at creation takes the rulebook price off the cash on hand.
  await page.click('.steps a[href$="/hp"]');
  await page.fill('[data-action="money-set"]', "4");
  await page.press('[data-action="money-set"]', "Tab");
  await page.click('.steps a[href$="/gear"]');
  await page.waitForSelector("#buyItem");
  const cashBefore = await page.evaluate(() => CoC.cashOnHand(App.state.ch));
  const flashlight = await page.$$eval("#buyItem option", (o) => o.find((x) => /^Flashlight, 3 cell/.test(x.textContent)).value);
  await page.selectOption("#buyItem", flashlight);
  assert.equal(await page.inputValue("#buyPrice"), "3.1");
  await page.click('[data-action="buy"]');
  await page.waitForFunction((c0) => Math.abs(CoC.cashOnHand(App.state.ch) - (c0 - 3.1)) < 0.001, cashBefore);
  step("buy equipment from the price list");
  for (const s of ["abilities", "skills", "feats", "hp", "gear", "magic", "review"]) {
    await page.click(`.steps a[href$="/${s}"]`);
    await page.waitForSelector(".editor-body");
  }
  step("editor steps open");

  // Quick investigator: the basics in, a complete character that follows the creation rules out.
  await page.goto(BASE + "#/quick");
  await page.waitForSelector("#qName");
  await page.fill("#qName", "Quick Smoke");
  await page.selectOption("#qProfession", "Detective");
  await page.click('[data-action="quick-build"]');
  await page.waitForFunction(() => /\/review$/.test(location.hash) && App.state.ch.name === "Quick Smoke");
  assert.deepEqual(await page.evaluate(() => CoC.validate(App.state.ch).map((i) => i.msg)), []);
  step("quick investigator");

  await page.setViewportSize({ width: 390, height: 844 });
  for (const design of ["tracker", "sheet", "pocket"]) {
    await page.selectOption('[data-action="design"]', design);
    await page.goto(BASE + "#/play/" + id);
    await page.waitForSelector(`.design-${design}`);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `${design} overflows a 390px screen (${width}px)`);
  }
  step("no sideways scrolling at 390px");

  assert.deepEqual(errors, [], "console errors");
  step("no console errors");
  await browser.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
