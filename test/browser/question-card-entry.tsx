import { createRoot } from "react-dom/client";
import { QuestionCardFixture } from "./question-card.fixture.js";
const root = document.querySelector<HTMLElement>("#root");
if (!root) throw new Error("Question fixture root is missing");
createRoot(root).render(<QuestionCardFixture />);
