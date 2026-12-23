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
        await story("composer--approval-app-write", ".parakeet-decision");
        const approvalLayout = async (label) => {
          const card = page.locator(".parakeet-decision");
          const list = card.locator(".parakeet-decision-list");
          await list.focus();
          const selected = await list.locator('[aria-selected="true"]').count();
          const captions = await list.getByRole("option").allTextContents();
          const disabled = await card
            .getByRole("button", { name: "Send", exact: true })
            .isDisabled();
          check(
            `${width}/${theme}/${label}: approval neither recommends nor preselects`,
            () => {
              assert.equal(selected, 0);
              assert.ok(
                captions.every((value) => !value.includes("(recommended)")),
              );
              assert.equal(disabled, true);
            },
          );
          await list.press("Enter");
          assert.equal(await card.count(), 1);
          assert.equal(await list.locator('[aria-selected="true"]').count(), 0);
          const geometry = await list.evaluate((node) => {
            const box = node.getBoundingClientRect();
            const fact = node.parentElement.querySelector(
              "ul.list .list-row > span",
            );
            const factLeft = fact.getBoundingClientRect().left;
            const padding = parseFloat(
              globalThis.getComputedStyle(node.parentElement).paddingLeft,
            );
            return {
              left: box.left,
              top: box.top,
              factLeft,
              padding,
              rows: [...node.querySelectorAll('[role="option"]')].map((row) => {
                const rect = row.getBoundingClientRect(),
                  text = row
                    .querySelector(":scope > span")
                    .getBoundingClientRect();
                return {
                  height: rect.height,
                  left: text.left,
                  top: text.top,
                  bottom: text.bottom,
                  rowTop: rect.top,
                  rowBottom: rect.bottom,
                };
              }),
            };
          });
          check(
            `${width}/${theme}/${label}: choices have matching inner padding and centred 32px rows`,
            () => {
              for (const row of geometry.rows) {
                assert.equal(row.height, 32);
                assert.ok(
                  Math.abs(row.left - geometry.factLeft) <= 1,
                  JSON.stringify(geometry),
                );
                assert.ok(
                  row.left - geometry.left >= geometry.padding,
                  JSON.stringify(geometry),
                );
                assert.ok(
                  Math.abs(
                    row.top - row.rowTop - (row.rowBottom - row.bottom),
                  ) <= 1,
                  JSON.stringify(row),
                );
              }
              assert.ok(
                geometry.rows[0].top - geometry.top >= geometry.padding,
                JSON.stringify(geometry),
              );
            },
          );
        };
        await approvalLayout("app-write");
        const copy = await page
          .locator(".parakeet-decision-content > ul.list")
          .first()
          .textContent();
        check(
          `${width}/${theme}: App write shows What, file, Effect in that order`,
          () => {
            const what = copy.indexOf("What"),
              file = copy.indexOf("garden.md"),
              effect = copy.indexOf("Effect");
            assert.ok(what >= 0 && file > what && effect > file, copy);
            assert.ok(
              !copy.includes("Host action") && !copy.includes("Host effect"),
            );
          },
        );
        for (const name of [
          "composer--approval-takeover",
          "composer--question-takeover",
        ]) {
          await story(name, ".parakeet-decision");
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
            `${width}/${theme}/${name}: full inset focus outline fits the scroll area`,
            () => {
              assert.equal(geometry.offset, "-1px");
              assert.equal(geometry.width, "1px");
              assert.ok(
                geometry.left >= geometry.parentLeft &&
                  geometry.right <= geometry.parentRight,
              );
            },
          );
          if (name.endsWith("approval-takeover")) {
            await approvalLayout("command");
            const command = await page
              .locator(".parakeet-decision-content > div > p")
              .first()
              .textContent();
            check(`${width}/${theme}: command punctuation stays literal`, () =>
              assert.equal(command, "Allow `git add hello.js`?"),
            );
          }
        }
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
  "PASS conversation approval facts, literal commands, complete focus outlines and neutral emphasis at 390/1440 light/dark",
);
