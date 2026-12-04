import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  RetriedCallsContext,
  ToolGroup,
} from "../../src/components/ToolGroup.js";
import {
  initialToolDisclosure,
  toggleDisclosure,
  toolGroup,
} from "../../src/core/tool-groups.js";
import type { ToolItem } from "../../src/store/types.js";

// Exercise the real projection, line markup and shared Show-more disclosure.
const scripts = [
  [
    "// private-comment-value",
    'const token = "ghp_' + "a".repeat(36) + '";',
    "const a = await env.first();",
    "const b = await env.second();",
    "const c = await env.third();",
    "const d = await env.fourth();",
    "const r = await env.missing({token});",
    "return r;",
  ].join("\n"),
  'return await env.computers.Home.bash({command: "printf fixture-command"});',
];
const groups = scripts.map((code, index) => {
  const id = `failed-${String(index)}`;
  const item: ToolItem = {
    kind: "tool",
    id,
    name: "execute",
    args: { code },
    status: "error",
    result: {
      role: "toolResult",
      toolCallId: id,
      toolName: "execute",
      isError: true,
      timestamp: 1,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            stdout: Array.from(
              { length: 20 },
              (_, line) => `output ${String(line)}`,
            ).join("\n"),
            stderr: "Unknown operation: missing",
            exitCode: 1,
          }),
        },
      ],
    },
  };
  return toolGroup([item]);
});

const firstFailure = groups[0]?.tools[0];
if (firstFailure?.result === undefined)
  throw new Error("Missing failed fixture call");
const laterCall = (id: string): ToolItem => ({
  kind: "tool",
  id,
  name: "execute",
  args: { code: "return await env.forage.search();" },
  status: "completed",
  result: {
    role: "toolResult",
    toolCallId: id,
    toolName: "execute",
    isError: false,
    timestamp: 2,
    content: [{ type: "text", text: "[]" }],
  },
});
// A successful tail supersedes the first failure; folded groups show only the tail.
const fourCalls = toolGroup([
  {
    ...firstFailure,
    id: "hidden-failure",
    result: { ...firstFailure.result, toolCallId: "hidden-failure" },
  },
  laterCall("later-1"),
  laterCall("later-2"),
  laterCall("later-3"),
]);

function Fixture() {
  const scene = document.getElementById("root")?.getAttribute("data-scene");
  const shown =
    scene === "group"
      ? [fourCalls]
      : scene === "mixed"
        ? [fourCalls, ...groups]
        : groups;
  const [disclosure, setDisclosure] = useState(initialToolDisclosure);
  return (
    <>
      <p>What brings you here?</p>
      <label>
        Message
        <textarea />
      </label>
      <RetriedCallsContext.Provider
        value={new Set(["failed-0", "failed-1", "hidden-failure"])}
      >
        {shown.map((group) => (
          <ToolGroup
            key={group.id}
            group={group}
            disclosure={disclosure}
            onToggle={(id, defaultOpen) => {
              setDisclosure((state) =>
                toggleDisclosure(state, id, defaultOpen),
              );
            }}
          />
        ))}
      </RetriedCallsContext.Provider>
    </>
  );
}
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(<Fixture />);
