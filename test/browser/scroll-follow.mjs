/* global Event, WheelEvent, queueMicrotask, requestAnimationFrame */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { build } from "esbuild";
import { chromium, devices, webkit } from "playwright";
import { z } from "zod";

// While an answer streams, the chat follows its newest message at every window
// size, and a reader who scrolls up is never taken back.
// CI has Chromium only, so touch there is real; run it in WebKit with: node scroll-follow.mjs webkit
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const isChromium = engine === chromium;
const packageRoot = resolve(import.meta.dirname, "../..");
const stateRoot = await mkdtemp(resolve(tmpdir(), "parakeet-scroll-"));
const bundle = resolve(stateRoot, "entry.js");
let server;
let browser;

const place = (page) =>
  page.locator("[data-chat-scroller]").evaluate((node) => {
    const top = node.getBoundingClientRect().top;
    const row = [...node.querySelectorAll("[data-index]")].find(
      (element) => element.getBoundingClientRect().bottom > top + 1,
    );
    return {
      gap: node.scrollHeight - node.clientHeight - node.scrollTop,
      row: row?.dataset.parakeetId,
      offset: (row?.getBoundingClientRect().top ?? 0) - top,
    };
  });
const jump = (page) => page.getByRole("button", { name: "Jump to bottom" });

/**
 * A list left behind falls hundreds of pixels further back with every sample;
 * a slow browser that follows is at most a few lines late.
 */
async function follows(page, what) {
  for (let sample = 0; sample < 5; sample += 1) {
    await page.waitForTimeout(150);
    await page
      .waitForFunction(
        () => {
          const node = globalThis.document.querySelector(
            "[data-chat-scroller]",
          );
          return (
            node !== null &&
            node.scrollHeight - node.clientHeight - node.scrollTop <= 200
          );
        },
        undefined,
        { timeout: 5_000 },
      )
      .catch((cause) => {
        throw new Error(`${what}: the list does not follow`, { cause });
      });
  }
}

async function staysWithReader(page, what, leave) {
  await follows(page, `${what}, before`);
  // A busy browser may deliver the input late, and the button also shows for
  // a moment when the answer grows: wait until the reader is really away.
  const top = await page
    .locator("[data-chat-scroller]")
    .evaluate((node) => node.scrollTop);
  await leave();
  await page.waitForFunction(
    (from) => {
      const node = globalThis.document.querySelector("[data-chat-scroller]");
      return (
        node !== null &&
        (node.scrollTop < from ||
          node.scrollHeight - node.clientHeight - node.scrollTop > 200)
      );
    },
    top,
    { timeout: 5_000 },
  );
  await jump(page).waitFor({ timeout: 5_000 });
  await page.waitForTimeout(400);
  const before = await place(page);
  await page.waitForTimeout(800);
  const after = await place(page);
  assert.equal(after.row, before.row, `${what}: the reader was moved`);
  assert.ok(
    // One short row may arrive above the answer they are reading.
    Math.abs(after.offset - before.offset) <= 60,
    `${what}: moved from ${JSON.stringify(before)} to ${JSON.stringify(after)}`,
  );
  assert.ok(
    after.gap > before.gap,
    `${what}: nothing arrived below the reader`,
  );
  // The button is animated and may still be on its way back.
  await jump(page).waitFor({ timeout: 5_000 });
  await jump(page).click();
  // Off the button, so that the next wheel reaches the list.
  await page.mouse.move(195, 300);
  await follows(page, `${what}, after Jump to bottom`);
  process.stdout.write(`${engine.name()} ${what}: ok\n`);
}

