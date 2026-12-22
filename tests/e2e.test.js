// Browser tests: open the real page in headless Chromium and use it like a person would.
// Skipped automatically if Playwright isn't installed (npm install, then npx playwright install chromium).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  chromium = null;
}

const PAGE = "file://" + path.resolve(__dirname, "..", "index.html");

test("cachesim in a real browser", { skip: chromium ? false : "playwright not installed" }, async (t) => {
  const browser = await chromium.launch();
  const errors = [];
  const open = async (hash = "", viewport = { width: 1280, height: 900 }) => {
    const page = await browser.newPage({ viewport });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (/Content Security Policy/.test(m.text())) errors.push(m.text()); }); // CSP violations fail the run
    page.on("console", (m) => m.type() === "error" && !m.text().includes("fonts.g") && errors.push(m.text()));
    await page.goto(PAGE + hash);
    return page;
  };

  try {
    await t.test("loads and steps through accesses", async () => {
      const page = await open();
      assert.match(await page.textContent("#progress"), /Access 0 of 256/);
      await page.click("#step");
      await page.click("#step");
      assert.match(await page.textContent("#progress"), /Access 2 of 256/);
      assert.match(await page.textContent("#verdict"), /^(Hit|Miss)/);
      assert.equal(await page.locator(".pin").count(), 32);
    });

    await t.test("ping-pong preset: 0% direct-mapped, 75% two-way", async () => {
      const page = await open();
      await page.selectOption("#preset", "pingPong");
      await page.click("#run");
      assert.equal(await page.textContent("#rate"), "0.0%");
      await page.selectOption("#ways", "2");
      await page.click("#run");
      assert.equal(await page.textContent("#rate"), "75.0%");
    });

    await t.test("settings are saved in the link and restored from it", async () => {
      const page = await open();
      await page.selectOption("#ways", "4");
      await page.selectOption("#policy", "PLRU");
      await page.selectOption("#preset", "thrash");
      const url = page.url();
      assert.match(url, /ways=4/);
      assert.match(url, /policy=PLRU/);
      const again = await open("#" + url.split("#")[1]);
      assert.equal(await again.inputValue("#ways"), "4");
      assert.equal(await again.inputValue("#policy"), "PLRU");
      assert.equal(await again.inputValue("#preset"), "thrash");
    });

    await t.test("bad values in the link are ignored, not trusted", async () => {
      const page = await open("#ways=3&policy=<script>&size=512");
      assert.equal(await page.inputValue("#ways"), "1");
      assert.equal(await page.inputValue("#policy"), "LRU");
    });

    await t.test("keyboard shortcuts", async () => {
      const page = await open();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      assert.match(await page.textContent("#progress"), /Access 2 of/);
      await page.keyboard.press("e");
      assert.match(await page.textContent("#progress"), /Access 256 of 256/);
      await page.keyboard.press("r");
      assert.match(await page.textContent("#progress"), /Access 0 of/);
    });

    await t.test("typing in the trace box doesn't trigger shortcuts", async () => {
      const page = await open();
      await page.click("summary");
      await page.fill("#trace", "");
      await page.type("#trace", "R 0x10\nR 0x20\n");
      assert.match(await page.textContent("#progress"), /Access 0 of/);
      await page.click("#load-trace");
      assert.match(await page.textContent("#progress"), /Access 0 of 2/);
      assert.equal(await page.inputValue("#preset"), "custom");
    });

    await t.test("'next out' marker appears once a set is full", async () => {
      const page = await open("#ways=2&preset=thrash&policy=LRU");
      // Which line is marked is checked against real evictions in the unit tests (nextVictim).
      for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowRight");
      assert.ok((await page.locator(".next").count()) > 0);
    });

    await t.test("invalid cache shows an error and disables controls", async () => {
      const page = await open();
      await page.selectOption("#size", "128");
      await page.selectOption("#block", "64");
      await page.selectOption("#ways", "4");
      assert.match(await page.textContent("#config-error"), /only has 2 blocks/);
      assert.equal(await page.isDisabled("#step"), true);
    });

    await t.test("works on a phone-sized screen", async () => {
      const page = await open("", { width: 390, height: 844 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `page is ${overflow}px wider than the screen`);
    });

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
