import process from "node:process";
import console from "node:console";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";
const origin = process.env.PARAKEET_WORKBENCH_URL;
if (!origin) throw new Error("PARAKEET_WORKBENCH_URL is required");
const failures = [];
const check = (label, fn) => {
  try {
    fn();
  } catch (error) {
    failures.push(new Error(label, { cause: error }));
    console.error(label, error);
  }
};
const browser = await launchIsolatedChromium(chromium, portsOf(origin));
try {
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        reducedMotion: "reduce",
        colorScheme: theme,
      });
      const story = async (name, ready) => {
        await page.goto(
          `${origin}/?story=parakeet--${name}&mode=preview&theme=${theme}`,
          { waitUntil: "networkidle" },
        );
        await page.locator(ready).first().waitFor();
        await page.evaluate(() => globalThis.document.fonts.ready);
      };
      try {
        await story("composer--question-takeover", ".parakeet-decision");
        const list = page.locator(".parakeet-decision-list");
        await list.focus();
        const geometry = await list.evaluate((node) => {
          const r = node.getBoundingClientRect(),
            p = node.parentElement.getBoundingClientRect(),
            s = globalThis.getComputedStyle(node);
          return {
            left: r.left,
            right: r.right,
            parentLeft: p.left,
            parentRight: p.right,
            offset: s.outlineOffset,
            width: s.outlineWidth,
          };
        });
        check(
          `${width}/${theme}: full inset focus outline fits the scroll area`,
          () => {
            assert.equal(geometry.offset, "-1px");
            assert.equal(geometry.width, "1px");
            assert.ok(
              geometry.left >= geometry.parentLeft &&
                geometry.right <= geometry.parentRight,
            );
          },
        );
        const questionChoices = await page
          .locator(".parakeet-decision-list")
          .getByRole("option")
          .allTextContents();
        check(
          `${width}/${theme}: Agent questions keep their recommendation`,
          () => assert.ok(questionChoices[0]?.includes("(recommended)")),
        );
        await story("transcript--markdown", ".markdown-renderer strong");
        const emphasis = await page
          .locator(".markdown-renderer strong")
          .first()
          .evaluate((node) => ({
            color: globalThis.getComputedStyle(node).color,
            parent: globalThis.getComputedStyle(node.parentElement).color,
            weight: globalThis.getComputedStyle(node).fontWeight,
          }));
        check(`${width}/${theme}: bold stays neutral and remains bold`, () => {
          assert.equal(emphasis.color, emphasis.parent);
          assert.ok(Number(emphasis.weight) >= 600);
        });
      } finally {
        await page.close();
      }
    }
} finally {
  await browser.close();
}
if (failures.length)
  throw new AggregateError(failures, "Conversation polish regressions");
console.log(
  "PASS conversation complete focus outlines and neutral emphasis at 390/1440 light/dark",
);
