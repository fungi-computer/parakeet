import { createRoot } from "react-dom/client";

import {
  ApprovalAppWrite,
  ApprovalCommand,
  ApprovalLongCommand,
  ApprovalLongPath,
  ApprovalSeveral,
  ApprovalShellCharacters,
  ApprovalTooBig,
} from "../../workbench/composer.stories.js";

// The approval stories hold the real composer over the real session store.
const root = document.querySelector<HTMLElement>("#root");
if (root === null) throw new Error("approval fixture root is missing");
const pages = new Map(
  Object.entries({
    ApprovalAppWrite,
    ApprovalCommand,
    ApprovalLongCommand,
    ApprovalLongPath,
    ApprovalSeveral,
    ApprovalShellCharacters,
    ApprovalTooBig,
  }),
);
const name = new URLSearchParams(globalThis.location.search).get("story");
const Page = pages.get(name ?? "");
if (Page === undefined) throw new Error(`No story ${name ?? ""}`);
createRoot(root).render(<Page />);
