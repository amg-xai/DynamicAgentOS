// Ingredient entry with a suggestion box. Suggestions come from the catalogue the Chef uses
// (GET /workflows/food/ingredients), matched on names and local aliases ("pyaz" -> onion).
// A quantity typed first is kept: "200 g pan" + Enter -> "200 g paneer". Free text is allowed.
import { useId, useMemo, useRef, useState } from "react";
import { get } from "@/api";
import { useApi } from "@/lib/hooks";
import { cn } from "@/lib/utils";


interface Option {
  id: string;
  display: string;
  aliases: string[];
  staple: boolean;
  dishes: number;
}

const QTY = /^\s*(\d+(?:\.\d+)?\s*(?:kgs?|g|gms?|grams?|l|ml|litres?|liters?|pcs?|pieces?|nos)?)\s+(.*)$/i;
const MAX = 7;

function split(text: string): { prefix: string; term: string } {
  const match = text.match(QTY);
  return match ? { prefix: match[1].trim(), term: match[2].trim() } : { prefix: "", term: text.trim() };
}

function rank(options: Option[], term: string): { option: Option; via?: string }[] {
  const q = term.toLowerCase();
  if (!q) return options.filter((o) => !o.staple).slice(0, MAX).map((option) => ({ option }));
  const scored: { option: Option; via?: string; score: number }[] = [];
  for (const option of options) {
    const name = option.display.toLowerCase();
    let best: { score: number; via?: string } | null = null;
    if (name.startsWith(q)) best = { score: 0 };
    else if (name.includes(q)) best = { score: 2 };
    for (const alias of option.aliases) {
      const score = alias.startsWith(q) ? 1 : alias.includes(q) ? 3 : null;
      if (score !== null && (!best || score < best.score)) best = { score, via: alias };
    }
    if (best) scored.push({ option, ...best });
  }
  scored.sort((a, b) => a.score - b.score || Number(a.option.staple) - Number(b.option.staple) || b.option.dishes - a.option.dishes);
  return scored.slice(0, MAX);
}

export default function IngredientPicker({ value, onChange, label = "What you have" }: { value: string[]; onChange: (items: string[]) => void; label?: string }) {
  const options = useApi(() => get<Option[]>("/workflows/food/ingredients"), []);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const { prefix, term } = split(text);
  // Hide what you already added (e.g. "200 g paneer" hides paneer).
  const matches = useMemo(() => {
    const added = value.map((v) => split(v).term.toLowerCase());
    const fresh = (options.data ?? []).filter(
      (o) => !added.some((a) => a === o.display.toLowerCase() || o.aliases.includes(a)),
    );
    return rank(fresh, term);
  }, [options.data, term, value]);

  const add = (item: string) => {
    const clean = item.trim().replace(/\s+/g, " ");
    if (!clean) return;
    if (!value.some((v) => v.toLowerCase() === clean.toLowerCase())) onChange([...value, clean].slice(0, 30));
    setText("");
    setActive(0);
  };
  const pick = (option: Option) => {
    add(`${prefix} ${option.display}`);
    setOpen(false); // reopen by typing or pressing ↓
  };

  return (
    <div className="md:col-span-2">
      <label htmlFor={`${listId}-input`} className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
        {label}
      </label>
      <div
        className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-xl border border-white/10 bg-black/30 px-2 py-1.5 focus-within:border-cyan/60"
        onClick={() => input.current?.focus()}
      >
        {value.map((item) => (
          <span key={item} className="flex items-center gap-1 rounded-lg bg-cyan/10 px-2 py-1 text-xs text-cyan ring-1 ring-cyan/30">
            {item}
            <button type="button" aria-label={`Remove ${item}`} className="text-cyan/70 hover:text-white" onClick={() => onChange(value.filter((v) => v !== item))}>
              ✕
            </button>
          </span>
        ))}
        <div className="relative min-w-48 flex-1">
          <input
            id={`${listId}-input`}
            ref={input}
            role="combobox"
            aria-expanded={open && matches.length > 0}
            aria-controls={`${listId}-list`}
            aria-autocomplete="list"
            aria-activedescendant={open && matches[active] ? `${listId}-${matches[active].option.id}` : undefined}
            className="w-full bg-transparent px-1 py-1 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
            placeholder={value.length ? "Add another…" : "Type an ingredient, e.g. 200 g paneer"}
            value={text}
            onChange={(e) => {
              // Commas (typed, pasted or from a phone keyboard) add everything before them as typed.
              const parts = e.target.value.split(/[,\n]/);
              const rest = parts.pop() ?? "";
              const ready = parts.map((p) => p.trim().replace(/\s+/g, " ")).filter(Boolean);
              if (ready.length) {
                const fresh = ready.filter((p) => !value.some((v) => v.toLowerCase() === p.toLowerCase()));
                onChange([...value, ...fresh].slice(0, 30));
              }
              setText(rest);
              setOpen(true);
              setActive(0);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => window.setTimeout(() => setOpen(false), 120)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setOpen(true);
                setActive((i) => Math.min(i + 1, Math.max(matches.length - 1, 0)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter" || (e.key === "Tab" && text.trim() && open && matches.length)) {
                e.preventDefault();
                // Enter takes the highlighted suggestion; with no match it keeps what you typed.
                if (open && matches[active] && term) pick(matches[active].option);
                else add(text);
              } else if (e.key === ",") {
                e.preventDefault();
                add(text);
              } else if (e.key === "Escape") {
                setOpen(false);
              } else if (e.key === "Backspace" && !text && value.length) {
                onChange(value.slice(0, -1));
              }
            }}
          />
          {open && matches.length > 0 && (
            <ul id={`${listId}-list`} role="listbox" className="absolute left-0 right-0 top-full z-30 mt-1.5 max-h-72 min-w-56 overflow-auto rounded-xl border border-white/10 bg-[#0d1020] p-1 shadow-2xl shadow-black/60">
              {!term && <li className="px-2.5 pb-1 pt-1.5 text-[10px] uppercase tracking-widest text-slate-500">Popular in recipes</li>}
              {matches.map(({ option, via }, i) => (
                <li
                  key={option.id}
                  id={`${listId}-${option.id}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault(); // keep focus in the input
                    pick(option);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={cn("flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm", i === active ? "bg-cyan/15 text-white" : "text-slate-300")}
                >
                  <span className="truncate">
                    {prefix && <span className="text-slate-500">{prefix} </span>}
                    {option.display}
                  </span>
                  {via && <span className="truncate text-[11px] text-slate-500">“{via}”</span>}
                  <span className="ml-auto shrink-0 text-[10px] text-slate-500">
                    {option.staple ? "kitchen staple" : `in ${option.dishes} dish${option.dishes === 1 ? "" : "es"}`}
                  </span>
                </li>
              ))}
              {term && !matches.some((m) => m.option.display.toLowerCase() === term.toLowerCase()) && (
                <li className="px-2.5 py-1.5 text-[11px] text-slate-500">Press comma to add “{text.trim()}” exactly as typed (the Chef may not know it)</li>
              )}
            </ul>
          )}
        </div>
      </div>
      <span className="mt-1 block text-xs text-slate-500">Type and pick a suggestion (↑ ↓ Enter), or press comma to add exactly what you typed. Backspace removes the last item.</span>
    </div>
  );
}
