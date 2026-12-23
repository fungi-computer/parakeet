import assert from "node:assert/strict";
import process from "node:process";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { log } from "node:console";
import { chromium } from "playwright";
import {
  launchIsolatedChromium,
  portsOf,
} from "../../../../tooling/proof-runner/isolated-chromium.mjs";

const origin = process.env.PARAKEET_WORKBENCH_URL;
if (!origin) throw new Error("PARAKEET_WORKBENCH_URL is required");
const output = process.env.APPROVAL_SECURITY_PICTURES;
if (output) await mkdir(output, { recursive: true });
const showEnd = async (scroller, suffix) => {
  await scroller.scrollIntoViewIfNeeded();
  const layout = await scroller.evaluate((node, text) => {
    const walker = globalThis.document.createTreeWalker(
      node,
      globalThis.NodeFilter.SHOW_TEXT,
    );
    let found;
    for (
      let leaf = walker.nextNode();
      leaf !== null;
      leaf = walker.nextNode()
    ) {
      const at = leaf.textContent.lastIndexOf(text);
      if (at < 0) continue;
      const range = globalThis.document.createRange();
      range.setStart(leaf, at);
      range.setEnd(leaf, at + text.length);
      found = range;
    }
    if (found === undefined) return { visible: false };
    const bounds = node.getBoundingClientRect();
    node.scrollTop +=
      found.getBoundingClientRect().top - bounds.top - bounds.height / 2;
    const end = found.getBoundingClientRect();
    return {
      visible: end.top >= bounds.top - 1 && end.bottom <= bounds.bottom + 1,
      top: end.top,
      bottom: end.bottom,
      viewportTop: bounds.top,
      viewportBottom: bounds.bottom,
    };
  }, suffix);
  assert.equal(
    layout.visible,
    true,
    `The end ${suffix} is readable in Details: ${JSON.stringify(layout)}`,
  );
};
const browser = await launchIsolatedChromium(chromium, portsOf(origin));
try {
  for (const width of [1440, 390])
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({
        viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      try {
        const story = async (name) => {
          await page.goto(
            `${origin}/?story=parakeet--composer--${name}&mode=preview&theme=${theme}`,
            { waitUntil: "networkidle" },
          );
          await page.locator(".parakeet-decision").waitFor();
          await page.evaluate(() => globalThis.document.fonts.ready);
        };
        const shot = async (name) => {
          if (output)
            await page.screenshot({
              path: resolve(output, `${name}-${width}-${theme}.png`),
              animations: "disabled",
            });
        };
        await story("approval-shell-characters");
        const title = page
          .locator(".parakeet-decision-content > div > p")
          .first();
        assert.equal(
          await title.textContent(),
          "Allow echo `rm -rf ~/w` \\\\server?",
        );
        await shot("01-literal-command");
        const card = page.locator(".parakeet-decision");
        const reason = card.getByRole("textbox", {
          name: "Deny and say why…",
          exact: true,
        });
        await reason.fill("Use the sandbox instead");
        await reason.press("Escape");
        const list = card.getByRole("listbox");
        await list.press("Enter");
        assert.equal(await list.locator('[aria-selected="true"]').count(), 0);
        assert.equal(
          await card
            .getByRole("button", { name: "Send", exact: true })
            .isDisabled(),
          true,
        );
        assert.equal(await reason.inputValue(), "Use the sandbox instead");
        await story("approval-long-path");
        const path = page
          .locator(".parakeet-decision-content > ul.list")
          .first();
        assert.ok(
          (await path.textContent()).includes('../../.ssh/authorized_keys"'),
        );
        await shot("02-path-ends");
        await page.getByText("Details", { exact: true }).click();
        const details = page.locator(".parakeet-prompt-details");
        assert.ok(
          (await details.textContent()).includes(
            "/workspace/" + "notes/".repeat(60) + "../../.ssh/authorized_keys",
          ),
        );
        await showEnd(details, "../../.ssh/authorized_keys");
        await shot("03-path-details");
        await story("approval-long-command");
        await page.getByText("Details", { exact: true }).click();
        const complete = page.locator(".parakeet-prompt-details");
        assert.ok(
          (await complete.textContent()).includes("/important/end.txt"),
        );
        const overflow = await complete.evaluate(
          (node) => node.scrollWidth > node.clientWidth + 1,
        );
        assert.equal(overflow, false, "the full command wraps inside Details");
        await showEnd(complete, "/important/end.txt");
        await shot("04-command-details");
      } finally {
        await page.close();
      }
    }
} finally {
  await browser.close();
}
log(
  "PASS literal approval punctuation, Escape requires a fresh choice, and complete paths/commands at 1440/390 light/dark",
);
