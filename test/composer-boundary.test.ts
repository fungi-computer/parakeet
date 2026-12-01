import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";

const src = resolve(import.meta.dirname, "../src");

/** The files a module pulls in at runtime: relative imports that are not type-only. */
function runtimeImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found: string[] = [];
  for (const match of text.matchAll(
    /^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.{1,2}\/[^"]+)\.js";/gmu,
  )) {
    const base = resolve(dirname(file), match[1] ?? "");
    for (const extension of [".ts", ".tsx"])
      if (existsSync(base + extension)) found.push(base + extension);
  }
  return found;
}

function reachable(start: string): Set<string> {
  const seen = new Set<string>();
  const queue = [start];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...runtimeImports(file));
  }
  return seen;
}

it("keeps the composer hook from loading the conversation, its timeline builder or acorn", () => {
  // A chat's greeting and input read only the composer: if this module graph
  // reaches the conversation or the timeline, every chat pays for them again.
  const graph = [...reachable(resolve(src, "composer.ts"))].map((file) =>
    file.slice(src.length + 1),
  );
  expect(graph).toContain("conversation-scope.ts");
  for (const heavy of [
    "conversation.tsx",
    "core/build-timeline.ts",
    "core/tool-view.ts",
    "core/execute-call.ts",
  ])
    expect(graph).not.toContain(heavy);
});
