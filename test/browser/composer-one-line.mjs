import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

// The shared shell, not an App override, decides an empty draft is one line.
const css = await readFile(
  resolve(import.meta.dirname, "../../dist/styles.css"),
  "utf8",
);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 480, height: 600 } });
  await page.setContent(
    `<!doctype html><style>${css}</style><div class="parakeet-composer-shell" style="width:420px"><div class="caps-composer-input"><textarea rows="1"></textarea></div></div>`,
  );
  const field = page.locator("textarea");
  const measure = () =>
    field.evaluate((node) => ({
      minHeight: globalThis.getComputedStyle(node).minHeight,
      height: node.getBoundingClientRect().height,
    }));
  const empty = await measure();
  assert.equal(empty.minHeight, "0px", "the shell sets no height floor");
  assert.ok(empty.height <= 40, `empty draft is one line: ${empty.height}px`);
  await field.fill("one\ntwo\nthree\nfour");
  await field.evaluate((node) => {
    node.style.height = "auto";
    node.style.height = `${String(node.scrollHeight)}px`;
  });
  const grown = await measure();
  assert.ok(grown.height > empty.height, "text grows the field");
} finally {
  await browser.close();
}
