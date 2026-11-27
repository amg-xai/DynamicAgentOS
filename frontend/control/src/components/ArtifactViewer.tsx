// Renders mission evidence: .md as Markdown, .csv as a table, .json pretty, .ics as sessions.
import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, type Artifact } from "@/api";
import { cn } from "@/lib/utils";
import { ErrorBox, JsonView, Mono } from "@/ui";

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function icsEvents(text: string) {
  const unfolded = text.replace(/\r?\n[ \t]/g, "");
  return unfolded
    .split("BEGIN:VEVENT")
    .slice(1)
    .map((block) => {
      const field = (name: string) => block.match(new RegExp(`^${name}[^:\\n]*:(.*)$`, "m"))?.[1]?.trim() ?? "";
      const when = (v: string) => (v.length >= 13 ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)} ${v.slice(9, 11)}:${v.slice(11, 13)}` : v);
      return { summary: field("SUMMARY").replace(/\\,/g, ",").replace(/\\n/g, " "), start: when(field("DTSTART")), end: when(field("DTEND")).slice(11) };
    });
}

function Body({ artifact, text }: { artifact: Artifact; text: string }) {
  const name = artifact.name.toLowerCase();
  if (name.endsWith(".md")) {
    return (
      <div className="prose-agent max-h-[32rem] overflow-auto text-sm">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            // Evidence is untrusted data: links open outside the app, without a referrer.
            a: ({ href, children }) => (
              <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                {children}
              </a>
            ),
          }}
        >
          {text}
        </ReactMarkdown>
      </div>
    );
  }
  if (name.endsWith(".json")) {
    try {
      return <JsonView value={JSON.parse(text)} />;
    } catch {
      /* fall through to raw */
    }
  }
  if (name.endsWith(".csv")) {
    const [head, ...rows] = csvRows(text.trim());
    return (
      <div className="max-h-[32rem] overflow-auto rounded-xl ring-1 ring-white/5">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-panel/90 text-slate-300">
            <tr>{head?.map((h, i) => <th key={i} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-white/5 text-slate-400">
            {rows.map((r, i) => (
              <tr key={i}>{r.map((c, j) => <td key={j} className="px-3 py-1.5">{c}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (name.endsWith(".ics")) return <Calendar name={artifact.name} text={text} />;
  return <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-xl bg-black/40 p-4 font-mono text-xs text-slate-300">{text}</pre>;
}

function Calendar({ name, text }: { name: string; text: string }) {
  const events = useMemo(() => icsEvents(text), [text]);
  const href = useMemo(() => URL.createObjectURL(new Blob([text], { type: "text/calendar" })), [text]);
  useEffect(() => () => URL.revokeObjectURL(href), [href]);
  return (
    <div>
      <a href={href} download={name} className="mb-3 inline-block rounded-lg bg-cyan px-3 py-1.5 text-xs font-semibold text-void">
        Download {name}
      </a>
      <ul className="max-h-[28rem] space-y-1 overflow-auto text-sm">
        {events.map((e, i) => (
          <li key={i} className="flex gap-3 rounded-lg bg-white/[0.03] px-3 py-1.5">
            <Mono className="w-40 shrink-0">
              {e.start}–{e.end}
            </Mono>
            <span className="text-slate-200">{e.summary}</span>
          </li>
        ))}
      </ul>
      <div className="mt-2 text-xs text-slate-500">{events.length} events</div>
    </div>
  );
}

export default function ArtifactViewer({ artifacts }: { artifacts: Artifact[] }) {
  const [selected, setSelected] = useState(artifacts[0]?.id ?? null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const artifact = artifacts.find((a) => a.id === selected) ?? artifacts[0];

  useEffect(() => {
    if (!artifact) return;
    let live = true;
    setText(null);
    setError(null);
    api.artifactText(artifact.id).then(
      (t) => live && setText(t),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [artifact]);

  if (!artifacts.length) return <div className="text-sm text-slate-500">No artifacts yet.</div>;
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {artifacts.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => setSelected(a.id)}
            className={cn("rounded-lg px-3 py-1.5 font-mono text-xs ring-1", a.id === artifact?.id ? "bg-cyan/15 text-cyan ring-cyan/40" : "text-slate-400 ring-white/10 hover:text-white")}
          >
            {a.name} <span className="text-slate-500">{(a.size / 1024).toFixed(1)} KB</span>
          </button>
        ))}
      </div>
      <ErrorBox error={error} />
      {artifact && text !== null && <Body artifact={artifact} text={text} />}
      {artifact && <Mono className="mt-2 block truncate">sha256 {artifact.sha256}</Mono>}
    </div>
  );
}