try {
  await build({
    bundle: true,
    entryPoints: [resolve(import.meta.dirname, "scroll-follow-entry.tsx")],
    format: "esm",
    outfile: bundle,
    platform: "browser",
    target: "es2022",
  });
  const files = new Map([
    [
      "/",
      [
        "text/html",
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}</style><link rel="stylesheet" href="/styles.css"><main id="root"></main><script type="module" src="/entry.js"></script>',
      ],
    ],
    ["/entry.js", ["text/javascript", await readFile(bundle)]],
    [
      "/styles.css",
      ["text/css", await readFile(resolve(packageRoot, "dist/styles.css"))],
    ],
  ]);
  server = createServer((request, response) => {
    const file = files.get(new URL(request.url, "http://fixture").pathname);
    if (file === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": `${file[0]}; charset=utf-8` });
    response.end(file[1]);
  });
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  browser = await engine.launch({
    headless: true,
    ...(isChromium && { ignoreDefaultArgs: ["--hide-scrollbars"] }),
  });
  const open = async (options, search = "") => {
    const page = await browser.newPage(options);
    await page.goto(`http://127.0.0.1:${String(port)}/${search}`);
    await page
      .getByText(search === "" ? "Message 59." : "Message 299.")
      .waitFor();
    await page.evaluate(() => globalThis.__scrollProof.start());
    return page;
  };

  // A chat whose messages are already read opens at the newest one, also when
  // nothing is being written that would take the list there.
  for (const search of ["", "?long"]) {
    const reopened = await open(
      { viewport: { width: 1_134, height: 900 } },
      search,
    );
    await reopened.evaluate(() => {
      globalThis.__scrollProof.stop();
      globalThis.document
        .querySelector("[data-chat-scroller]")
        .setAttribute("data-before", "");
      globalThis.__scrollProof.reopen();
    });
    await reopened.locator("[data-chat-scroller]:not([data-before])").waitFor();
    await reopened.waitForTimeout(500);
    const { gap } = await place(reopened);
    assert.ok(
      gap <= 2,
      `reopened ${search}: ${String(gap)}px above the newest`,
    );
    await reopened.close();
  }
  process.stdout.write(`${engine.name()} opened again: ok\n`);

  const page = await open({ viewport: { width: 1_134, height: 900 } });
  const scroller = page.locator("[data-chat-scroller]");
  const box = await scroller.boundingBox();
  assert.ok(box !== null);
  const middle = [box.x + box.width / 2, box.y + box.height / 2];

  // First, while the thumb of a short chat is still long enough to take hold.
  if (isChromium)
    await staysWithReader(page, "scrollbar", async () => {
      const bar = await scroller.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        const width = node.offsetWidth - node.clientWidth;
        return { x: bounds.right - width / 2, bottom: bounds.bottom, width };
      });
      assert.ok(bar.width > 0, "the scrollbar takes no space");
      const thumb = await scroller.evaluate(
        (node) => (node.clientHeight * node.clientHeight) / node.scrollHeight,
      );
      await page.mouse.move(bar.x, bar.bottom - thumb / 2 - 2);
      await page.mouse.down();
      await page.mouse.move(bar.x, bar.bottom - thumb / 2 - 202, { steps: 8 });
      await page.mouse.up();
    });
  await staysWithReader(page, "wheel", async () => {
    await page.mouse.move(...middle);
    await page.mouse.wheel(0, -400);
  });
  // Each step is too small to leave the end by itself.
  await staysWithReader(page, "small wheel steps", async () => {
    for (let step = 0; step < 4; step += 1) {
      await page.mouse.wheel(0, -8);
      await page.waitForTimeout(60);
    }
  });
  for (const key of ["PageUp", "Home"])
    await staysWithReader(page, key, async () => {
      await scroller.evaluate((node) => {
        node.tabIndex = -1;
        node.focus({ preventScroll: true });
      });
      await page.keyboard.press(key);
    });
  // The reader moves right after the list wrote its position, before the
  // browser reports either.
  for (const [what, distance] of [
    ["at the list's own write", 300],
    // Up to 32px counts as the end, so this is about the smallest way off it.
    ["a small scroll at the list's own write", 60],
  ])
    await staysWithReader(page, what, () =>
      scroller.evaluate(
        (node, up) =>
          new Promise((done) => {
            const write = node.scrollTo;
            node.scrollTo = function scrollTo(...input) {
              write.apply(this, input);
              node.scrollTo = write;
              queueMicrotask(() => {
                node.dispatchEvent(
                  new WheelEvent("wheel", { bubbles: true, deltaY: -up }),
                );
                node.scrollTop -= up;
                done();
              });
            };
          }),
        distance,
      ),
    );

  // Following survives every change of the window's shape.
  for (let round = 0; round < 6; round += 1)
    for (const [width, height] of [
      [320, 900],
      [1_134, 900],
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await follows(page, `${String(width)}x${String(height)}`);
    }
  process.stdout.write(`${engine.name()} narrow and rotate: ok\n`);
  await page.close();

  // Messages arrive below a reader of older pages, who then jumps to them:
  // rows seen for the first time in that scroll never lie on each other.
  const paged = await open(
    { viewport: { width: 1_134, height: 900 } },
    "?paged",
  );
  await paged.evaluate(() => globalThis.__scrollProof.stop());
  await paged.mouse.move(...middle);
  await paged.waitForFunction(() => {
    const node = globalThis.document.querySelector("[data-chat-scroller]");
    node.scrollTop = 0;
    return node.querySelector('[data-parakeet-id="row-0"]') !== null;
  });
  await paged.evaluate(() => globalThis.__scrollProof.arrive());
  await paged.waitForTimeout(500);
  await jump(paged).click();
  await paged.getByText("Arrived 29.").waitFor();
  await paged.waitForTimeout(6_000);
  const overlaps = await paged
    .locator("[data-chat-scroller] [data-index]")
    .evaluateAll((nodes) => {
      const boxes = nodes
        .map((node) => node.getBoundingClientRect())
        .sort((a, b) => a.top - b.top);
      return boxes.filter(
        (box, index) => index > 0 && box.top < boxes[index - 1].bottom - 1,
      ).length;
    });
  assert.equal(overlaps, 0, `${String(overlaps)} rows lie on another row`);
  assert.ok((await place(paged)).gap <= 2, "Jump to bottom reaches the end");
  process.stdout.write(`${engine.name()} jump to rows that just arrived: ok\n`);
  await paged.close();

  const long = await open({ viewport: { width: 1_134, height: 900 } }, "?long");
  const longScroller = long.locator("[data-chat-scroller]");
  await long.mouse.move(...middle);
  await staysWithReader(long, "a very long chat, from its middle", async () => {
    await long.mouse.wheel(0, -400);
    await jump(long).waitFor();
    await longScroller.evaluate((node) => {
      node.scrollTop = node.scrollHeight / 2;
    });
  });
  for (const wait of [0, 100])
    await staysWithReader(
      long,
      `scroll up ${String(wait)} ms after Jump to bottom`,
      async () => {
        await long.mouse.wheel(0, -900);
        await jump(long).click();
        await long.mouse.move(...middle);
        if (wait > 0) await long.waitForTimeout(wait);
        await long.mouse.wheel(0, -500);
      },
    );
  await long.close();

  const phone = await open({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    // The list library treats iOS on its own terms.
    ...(!isChromium && { userAgent: devices["iPhone 15"].userAgent }),
  });
  if (isChromium) {
    const devtools = await phone.context().newCDPSession(phone);
    await staysWithReader(phone, "touch", async () => {
      const finger = (type, y) =>
        devtools.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: y === undefined ? [] : [{ x: 195, y }],
        });
      await finger("touchStart", 300);
      for (let y = 310; y <= 650; y += 10) {
        await finger("touchMove", y);
        await phone.waitForTimeout(16);
      }
      await finger("touchEnd");
    });
  } else {
    // Playwright cannot drag a finger in WebKit. This sends the events a finger
    // sends and moves the scroller with it; a real iPhone still has to prove
    // the browser's own scrolling and its momentum.
    await staysWithReader(phone, "touch, simulated", () =>
      phone.locator("[data-chat-scroller]").evaluate(async (node) => {
        const finger = (type, y) => {
          const event = new Event(type, { bubbles: true });
          const touches = y === undefined ? [] : [{ clientX: 195, clientY: y }];
          Object.defineProperty(event, "touches", { value: touches });
          node.dispatchEvent(event);
        };
        finger("touchstart", 300);
        for (let y = 310; y <= 650; y += 10) {
          finger("touchmove", y);
          node.scrollTop -= 10;
          await new Promise((done) => {
            requestAnimationFrame(done);
          });
        }
        finger("touchend");
      }),
    );
  }
} finally {
  await browser?.close();
  if (server?.listening)
    await new Promise((accept) => {
      server.close(accept);
    });
  await rm(stateRoot, { recursive: true, force: true });
}
