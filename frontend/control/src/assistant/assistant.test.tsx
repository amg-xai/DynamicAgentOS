// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeedbackProvider } from "@/lib/feedback";
import { Avatar, Avatar2D, AvatarCredit } from "./Avatar";
import { Composer, Thread } from "./Chat";
import { askStream, type AssistantStatus, type StreamEvent } from "./client";
import { statusLine } from "./Panel";
import { AssistantProvider, useAssistant } from "./store";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

const sse = (events: [string, object][]) => events.map(([k, d]) => `event: ${k}\ndata: ${JSON.stringify(d)}\n\n`).join("");

function streamResponse(text: string, splitAt: number[] = []) {
  const bytes = new TextEncoder().encode(text);
  const cuts = [0, ...splitAt, bytes.length];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < cuts.length - 1; i++) controller.enqueue(bytes.slice(cuts[i], cuts[i + 1]));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const DONE = {
  text: "Approve is a hold button: press and hold it for 1.5 seconds.",
  mode: "faq",
  intent: "question",
  sources: [{ id: "c1", label: "AgentOS FAQ · Why does nothing happen when I click Approve?", link: "#/help/hold", kind: "faq", excerpt: "Approve is a hold button" }],
  actions: [{ kind: "faq", label: "Open in Help", link: "#/help/hold" }],
  suggestions: ["Why are there two approvals for some missions?"],
  note: "",
  conversation_id: "conv-1",
  message_id: "msg-1",
  latency_ms: 12,
};

describe("assistant stream", () => {
  it("reads events even when the network splits them mid-event", async () => {
    const text = sse([
      ["status", { state: "thinking", conversation_id: "conv-1" }],
      ["token", { text: "Approve is " }],
      ["token", { text: "a hold button." }],
      ["done", DONE],
    ]);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(streamResponse(text, [7, 40, 41, 90]));
    const seen: StreamEvent[] = [];
    await askStream("approve?", null, (e) => seen.push(e));
    expect(seen.map((e) => e.type)).toEqual(["status", "token", "token", "done"]);
    expect(seen[3]).toMatchObject({ type: "done", answer: { mode: "faq", conversation_id: "conv-1" } });
  });

  it("reports a rate limit as a readable error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ detail: "Too many questions in a minute; wait a moment and ask again." }), { status: 429 }));
    const seen: StreamEvent[] = [];
    await askStream("hi", null, (e) => seen.push(e));
    expect(seen).toEqual([{ type: "error", message: "Too many questions in a minute; wait a moment and ask again." }]);
  });
});

describe("status line", () => {
  const base: AssistantStatus = {
    mode: "live",
    model: { ready: true, reason: "", left: 20, total: 26 },
    index: { state: "semantic", semantic: true, embedding_model: "bge", chunks: 260, by_kind: {}, error: "" },
    can_admin: true,
    voice: { provider: "browser", reason: "" },
    avatar: null,
  };
  it("says what the assistant can really do", () => {
    expect(statusLine(base).text).toBe("AI answers from the docs · 20/26 left");
    expect(statusLine({ ...base, mode: "demo" }).text).toBe("Offline demo · answers straight from the docs");
    expect(statusLine({ ...base, model: { ready: false, reason: "No assistant model budget yet.", left: 0, total: 0 } }).text).toBe("Answers from the docs · No assistant model budget yet.");
    expect(statusLine({ ...base, index: { ...base.index, state: "keyword", semantic: false } }).text).toContain("loading semantic search");
  });
});

function AvatarProbe() {
  const { avatar } = useAssistant();
  return <span data-testid="avatar">{avatar}</span>;
}

describe("asking through the UI", () => {
  it("shows the answer, its source and moves the avatar through real states", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/assistant/ask")) {
        await gate; // hold the answer so "thinking" is observable
        return streamResponse(sse([["status", { state: "thinking", conversation_id: "conv-1" }], ["token", { text: DONE.text }], ["done", DONE]]));
      }
      return new Response(JSON.stringify(url.endsWith("/suggestions") ? [] : {}), { status: 200 });
    });
    render(
      <FeedbackProvider>
        <AssistantProvider>
          <AvatarProbe />
          <Thread />
          <Composer />
        </AssistantProvider>
      </FeedbackProvider>,
    );
    fireEvent.change(screen.getByLabelText("Ask the AgentOS assistant"), { target: { value: "Why does approve do nothing?" } });
    fireEvent.click(screen.getByLabelText("Send"));
    expect(screen.getByTestId("avatar").textContent).toBe("thinking");
    expect(screen.getByText("Why does approve do nothing?")).toBeTruthy();
    await act(async () => release());
    await waitFor(() => expect(screen.getByText(DONE.text)).toBeTruthy());
    expect(screen.getByText("From the FAQ")).toBeTruthy();
    expect(screen.getByTitle(`Open ${DONE.sources[0].label}`)).toBeTruthy();
    expect(screen.getByText("Open in Help →")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("success"));
  });
});

describe("avatar fallback", () => {
  it("draws the 2D avatar with the state's look when 3D is off", () => {
    const { container } = render(<Avatar2D state="thinking" size={40} />);
    expect(container.querySelector("svg.avatar2d-thinking")).toBeTruthy();
    cleanup();
    // jsdom has no WebGL: the full avatar must fall back to 2D, with a spoken status.
    render(<Avatar state="listening" />);
    expect(screen.getByRole("img", { name: "Assistant: Listening…" })).toBeTruthy();
    expect(screen.getByText("Assistant: Listening…")).toBeTruthy();
  });

  it("credits a custom model as its licence asks, and falls back without WebGL", () => {
    const model = { file: "suit.glb", size: 1, title: "Suit | Rigged", author: "Jo Maker (https://example.com/jo)", license: "CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)", source: "https://example.com/suit" };
    render(<AvatarCredit model={model} />);
    const link = screen.getByRole("link", { name: "Suit | Rigged" });
    expect(link.getAttribute("href")).toBe("https://example.com/suit");
    expect(screen.getByText(/by Jo Maker · CC-BY-4.0/)).toBeTruthy();
    cleanup();
    render(<Avatar state="speaking" model={model} />);
    expect(screen.getByRole("img", { name: "Assistant: Answering" })).toBeTruthy();
  });
});

describe("spoken answers", () => {
  it("falls back to a lower, slower browser voice when ElevenLabs is unavailable", async () => {
    const spoken: { text: string; pitch: number; rate: number }[] = [];
    class Utterance {
      voice = null;
      lang = "";
      pitch = 1;
      rate = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onboundary: (() => void) | null = null;
      constructor(public text: string) {}
    }
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: { getVoices: () => [], cancel: vi.fn(), speak: (u: Utterance) => spoken.push({ text: u.text, pitch: u.pitch, rate: u.rate }) },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ detail: "quota" }), { status: 502 }));
    const { speak } = await import("./voice");
    const ok = await speak("Run `agentos serve` now.", { onStart: () => undefined, onEnd: () => undefined }, "elevenlabs");
    expect(ok).toBe(true);
    expect(spoken).toEqual([{ text: "Run agentos serve now.", pitch: 0.78, rate: 0.94 }]);
    vi.unstubAllGlobals();
  });
});
