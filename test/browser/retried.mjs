import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { z } from "zod";

// A failed call is Retried (compact, neutral, no alert) while the turn runs or
// once the Agent moved on, with its real error one click away; it is a red,
// open alarm only when the turn ended on it.
const packageRoot = resolve(import.meta.dirname, "../..");
const stateRoot = await mkdtemp(resolve(tmpdir(), "parakeet-retried-"));
const bundle = resolve(stateRoot, "retried-entry.js");
const files = new Map();
let server;
let browser;
const reason = "Question header must be at most 12 characters";

try {
  await build({
    bundle: true,
    entryPoints: [resolve(import.meta.dirname, "retried-entry.tsx")],
    format: "esm",
    outfile: bundle,
    platform: "browser",
    target: "es2022",
  });
  files.set("/", {
    body: Buffer.from(
      '<!doctype html><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/fonts.css"><main id="root"></main><script type="module" src="/retried-entry.js"></script>',
    ),
    type: "text/html",
  });
  files.set("/retried-entry.js", {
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
  const shots = process.env.PARAKEET_SCREENSHOT_DIR;
  for (const width of [1440, 390]) {
    const shot = async (page, name) => {
      if (shots)
        await page.screenshot({
          path: resolve(shots, `rt-${name}-${String(width)}.png`),
        });
    };
    const alerts = (page) => page.locator('[role="alert"]').count();
    const scroller = (page) => page.locator("[data-chat-scroller]").innerText();
    const open = async (scene) => {
      const page = await browser.newPage({ viewport: { height: 900, width } });
      await page.goto(`http://127.0.0.1:${port}/?scene=${scene}`, {
        waitUntil: "load",
      });
      await page.getByText("Set me up").first().waitFor();
      await page.waitForTimeout(500);
      return page;
    };

    // One page, changing in place.
    const page = await open("flow");
    // (a) The last call failed and the turn is still running: quiet, no alarm.
    assert.equal(
      await alerts(page),
      0,
      `${width}px (a): no alarm while the turn runs`,
    );
    let text = await scroller(page);
    assert.ok(text.includes("Retried"), `${width}px (a): marked Retried`);
    assert.ok(
      !text.includes(reason),
      `${width}px (a): the error is folded away`,
    );
    assert.ok(
      !/\bfailed\b/u.test(text),
      `${width}px (a): nothing reads failed`,
    );
    await shot(page, "running");
    // (a2) A follow-up and a steer are queued while it works: still no alarm.
    await page.evaluate(() => globalThis.queueSends());
    await page.getByText("also check the logs").first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(
      await alerts(page),
      0,
      `${width}px (a2): queued sends do not end the turn`,
    );
    assert.ok(
      (await scroller(page)).includes("Retried"),
      `${width}px (a2): still Retried`,
    );
    await shot(page, "queued-send");
    // (a3) A steer is delivered into the run and the Agent's reply streams:
    // no alarm at any moment.
    await page.evaluate(() => globalThis.steerThenStream());
    await page.getByText("Carrying on with that.").first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(
      await alerts(page),
      0,
      `${width}px (a3): a streaming reply to a steer does not end the turn`,
    );
    assert.ok(
      (await scroller(page)).includes("Retried"),
      `${width}px (a3): still Retried`,
    );
    await shot(page, "steer-streaming");
    // (b) The turn ends on the failure: red, open, exactly one alert.
    await page.evaluate(() => globalThis.endTurn());
    await page.waitForFunction(
      () => globalThis.document.querySelectorAll('[role="alert"]').length === 1,
    );
    assert.equal(await alerts(page), 1, `${width}px (b): exactly one alert`);
    text = await scroller(page);
    assert.ok(text.includes(reason), `${width}px (b): the real error is open`);
    assert.ok(!text.includes("Retried"), `${width}px (b): not marked retried`);
    await shot(page, "ended");
    // (b2) A new message is delivered and its reply streams: a new run, so the
    // first turn's failure stays the one alarm.
    await page.evaluate(() => globalThis.newTurnStreaming());
    await page.getByText("Starting over.").first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(
      await alerts(page),
      1,
      `${width}px (b2): a new turn streaming leaves the first failure as the one alert`,
    );
    await shot(page, "new-turn-streaming");
    // (c) A second turn runs: the first turn's failure stays red.
    await page.evaluate(() => globalThis.secondTurn());
    await page.getByText("Again please").waitFor();
    await page.waitForTimeout(500);
    assert.equal(
      await alerts(page),
      1,
      `${width}px (c): the first turn's failure stays an alert`,
    );
    assert.ok(
      (await scroller(page)).includes(reason),
      `${width}px (c): its error stays open`,
    );
    await shot(page, "second-turn");
    await page.close();

    // (d) The retry is in a later group, after assistant text.
    const later = await open("later");
    assert.equal(await alerts(later), 0, `${width}px (d): no alarm`);
    text = await scroller(later);
    assert.ok(text.includes("Retried"), `${width}px (d): marked Retried`);
    assert.ok(
      !text.includes(reason),
      `${width}px (d): the error is folded away`,
    );
    // One click away: opening the row shows the real error.
    await later.locator("[data-parakeet-call] button").first().click();
    await later.waitForTimeout(300);
    assert.ok(
      (await scroller(later)).includes(reason),
      `${width}px (d): one click shows the real error`,
    );
    await later.locator("[data-parakeet-call] button").first().click();
    await later.waitForTimeout(300);
    await shot(later, "recovered");
    await later.close();
  }
  process.stdout.write(
    "a failed call reads Retried while the turn runs or after it recovered, with its error one click away, and is the alarm only when the turn ended on it, at 1440/390px.\n",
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
