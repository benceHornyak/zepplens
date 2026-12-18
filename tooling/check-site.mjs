import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

let browser;
before(async () => {
  browser = await chromium.launch({ channel: "chrome" });
});
after(async () => browser?.close());

async function landing(t, options = {}) {
  const page = await browser.newPage({ reducedMotion: "reduce", colorScheme: "light", ...options });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.goto(new URL("../dist/site/index.html", import.meta.url).href);
  return page;
}

async function visitDemoAndReturn(page) {
  await page.click(".primary");
  await page.waitForSelector("main h1");
  await page.goBack();
}

test("Back restores the selected platform, note and copied command together", async (t) => {
  const page = await landing(t);
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async (text) => {
      window.copied = text;
    };
  });
  for (const os of ["windows-x64.exe", "linux-x64"]) {
    await page.selectOption("#platform", os);
    const expected = await page.innerText("#commands");
    const expectedNote = await page.innerText("#platform-note");
    assert.ok(expected.endsWith("setup --open"));
    if (os.startsWith("windows")) assert.match(expected, /zepplens-windows-x64\.exe/);
    else assert.match(expected, /^brew install bencehornyak\/tap\/zepplens/);
    await visitDemoAndReturn(page);
    assert.equal(await page.inputValue("#platform"), os);
    await page.waitForFunction(
      ([text, note]) =>
        document.querySelector("#commands").textContent === text &&
        document.querySelector("#platform-note").textContent === note,
      [expected, expectedNote],
    );
    assert.match(await page.innerText("#platform-note"), /Experimental/);
    await page.click("#copy");
    assert.equal(await page.evaluate(() => window.copied), expected);
  }
});

test("mobile menu opens into its links and supports Tab and Escape", async (t) => {
  const page = await landing(t, { viewport: { width: 390, height: 844 } });
  await page.press("#menu", "Enter");
  for (const name of ["Dashboard", "Features", "Setup", "FAQ"]) {
    assert.equal(await page.innerText(":focus"), name);
    if (name !== "FAQ") await page.keyboard.press("Tab");
  }
  await page.keyboard.press("Escape");
  assert.equal(await page.getAttribute(":focus", "id"), "menu");
  assert.equal(await page.isVisible("#nav"), false);
  await page.press("#menu", "Space");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
  assert.equal(await page.isVisible("#nav"), false);
});

test("only explicit theme choices persist across the demo", async (t) => {
  const page = await landing(t);
  await visitDemoAndReturn(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  assert.equal(await page.getAttribute("html", "data-theme"), "dark");
  await page.click("#theme");
  await page.click(".primary");
  await page.waitForSelector("main h1");
  assert.equal(await page.getAttribute("html", "data-theme"), "light");
  await page.click('[aria-label="Use dark theme"]');
  await page.goBack();
  assert.equal(await page.getAttribute("html", "data-theme"), "dark");
});

test("both themes keep hover labels readable", async (t) => {
  for (const colorScheme of ["dark", "light"]) {
    const page = await landing(t, { colorScheme });
    for (const selector of [".github", ".primary"]) {
      await page.hover(selector);
      const ratio = await page.locator(selector).evaluate((element) => {
        const luminance = (rgb) =>
          rgb.match(/\d+/g).reduce((sum, n, i) => {
            const x = Number(n) / 255;
            return (
              sum +
              [0.2126, 0.7152, 0.0722][i] *
                (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
            );
          }, 0);
        const style = getComputedStyle(element);
        const a = luminance(style.color);
        const b = luminance(style.backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      assert.ok(ratio >= 4.5, `${colorScheme} ${selector} contrast ${ratio}`);
    }
  }
});

test("preview controls have clean accessible names and deep links", async (t) => {
  const page = await landing(t);
  for (const [name, view] of [
    ["Year in motion", "insights"],
    ["Workouts", "workouts"],
    ["Weekly overview", "overview"],
  ]) {
    const button = page.getByRole("button", { name, exact: true });
    assert.equal(await button.count(), 1, name);
    await button.click();
    assert.equal(await page.getAttribute(".screen", "href"), `demo.html#/${view}`);
  }
});

test("reveal starts hidden only when motion is enabled and finishes visible", async (t) => {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const page = await landing(t, { reducedMotion });
    const block = page.locator("#features [data-reveal]").first();
    assert.equal(
      await block.evaluate((el) => getComputedStyle(el).opacity),
      reducedMotion === "reduce" ? "1" : "0",
    );
    await block.evaluate((el) => el.scrollIntoView({ behavior: "instant" }));
    await page.waitForFunction(
      (el) => getComputedStyle(el).opacity === "1",
      await block.elementHandle(),
    );
  }
});

test("keyboard seeking pauses the sample and moves by half a minute", async (t) => {
  const page = await landing(t);
  await page.press("#timeline", "Home");
  await page.press("#timeline", "ArrowRight");
  assert.equal(await page.innerText("#elapsed"), "0:30");
  await page.click("#play");
  await page.press("#timeline", "ArrowLeft");
  assert.equal(await page.getAttribute("#play", "aria-label"), "Play sample run");
});

test("mobile navigation and setup remain usable without scripting", async (t) => {
  const page = await landing(t, {
    javaScriptEnabled: false,
    viewport: { width: 320, height: 680 },
  });
  assert.equal(await page.isVisible("#menu"), false);
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
  assert.equal(await page.isVisible("#play"), false);
  await page.click('nav a[href="#setup"]');
  assert.ok(page.url().endsWith("#setup"));
  assert.equal(await page.isVisible("#commands"), true);
});
