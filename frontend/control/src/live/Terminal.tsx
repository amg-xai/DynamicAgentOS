// What an agent's model is writing, as it writes it. Text only (never HTML), lightly coloured
// as JSON, auto-scrolled while streaming. A rejected stream stays visible but struck through:
// it was never used.
import { useEffect, useRef } from "react";
import type { LiveText } from "./useLive";

const SHOWN = 3_000; // characters rendered; the full text stays in state

type Token = { text: string; kind: "key" | "string" | "number" | "punct" | "plain" };

/** Splits streamed (possibly incomplete) JSON into coloured tokens. Exported for tests. */
export function tokenize(source: string): Token[] {
  const out: Token[] = [];
  const re = /("(?:[^"\\]|\\.)*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],])|([^"{}[\],\d-]+|-)/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    if (m[1]) {
      out.push({ text: m[1], kind: m[2] ? "key" : "string" });
      if (m[2]) out.push({ text: m[2], kind: "punct" });
    } else if (m[3]) out.push({ text: m[3], kind: "number" });
    else if (m[4]) out.push({ text: m[4], kind: "punct" });
    else out.push({ text: m[0], kind: "plain" });
    if (m[0] === "") re.lastIndex++;
  }
  return out;
}

/** Display only: JSON string escapes (\n, \t, \", \\) shown as the characters they stand for. */
export function unescape(text: string): string {
  return text.replace(/\\(["\\/nrt])/g, (_, c: string) => ({ n: "\n", r: "", t: "  " })[c] ?? c);
}

const COLOR: Record<Token["kind"], string> = {
  key: "text-cyan-300",
  string: "text-emerald-200",
  number: "text-amber-300",
  punct: "text-slate-500",
  plain: "text-slate-300",
};

export default function Terminal({ live, accent }: { live: LiveText; accent: string }) {
  const box = useRef<HTMLPreElement>(null);
  const streaming = live.state === "streaming";
  useEffect(() => {
    if (streaming && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [live.text, streaming]);
  const cut = live.text.length > SHOWN;
  const text = cut ? live.text.slice(-SHOWN) : live.text;
  return (
    <div className="relative">
      <pre
        ref={box}
        className={`live-scan max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-white/5 bg-black/55 p-2.5 font-mono text-[10.5px] leading-[1.45] ${live.state === "rejected" ? "line-through decoration-rose-400/60 opacity-60" : ""}`}
        aria-live="off"
        aria-label={`Model output, ${live.state}`}
      >
        {(cut || live.gap) && <span className="text-slate-600">… </span>}
        {tokenize(text).map((t, i) => (
          <span key={i} className={COLOR[t.kind]}>
            {t.kind === "string" ? unescape(t.text) : t.text}
          </span>
        ))}
        {streaming && <span className="live-caret" style={{ color: accent }} />}
      </pre>
    </div>
  );
}
