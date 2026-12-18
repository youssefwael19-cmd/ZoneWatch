/**
 * Take the Play Store phone screenshots from the live site.
 *
 * Run in an environment with Playwright and Chromium:
 *   npm install --no-save playwright && npx playwright install chromium
 *   node store/tools/capture-screenshots.js
 *
 * Output: store/screenshots/01-splash.png ... at 1080x1920 (360x640 CSS at x3).
 * ZW_BASE and ZW_OUT override the URL and the output folder.
 */
const path = require("path");
const fs = require("fs");
const { chromium } = require(path.join(__dirname, "..", "..", "node_modules", "playwright"));

const BASE = process.env.ZW_BASE || "https://zonewatch.productecho.com/";
const OUT = process.env.ZW_OUT || path.join(__dirname, "..", "screenshots");

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext({
    viewport: { width: 360, height: 640 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    locale: "en-GB",
    timezoneId: "UTC",
    colorScheme: "dark",
  });
  const page = await ctx.newPage();

  // 1. Splash: hold the API calls so the launch screen stays visible.
  await page.route("**/api/**", async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    try {
      await route.continue();
    } catch (e) {}
  });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#zwSplash", { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(OUT, "01-splash.png") });
  await page.unroute("**/api/**");

  // 2. First visit: fresh storage shows the welcome card.
  await page.evaluate(() => {
    try {
      localStorage.clear();
    } catch (e) {}
  });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page
    .waitForFunction(() => !document.getElementById("zwSplash"), null, { timeout: 7000 })
    .catch(() => {});
  await page.waitForSelector("#zwWelcome.open", { timeout: 8000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, "02-welcome.png") });

  // 3. Home / watch tab with live numbers.
  await page.click("#zwWelcomeStart");
  await page.waitForTimeout(2600);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, "03-watch.png") });

  // Wait for live prices and zones before the data shots.
  await page.waitForFunction(
    () => {
      const cards = document.querySelectorAll("#tab-watch .card").length;
      const z = Array.from(document.querySelectorAll("#tab-watch .panel")).find((e) =>
        (e.innerText || "").startsWith("Zone proximity")
      );
      return cards >= 4 && z && !z.innerText.includes("No zones yet") && !z.innerText.includes("Loading");
    },
    null,
    { timeout: 30000 }
  );
  await page.waitForTimeout(1200);

  // 4. Markets & nearest zone cards.
  await page.evaluate(() => {
    const p = Array.from(document.querySelectorAll("#tab-watch .panel")).find((e) =>
      (e.innerText || "").startsWith("Markets & nearest zone")
    );
    window.scrollTo(0, p.getBoundingClientRect().top + window.scrollY - 96);
  });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, "04-markets.png") });

  // 5. Zone proximity list.
  await page.evaluate(() => {
    const p = Array.from(document.querySelectorAll("#tab-watch .panel")).find((e) =>
      (e.innerText || "").startsWith("Zone proximity")
    );
    window.scrollTo(0, p.getBoundingClientRect().top + window.scrollY - 70);
  });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, "05-zones.png") });

  // 6. Journal.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click('nav button[data-tab="journal"]');
  await page.waitForTimeout(3500);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, "06-journal.png") });

  // 7. Learning / equity curve.
  await page.click('nav button[data-tab="learning"]');
  await page.waitForTimeout(4000);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, "07-learning.png") });

  await browser.close();
  console.log(
    fs
      .readdirSync(OUT)
      .filter((f) => f.endsWith(".png"))
      .sort()
      .join("\n")
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
