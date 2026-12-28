import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { z } from "zod";

// A setup question card must take the keys the moment it appears (D7) when
// nothing else has them, and the person's answer must read as
// their own message (D8). Real Chromium, at desktop and phone widths.
const packageRoot = resolve(import.meta.dirname, "../..");
const localState = resolve(packageRoot, "../../.botanical");
await mkdir(localState, { recursive: true });
const stateRoot = await mkdtemp(resolve(localState, "parakeet-setup-chat-"));
const bundle = resolve(stateRoot, "setup-chat-entry.js");
const files = new Map();
let server;
let browser;

try {
  await build({
    bundle: true,
    entryPoints: [resolve(import.meta.dirname, "setup-chat-entry.tsx")],
    format: "esm",
    outfile: bundle,
    platform: "browser",
    target: "es2022",
  });
  files.set("/", {
    body: Buffer.from(
      '<!doctype html><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/fonts.css"><main id="root"></main><script type="module" src="/setup-chat-entry.js"></script>',
    ),
    type: "text/html",
  });
  files.set("/setup-chat-entry.js", {
    body: await readFile(bundle),
    type: "text/javascript",
  });
  files.set("/styles.css", {
    body: await readFile(resolve(packageRoot, "dist/styles.css")),
    type: "text/css",
  });
  files.set("/fonts.css", {
    body: await readFile(resolve(packageRoot, "../stipe/fonts.css")),
    type: "text/css",
  });
  files.set("/fonts/Nunito-VF.ttf", {
    body: await readFile(resolve(packageRoot, "../stipe/fonts/Nunito-VF.ttf")),
    type: "font/ttf",
  });
  files.set("/fonts/MapleMono-VF.woff2", {
    body: await readFile(
      resolve(packageRoot, "../stipe/fonts/MapleMono-VF.woff2"),
    ),
    type: "font/woff2",
  });
  server = createServer((request, response) => {
    const file = files.get(
      new URL(request.url ?? "/", "http://fixture").pathname,
    );
    if (file === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": `${file.type}; charset=utf-8` });
    response.end(file.body);
  });
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const { port } = z
    .object({ port: z.number().int().nonnegative() })
    .parse(server.address());
  browser = await launchIsolatedChromium(chromium, [port]);
  const shotsDirectory = process.env.PARAKEET_SCREENSHOT_DIR;
  for (const width of [1440, 390]) {
    for (const scheme of ["light", "dark"]) {
      const open = async (query = "") => {
        const page = await browser.newPage({
          viewport: { height: 900, width },
          colorScheme: scheme,
        });
        await page.goto(`http://127.0.0.1:${port}/${query}`, {
          waitUntil: "load",
        });
        await page.locator("textarea").waitFor();
        return page;
      };
      const label = `${String(width)}-${scheme}`;
      const shot = async (page, name) => {
        // Let the highlight's glide land before looking at it.
        await page.waitForTimeout(500);
        assert.equal(
          await page.locator(".caps-glide:not([hidden])").count(),
          0,
          `${label}: the highlight is still travelling`,
        );
        if (shotsDirectory)
          await page.screenshot({
            path: resolve(shotsDirectory, `${name}-${label}.png`),
          });
      };
      const card = (page) =>
        page.getByRole("group", { name: /Agent question/u });
      const rect = (locator) =>
        locator.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return {
            top: box.top,
            bottom: box.bottom,
            left: box.left,
            right: box.right,
          };
        });
      const overlaps = (a, b) =>
        a.top < b.bottom - 0.5 &&
        b.top < a.bottom - 0.5 &&
        a.left < b.right &&
        b.left < a.right;

      // 1. Other is answered inside the card, with the composer still there.
      {
        const page = await open();
        await page.getByText("First I would like to know").waitFor();
        await page.evaluate(() => {
          globalThis.document.activeElement?.blur();
          globalThis.setAsking(true);
        });
        await card(page).waitFor();
        await shot(page, "1-card");
        assert.equal(
          await page.getByText("Ran script").count(),
          0,
          `${label}: a pending question shows no script row`,
        );
        await page.getByText("Waiting for your answer").first().waitFor();
        assert.ok(
          await page.locator("textarea").isVisible(),
          `${label}: the question leaves the composer usable`,
        );
        const other = card(page).getByRole("textbox", {
          name: "Other…",
          exact: true,
        });
        await other.click();
        assert.equal(
          await other.evaluate(
            (node) => node === globalThis.document.activeElement,
          ),
          true,
          `${label}: Other is focused inside the card`,
        );
        await page.keyboard.type("hello world");
        assert.equal(
          await other.inputValue(),
          "hello world",
          `${label}: the space types`,
        );
        await shot(page, "2-other-card");
        await page.keyboard.press("Enter");
        await card(page).waitFor({ state: "detached" });
        const answers = await page.evaluate(() =>
          JSON.stringify(globalThis.questionAnswers),
        );
        assert.match(
          answers,
          /hello world/u,
          `${label}: delivered as the answer`,
        );
        await shot(page, "3-answered");
        await page.close();
      }

      // 2. A message sent while a question waits is drawn in the thread, quietly
      // waiting, and never over the footer rows or the composer.
      {
        const page = await open("?hang");
        await page.getByText("First I would like to know").waitFor();
        await page.evaluate(() => {
          globalThis.document.activeElement?.blur();
          globalThis.setAsking(true);
        });
        await card(page).waitFor();
        await card(page)
          .getByRole("button", { name: "Later", exact: true })
          .click();
        await card(page).waitFor({ state: "detached" });
        await page.locator("textarea").click();
        await page.keyboard.type("Hello? We are having some issues");
        await page.keyboard.press("Enter");
        const sent = page
          .locator('[data-speaker="user"]')
          .filter({ hasText: "Hello? We are having some issues" });
        await sent.waitFor();
        // On its way to a free Agent: the footer's dot says so, not the row.
        await page.locator(".parakeet-composer-busy").waitFor();
        await page.waitForTimeout(300);
        const message = await rect(sent);
        const rows = page.locator("[data-client-entry]");
        for (let at = 0; at < (await rows.count()); at++)
          assert.ok(
            !overlaps(message, await rect(rows.nth(at))),
            `${label}: the sent message overlaps footer row ${String(at)}`,
          );
        assert.ok(
          !overlaps(message, await rect(page.locator(".chat-composer"))),
          `${label}: the sent message overlaps the composer`,
        );
        const text = await page.locator("body").innerText();
        assert.ok(!text.includes("/goal"), `${label}: no slash-command text`);
        assert.equal(
          await page.locator(".chat-composer").getByRole("alert").count(),
          0,
          `${label}: no error text above the composer`,
        );
        assert.equal(
          await page.getByText("Goal paused").count(),
          1,
          `${label}: the goal shows once: ${text.slice(-400)}`,
        );
        await shot(page, "4-queued-and-paused-goal");
        await page.close();
      }
    }
  }
  process.stdout.write(
    "Other answers in the question card, Later restores the composer, a queued message sits in the thread without overlap, the paused goal shows once, at 1440/390px, light and dark.\n",
  );
} finally {
  if (browser) await browser.close();
  if (server?.listening)
    await new Promise((resolveClose, rejectClose) => {
      server.close((error) =>
        error === undefined ? resolveClose() : rejectClose(error),
      );
    });
  await rm(stateRoot, { recursive: true, force: true });
}
