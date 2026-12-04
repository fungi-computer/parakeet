import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";
import ts from "typescript";

const src = resolve(import.meta.dirname, "../src");

/** Static imports and re-exports, excluding TypeScript's type-only declarations. */
function moduleSpecifier(statement: ts.Statement): ts.Expression | undefined {
  if (
    ts.isImportDeclaration(statement) &&
    statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword
  )
    return statement.moduleSpecifier;
  if (ts.isExportDeclaration(statement) && !statement.isTypeOnly)
    return statement.moduleSpecifier;
  return undefined;
}

/** The files a module pulls in at runtime, decoded by TypeScript's parser. */
function runtimeImports(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
  );
  return source.statements.flatMap((statement) => {
    const specifier = moduleSpecifier(statement);
    if (
      !specifier ||
      !ts.isStringLiteral(specifier) ||
      !specifier.text.startsWith(".")
    )
      return [];
    const base = resolve(dirname(file), specifier.text.replace(/\.js$/u, ""));
    return [base + ".ts", base + ".tsx"].filter(existsSync);
  });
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

it("keeps the conversation view from loading the opener and its streaming client before selection", () => {
  const graph = reachable(resolve(src, "conversation-view.ts"));
  expect(graph.has(resolve(src, "conversation-opening.ts"))).toBe(false);
});
