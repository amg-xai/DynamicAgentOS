import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { FeedbackProvider } from "./lib/feedback";
import { PerfProvider } from "./lib/perf";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PerfProvider>
      <FeedbackProvider>
        <App />
      </FeedbackProvider>
    </PerfProvider>
  </StrictMode>,
);
