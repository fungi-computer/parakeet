import assert from "node:assert/strict";
import process from "node:process";
import { Buffer } from "node:buffer";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { URL } from "node:url";
import { log } from "node:console";
import { build } from "esbuild";
import { chromium } from "playwright";
import { launchIsolatedChromium } from "../../../../tooling/proof-runner/isolated-chromium.mjs";
import { z } from "zod";

// Attaching files in the real composer and a real browser, at a desktop width
// and on a touch phone: several at once, one that fails, and the sent message.
const packageRoot = resolve(import.meta.dirname, "../..");
const localState = resolve(packageRoot, "../../.botanical");
await mkdir(localState, { recursive: true });
const stateRoot = await mkdtemp(resolve(localState, "parakeet-chat-files-"));
const pictures = process.env.PARAKEET_SCREENSHOT_DIR;
if (pictures) await mkdir(pictures, { recursive: true });
const bundle = resolve(stateRoot, "chat-files-entry.js");
let server;
let browser;

try {
  await build({
    bundle: true,
    entryPoints: [resolve(import.meta.dirname, "chat-files-entry.tsx")],
    format: "esm",
    loader: { ".css": "empty" },
    outfile: bundle,
    platform: "browser",
    target: "es2022",
  });
  const file = async (path, type) => ({ body: await readFile(path), type });
  const stipe = resolve(packageRoot, "../stipe");
  const files = new Map([
    [
      "/",
      {
        body: Buffer.from(
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,#root{height:100%;margin:0}</style><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/fonts.css"><main id="root"></main><script type="module" src="/entry.js"></script>',
        ),
        type: "text/html",
      },
    ],
    ["/entry.js", await file(bundle, "text/javascript")],
    [
      "/styles.css",
      await file(resolve(packageRoot, "dist/styles.css"), "text/css"),
    ],
    ["/fonts.css", await file(resolve(stipe, "fonts.css"), "text/css")],
    [
      "/fonts/Nunito-VF.ttf",
      await file(resolve(stipe, "fonts/Nunito-VF.ttf"), "font/ttf"),
    ],
    [
      "/fonts/MapleMono-VF.woff2",
      await file(resolve(stipe, "fonts/MapleMono-VF.woff2"), "font/woff2"),
    ],
  ]);
  const uploads = [];
  let startingAnswers = 0;
  server = createServer((request, response) => {
    if (request.url === "/sessions/proof/uploads") {
      if (request.method === "GET") {
        if (startingAnswers > 0) {
          startingAnswers -= 1;
          response.writeHead(503, { "content-type": "application/json" });
          response.end('{"error":"starting"}');
        } else response.writeHead(204).end();
        return;
      }
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const name = decodeURIComponent(request.headers["x-fungi-upload-name"]);
        if (name.endsWith(".iso")) {
          response.writeHead(507, { "content-type": "application/json" });
          response.end(
            '{"error":"unavailable","reason":"the disk image could not be written."}',
          );
          return;
        }
        const bytes = Buffer.concat(chunks);
        uploads.push({ name, bytes });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            computerId: "computer_aaaaaaaaaaaaaaaaaaaaa",
            // The Hub saves under a name a shell reads as one word.
            path: `/workspace/uploads/2026-12-28/${name.replace(/[^A-Za-z0-9._-]+/gu, "-")}`,
            name,
            size: bytes.length,
          }),
        );
      });
      return;
    }
    const found = files.get(
      new URL(request.url ?? "/", "http://localhost").pathname,
    );
    if (found === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": `${found.type}; charset=utf-8` });
    response.end(found.body);
  });
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const { port } = z
    .object({ port: z.number().int().positive() })
    .parse(server.address());
  browser = await launchIsolatedChromium(chromium, [port]);

  for (const width of [1280, 400])
    for (const theme of ["light", "dark"]) {
      const touch = width === 400;
      const context = await browser.newContext({
        colorScheme: theme,
        hasTouch: touch,
        isMobile: touch,
        viewport: { height: touch ? 844 : 900, width },
      });
      const label = `${String(width)} ${theme}`;
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${String(port)}/`);
      await page.evaluate((name) => {
        globalThis.document.documentElement.dataset.theme = name;
        globalThis.document.documentElement.style.colorScheme = name;
      }, theme);
      await page.evaluate(() => globalThis.document.fonts.ready);
      const shot = async (name) => {
        if (pictures)
          await page.screenshot({
            animations: "disabled",
            path: resolve(pictures, `${name}-${String(width)}-${theme}.png`),
          });
      };
      const attach = page.getByRole("button", { name: "Attach files" });
      await attach.waitFor();
      const input = page.locator('input[type="file"]');
      assert.equal(await input.getAttribute("accept"), null, label);
      assert.equal(await input.getAttribute("capture"), null, label);
      uploads.length = 0;
      startingAnswers = 2;
      const chooser = page.waitForEvent("filechooser");
      await (touch ? attach.tap() : attach.click());
      const bytes = Buffer.from("%PDF-1.7 proof");
      await (
        await chooser
      ).setFiles([
        {
          name: "quarterly plan.pdf",
          mimeType: "application/pdf",
          buffer: bytes,
        },
        {
          name: "a very long export name that cannot possibly fit on a phone.csv",
          mimeType: "text/csv",
          buffer: Buffer.alloc(3 * 1024 * 1024, 44),
        },
        {
          name: "disk image.iso",
          mimeType: "application/octet-stream",
          buffer: Buffer.from("x"),
        },
      ]);
      const rows = page.locator(".composer-files li");
      await page.getByText("Starting the Computer…").first().waitFor();
      await shot("chat-files-starting");
      await page.waitForFunction(
        () =>
          globalThis.document.querySelectorAll('li[data-state="saved"]')
            .length === 2 &&
          globalThis.document.querySelectorAll('li[data-state="failed"]')
            .length === 1,
      );
      await page.getByText(/disk image\.iso was not attached/u).waitFor();
      await shot("chat-files-one-failed");
      assert.equal(uploads.length, 2, label);
      await page.getByRole("button", { name: "Remove disk image.iso" }).click();
      await page.getByText(/disk image\.iso was not attached/u).waitFor({
        state: "detached",
        timeout: 15_000,
      });
      assert.deepEqual(
        uploads.find(({ name }) => name === "quarterly plan.pdf")?.bytes,
        bytes,
      );
      const boxes = await rows.evaluateAll((nodes) =>
        nodes.map((node) => ({
          height: node.getBoundingClientRect().height,
          right: node.querySelector("button").getBoundingClientRect().right,
        })),
      );
      for (const box of boxes) {
        assert.ok(box.height <= 32.5, `${label}: row ${String(box.height)}px`);
        assert.ok(box.right <= width, `${label}: remove is on screen`);
      }
      assert.equal(
        await page.evaluate(
          () =>
            globalThis.document.documentElement.scrollWidth >
            globalThis.innerWidth,
        ),
        false,
        `${label}: nothing scrolls sideways`,
      );
      await page.locator("textarea").fill("Read the plan");
      await shot("chat-files-ready");
      const send = page.locator(".composer-send-key");
      await (touch ? send.tap() : send.click());
      await page.waitForFunction(() => globalThis.sentPrompts.length === 1);
      const [sent] = await page.evaluate(() => globalThis.sentPrompts);
      assert.match(
        sent,
        /^Read the plan\nChat files saved on Computer computer_aaaaaaaaaaaaaaaaaaaaa:\/workspace\/uploads\/2026-12-28\/quarterly-plan\.pdf \(14 bytes\)\nChat files saved on Computer computer_aaaaaaaaaaaaaaaaaaaaa:/u,
      );
      await rows.first().waitFor({ state: "detached" });
      const bubble = page.locator('[data-speaker="user"]').last();
      await bubble.getByText("quarterly-plan.pdf").waitFor();
      assert.doesNotMatch(
        await bubble.innerText(),
        /computer_a|workspace|Chat files/u,
      );
      const sentRows = await bubble
        .locator("li")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().height),
        );
      assert.ok(
        sentRows.length === 2 && sentRows.every((height) => height <= 32.5),
        `${label}: sent rows ${String(sentRows)}`,
      );
      const tops = await bubble
        .locator("li")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().top),
        );
      assert.ok(tops[1] - tops[0] <= 33, `${label}: sent rows sit together`);
      await shot("chat-files-sent");
      // Several photos picked at once all ride with the draft.
      const photo = await page.screenshot({ type: "jpeg" });
      await input.setInputFiles(
        ["first", "second", "third", "fourth"].map((name) => ({
          name: `${name}.jpg`,
          mimeType: "image/jpeg",
          buffer: photo,
        })),
      );
      await page.waitForFunction(
        () =>
          globalThis.document.querySelectorAll(".chat-composer img").length ===
          4,
      );
      await shot("chat-files-pictures");
      await (touch ? send.tap() : send.click());
      await page.waitForFunction(() => globalThis.sentPrompts.length === 2);
      // Many files stay in their own scroller, and Send stays on screen.
      await input.setInputFiles(
        Array.from({ length: 34 }, (_value, index) => ({
          name: `scan-${String(index + 1)}.pdf`,
          mimeType: "application/pdf",
          buffer: Buffer.from("x"),
        })),
      );
      await page.waitForFunction(
        () =>
          globalThis.document.querySelectorAll('li[data-state="saved"]')
            .length === 34,
      );
      await shot("chat-files-many");
      const list = await page
        .locator('.composer-files[aria-label="Attached files"]')
        .boundingBox();
      const key = await send.boundingBox();
      assert.ok(list && list.height <= 145, `${label}: the list is capped`);
      assert.ok(
        key && key.y >= 0 && key.y + key.height <= (touch ? 844 : 900),
        `${label}: Send is on screen`,
      );
      const rowHeights = await rows.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().height),
      );
      assert.ok(
        rowHeights.every((height) => height >= 31.5 && height <= 32.5),
        `${label}: rows keep their height`,
      );
      await context.close();
      log(`chat files proof passed: ${label}`);
    }
} finally {
  await browser?.close();
  server?.close();
  await rm(stateRoot, { recursive: true, force: true });
}
