import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { FeedbackProvider } from "./lib/feedback";
import { PerfProvider } from "./lib/perf";
import "./index.css";
import { applyTheme } from "./lib/theme";

applyTheme(); // before the first render: no flash of the wrong theme

// After an update the old page may ask for a code chunk that no longer exists: reload once
// to pick up the new build (a guard stops a reload loop if the chunk is truly missing).
window.addEventListener("vite:preloadError", (event) => {
  if (sessionStorage.getItem("agentos.reloaded") === location.href) return;
  event.preventDefault();
  sessionStorage.setItem("agentos.reloaded", location.href);
  location.reload();
});
window.setTimeout(() => sessionStorage.removeItem("agentos.reloaded"), 10_000);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PerfProvider>
      <FeedbackProvider>
        <App />
      </FeedbackProvider>
    </PerfProvider>
  </StrictMode>,
);
