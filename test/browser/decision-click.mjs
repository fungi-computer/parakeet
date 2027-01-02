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

// The approval card in the real composer and a real browser: what a person
// sees, and the only presses that can approve.
const packageRoot = resolve(import.meta.dirname, "../..");
const localState = resolve(packageRoot, "../../.botanical");
await mkdir(localState, { recursive: true });
const stateRoot = await mkdtemp(
  resolve(localState, "parakeet-decision-click-"),
);
const pictures = process.env.PARAKEET_SCREENSHOT_DIR;
if (pictures) await mkdir(pictures, { recursive: true });
const bundle = resolve(stateRoot, "decision-click-entry.js");
let server;
let browser;

try {
  await build({
    bundle: true,
    entryPoints: [resolve(import.meta.dirname, "decision-click-entry.tsx")],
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
  server = createServer((request, response) => {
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

  for (const width of [1440, 390])
    for (const theme of ["light", "dark"]) {
      const touch = width === 390;
      const context = await browser.newContext({
        colorScheme: theme,
        hasTouch: touch,
        isMobile: touch,
        viewport: { height: touch ? 844 : 900, width },
      });
      const label = `${String(width)} ${theme}`;
      const open = async (story) => {
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${String(port)}/?story=${story}`);
        await page.evaluate((name) => {
          globalThis.document.documentElement.dataset.theme = name;
          globalThis.document.documentElement.style.colorScheme = name;
        }, theme);
        await page.evaluate(() => globalThis.document.fonts.ready);
        const card = page.locator(".parakeet-approval");
        await card.waitFor();
        const button = (name) =>
          card.getByRole("button", { name, exact: true });
        const sent = () => page.evaluate(() => globalThis.approvalAnswers);
        const ready = () =>
          page.waitForFunction(
            () =>
              globalThis.document.querySelector(
                ".parakeet-approval [data-main]:not([aria-disabled])",
              ) !== null,
          );
        const shot = async (name) => {
          if (pictures)
            await page.screenshot({
              animations: "disabled",
              path: resolve(pictures, `${name}-${String(width)}-${theme}.png`),
            });
        };
        const focused = () =>
          page.evaluate(() => {
            const at = globalThis.document.activeElement;
            return at?.tagName === "TEXTAREA"
              ? "message"
              : // The key's number is a hint beside the button's name.
                (at?.textContent?.replace(/^\d|\d$/u, "").trim() ?? "");
          });
        return { page, card, button, sent, ready, shot, focused };
      };

      // Typing while a card waits: every key reaches the message.
      {
        const { page, card, button, sent, focused, ready, shot } =
          await open("ApprovalCommand");
        const message = page.locator("textarea");
        await message.fill("");
        await message.focus();
        await page.keyboard.type("1 file is wrong, y d a");
        assert.equal(await message.inputValue(), "1 file is wrong, y d a");
        assert.equal(await focused(), "message", `${label}: focus stays`);
        assert.deepEqual(await sent(), []);
        await ready();
        await shot("approval-ready");
        const overflow = await page.evaluate(
          () =>
            globalThis.document.documentElement.scrollWidth >
            globalThis.innerWidth,
        );
        assert.equal(overflow, false, `${label}: nothing scrolls sideways`);
        const above = await card.boundingBox();
        const below = await message.boundingBox();
        assert.ok(
          above && below && above.y + above.height <= below.y,
          `${label}: the card is above the message box`,
        );
        const tallest = touch ? 44 : 32;
        const heights = await card
          .getByRole("button")
          .evaluateAll((nodes) =>
            nodes.map((node) => node.getBoundingClientRect().height),
          );
        assert.ok(
          heights.every((height) => height <= tallest + 0.5),
          `${label}: rows are at most ${String(tallest)}px: ${String(heights)}`,
        );
        if (touch) {
          const deny = await button("Deny").boundingBox();
          const approve = await button("Approve once").boundingBox();
          assert.ok(
            deny && approve && deny.x - (approve.x + approve.width) >= 16,
            `${label}: Deny and Approve once stand apart for a finger`,
          );
        }
        await page.close();
      }

      // The first half second, and two fast clicks.
      {
        const { page, button, sent, ready } = await open("ApprovalSeveral");
        await page.evaluate(() => {
          // Coming back to the tab starts the half second again, so a slow
          // machine cannot let it pass before this click.
          globalThis.document.dispatchEvent(
            new globalThis.Event("visibilitychange"),
          );
          const approve = globalThis.document.querySelector(
            ".parakeet-approval [data-main]",
          );
          approve?.click();
        });
        await ready();
        assert.deepEqual(await sent(), [], `${label}: too early approves none`);
        const box = await button("Approve once").boundingBox();
        assert.ok(box);
        const at = [box.x + box.width / 2, box.y + box.height / 2];
        await page.mouse.dblclick(...at);
        await page.getByText("1 of 2", { exact: true }).waitFor();
        const answers = await sent();
        assert.equal(answers.length, 1, `${label}: two clicks, one approval`);
        assert.equal(answers[0].decision, "approve");
        assert.equal(answers[0].fingerprint, "f".repeat(64));
        await page.close();
      }

      // The keyboard's whole path, and every key that must not approve.
      {
        const { page, button, sent, ready, focused } =
          await open("ApprovalCommand");
        await ready();
        await page.locator("textarea").focus();
        await page.keyboard.press("Shift+Tab");
        assert.equal(
          await focused(),
          "Deny",
          `${label}: Shift+Tab lands on Deny`,
        );
        await page.keyboard.press("Escape");
        assert.equal(await focused(), "message");
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("ArrowLeft");
        assert.equal(await focused(), "Approve once");
        for (const key of [
          "Control+Enter",
          "Meta+Enter",
          "Alt+Enter",
          "Control+Space",
          "Control+1",
          "y",
        ])
          await page.keyboard.press(key);
        assert.deepEqual(await sent(), [], `${label}: no other key approves`);
        await page.keyboard.press("Tab");
        assert.equal(await focused(), "message");
        assert.equal(await button("Approve once").count(), 1);
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("Enter");
        await page.locator(".parakeet-approval").waitFor({ state: "detached" });
        assert.deepEqual(
          (await sent()).map(({ decision }) => decision),
          ["approve"],
        );
        assert.equal(await focused(), "message", `${label}: focus comes back`);
        await page.close();
      }

      // On the card a number presses its button; in the reason it is text.
      {
        const { page, card, button, sent, ready, focused } =
          await open("ApprovalCommand");
        await ready();
        await page.locator("textarea").focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("k");
        assert.equal(await focused(), "Approve once");
        await page.keyboard.press("j");
        assert.equal(await focused(), "Deny");
        await page.keyboard.press("2");
        await page.keyboard.type("1 j k 2");
        assert.equal(await card.getByRole("textbox").inputValue(), "1 j k 2");
        await page.keyboard.press("Escape");
        await ready();
        assert.equal(await button("Approve once").count(), 1);
        assert.deepEqual(await sent(), []);
        await page.keyboard.press("1");
        await card.waitFor({ state: "detached" });
        assert.deepEqual(
          (await sent()).map(({ decision }) => decision),
          ["approve"],
        );
        await page.close();
      }

      // Deny asks why, and Approve is away while it does.
      {
        const { page, card, button, sent, shot } =
          await open("ApprovalAppWrite");
        await shot("approval-app-write");
        await button("Deny").click();
        assert.equal(await button("Approve once").count(), 0);
        await page.keyboard.type("Use the pond file");
        await shot("approval-why-not");
        await page.keyboard.press("Escape");
        assert.equal(await button("Approve once").count(), 1);
        await button("Deny").click();
        assert.equal(
          await card.getByRole("textbox").inputValue(),
          "Use the pond file",
        );
        await page.keyboard.press("Enter");
        await card.waitFor({ state: "detached" });
        const [answer] = await sent();
        assert.equal(answer.decision, "deny");
        assert.equal(answer.denialNote, "Use the pond file");
        await page.close();
      }

      // A long command is cut, and Approve is there all the same.
      {
        const { page, card, button, sent, shot, ready } = await open(
          "ApprovalLongCommand",
        );
        await ready();
        await shot("approval-long");
        await button("Show all").click();
        assert.match(await card.innerText(), /bed %s' 12 >> garden\.txt/u);
        await shot("approval-long-shown");
        assert.deepEqual(await sent(), []);
        await page.close();
        const closed = await open("ApprovalLongCommand");
        await closed.ready();
        await closed.button("Approve once").click();
        await closed.card.waitFor({ state: "detached" });
        assert.deepEqual(
          (await closed.sent()).map(({ decision }) => decision),
          ["approve"],
          `${label}: one press approves the closed card`,
        );
        await closed.page.close();
      }
      {
        const { page, card, button, shot } = await open("ApprovalLongPath");
        if ((await button("Show all").count()) > 0)
          await button("Show all").click();
        assert.ok(
          (await card.innerText()).includes(
            `/workspace/${"notes/".repeat(60)}../../.ssh/authorized_keys`,
          ),
          `${label}: the whole path is on the card`,
        );
        const wide = await card
          .locator(".parakeet-approval-content")
          .evaluate((node) => node.scrollWidth > node.clientWidth + 1);
        assert.equal(wide, false, `${label}: the path wraps`);
        await shot("approval-long-path");
        await page.close();
      }
      {
        const { page, card } = await open("ApprovalShellCharacters");
        assert.ok(
          (await card.innerText()).includes("echo `rm -rf ~/w` \\\\server"),
          `${label}: shell punctuation stays literal`,
        );
        await page.close();
      }
      {
        const { page, button, shot } = await open("ApprovalTooBig");
        assert.equal(await button("Approve once").count(), 1);
        assert.equal(await button("Deny").count(), 1);
        await shot("approval-too-big");
        await page.close();
      }

      // Always allow is a second step, and leaving it sends nothing.
      {
        const { page, button, sent, shot, ready } =
          await open("ApprovalCommand");
        assert.equal(await button("Always allow…").count(), 1);
        await ready();
        await shot("approval-closed");
        await button("Details").click();
        assert.equal(await button("Always allow…").count(), 1);
        await shot("approval-details");
        await button("Always allow…").click();
        await shot("approval-always-allow");
        assert.equal(await button("Approve once").count(), 0);
        await button("Back").click();
        assert.deepEqual(await sent(), []);
        await page.close();
      }
      {
        const { page, card, shot, ready } = await open("ApprovalSeveral");
        await ready();
        await shot("approval-several");
        await card
          .getByRole("button", { name: "Next request", exact: true })
          .click();
        await card.getByText("2 of 3", { exact: true }).waitFor();
        await page.close();
      }
      await context.close();
      log(`approval card proof passed: ${label}`);
    }
} finally {
  await browser?.close();
  server?.close();
  await rm(stateRoot, { recursive: true, force: true });
}
