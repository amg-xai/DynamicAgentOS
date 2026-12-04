// One launch form per role. Each posts the role's workflow body and opens the new mission.
import { useEffect, useState, type ReactNode } from "react";
import { api, get, post } from "@/api";
import IngredientPicker from "@/components/IngredientPicker";
import { ingredientsFromGoal, type CatalogueIngredient } from "@/food/goalIngredients";
import { budgetFromGoal, daysFromGoal, destinationFromGoal, dietFromGoal, peopleFromGoal, startFromGoal, storeFromGoal } from "@/lib/goalDetails";
import { subjectFromGoal } from "@/lib/studySubject";
import { openInStoreTab } from "@/food/shopping";
import { useDeck } from "@/lib/deck";
import { useAction, useApi } from "@/lib/hooks";
import { go } from "@/lib/router";
import { Button, ErrorBox, Field, inputClass } from "@/ui";

const iso = (offsetDays: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString("en-CA");
};
const list = (text: string) =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const num = (text: string) => (text.trim() === "" ? undefined : Number(text));
const slug = (text: string, i: number) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40) || `subject_${i + 1}`;

function Text({ label, value, onChange, hint, type = "text", placeholder }: { label: string; value: string; onChange: (v: string) => void; hint?: string; type?: string; placeholder?: string }) {
  return (
    <Field label={label} hint={hint}>
      <input className={inputClass} type={type} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: string[] }) {
  return (
    <Field label={label}>
      <select className={inputClass} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o} className="bg-void">
            {o.replaceAll("_", " ")}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** Editable rows of small records. */
function Rows<T extends Record<string, string>>({
  label,
  rows,
  setRows,
  blank,
  render,
  max,
}: {
  label: string;
  rows: T[];
  setRows: (rows: T[]) => void;
  blank: T;
  render: (row: T, set: (patch: Partial<T>) => void) => ReactNode;
  max: number;
}) {
  return (
    <div className="md:col-span-2">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</span>
        <Button className="px-2.5 py-1 text-xs" disabled={rows.length >= max} onClick={() => setRows([...rows, { ...blank }])}>
          + Add
        </Button>
      </div>
      <div className="space-y-2">
        {rows.map((row, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2 rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/5">
            {render(row, (patch) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r))))}
            <Button className="px-2.5 py-1.5 text-xs" aria-label="Remove row" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              ✕
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

const cell = (w: string) => `${inputClass} ${w}`;

function Launch({ busy, error, label = "Create mission", disabled }: { busy: boolean; error: string | null; label?: string; disabled?: boolean }) {
  return (
    <div className="space-y-3 md:col-span-2">
      <ErrorBox error={error} />
      <Button variant="primary" type="submit" disabled={busy || disabled} className="px-6 py-3">
        {busy ? "Planning…" : label}
      </Button>
    </div>
  );
}

function useLaunch() {
  const deck = useDeck();
  const action = useAction();
  const launch = async (path: string, body: unknown) => {
    const mission = await action.run(
      () => api.create(path, body),
      (m) => ({ title: "Mission planned", body: `${m.tasks.length} tasks ready. Press Run mission to execute.` }),
    );
    if (mission) {
      deck.refresh();
      go("missions", mission.id);
    }
  };
  return { ...action, launch };
}

const formClass = "grid gap-4 md:grid-cols-2";

// ---------------------------------------------------------------- study subjects

type SubjectRow = { name: string; exam_date: string; difficulty: string; weight: string; target_hours: string; material: string };
const blankSubject: SubjectRow = { name: "", exam_date: iso(21), difficulty: "3", weight: "3", target_hours: "", material: "" };

/** Shared study-plan fields. The first subject is the one your goal names (never a sample). */
function useStudyPlan(goal: string) {
  const [start, setStart] = useState(iso(1));
  const [hours, setHours] = useState(["2", "2", "2", "2", "2", "4", "4"]);
  const [session, setSession] = useState("50");
  const [brk, setBrk] = useState("10");
  const [subjects, setSubjects] = useState<SubjectRow[]>(() => [{ ...blankSubject, name: subjectFromGoal(goal) }]);
  const body = () => ({
    settings: {
      start_date: start,
      daily_hours: hours.map(Number),
      session_minutes: Number(session),
      break_minutes: Number(brk),
    },
    subjects: subjects.map((s, i) => ({
      id: slug(s.name, i),
      name: s.name,
      exam_date: s.exam_date,
      difficulty: Number(s.difficulty),
      weight: Number(s.weight),
      material: s.material,
      ...(s.target_hours ? { target_hours: Number(s.target_hours) } : {}),
    })),
  });
  const fields = (
    <>
      <Text label="Start date" type="date" value={start} onChange={setStart} />
      <div className="grid grid-cols-2 gap-3">
        <Text label="Session (min)" type="number" value={session} onChange={setSession} hint="25–120" />
        <Text label="Break (min)" type="number" value={brk} onChange={setBrk} hint="5–30" />
      </div>
      <Field label="Hours available, Mon → Sun" className="md:col-span-2">
        <div className="grid grid-cols-7 gap-2">
          {hours.map((h, i) => (
            <input
              key={i}
              aria-label={["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][i]}
              className={inputClass}
              type="number"
              min={0}
              max={12}
              step={0.5}
              value={h}
              onChange={(e) => setHours(hours.map((x, j) => (j === i ? e.target.value : x)))}
            />
          ))}
        </div>
      </Field>
      <Rows
        label="Subjects"
        rows={subjects}
        setRows={setSubjects}
        blank={blankSubject}
        max={12}
        render={(s, set) => (
          <>
            <input className={cell("w-36")} placeholder="Subject (required)" aria-label="Subject name" value={s.name} onChange={(e) => set({ name: e.target.value })} />
            <input className={cell("w-40")} type="date" aria-label="Exam date" value={s.exam_date} onChange={(e) => set({ exam_date: e.target.value })} />
            <input className={cell("w-20")} type="number" min={1} max={5} aria-label="Difficulty 1-5" title="Difficulty 1–5" value={s.difficulty} onChange={(e) => set({ difficulty: e.target.value })} />
            <input className={cell("w-20")} type="number" min={1} max={5} aria-label="Weight 1-5" title="Weight 1–5" value={s.weight} onChange={(e) => set({ weight: e.target.value })} />
            <input className={cell("w-24")} type="number" placeholder="Hours?" title="Your own hours estimate (optional)" value={s.target_hours} onChange={(e) => set({ target_hours: e.target.value })} />
            <textarea className={cell("min-h-10 flex-1")} placeholder="Topics, e.g. LSTM, GRU, CNN (comma separated or one per line)" value={s.material} onChange={(e) => set({ material: e.target.value })} />
          </>
        )}
      />
    </>
  );
  const ready = subjects.length > 0 && subjects.every((s) => s.name.trim());
  return { body, fields, ready };
}

// ---------------------------------------------------------------- per role

function StudentForm({ initialGoal }: { initialGoal: string }) {
  const [mode, setMode] = useState<"timetable" | "notes">("timetable");
  const [goal, setGoal] = useState(initialGoal || "Plan my exam revision");
  const plan = useStudyPlan(initialGoal);
  const { busy, error, launch } = useLaunch();
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        void (mode === "timetable" ? launch("/workflows/scheduler", { goal, ...plan.body() }) : launch("/workflows/student", { goal }));
      }}
    >
      <div className="flex gap-2 md:col-span-2">
        {(["timetable", "notes"] as const).map((m) => (
          <Button key={m} variant={mode === m ? "primary" : "ghost"} onClick={() => setMode(m)}>
            {m === "timetable" ? "Study timetable (CP-SAT)" : "Notes & quiz"}
          </Button>
        ))}
      </div>
      <Text label="Goal" value={goal} onChange={setGoal} />
      <div />
      {mode === "timetable" && plan.fields}
      <Launch busy={busy} error={error} disabled={mode === "timetable" && !plan.ready} label={mode === "timetable" && !plan.ready ? "Name each subject to plan" : undefined} />
    </form>
  );
}

function AssistantForm({ initialGoal }: { initialGoal: string }) {
  const [goal, setGoal] = useState(initialGoal || "Exam in 20 days: plan everything");
  const [reminder, setReminder] = useState("08:00");
  const [contacts, setContacts] = useState<{ name: string; email: string; purpose: string }[]>([]);
  const plan = useStudyPlan(initialGoal);
  const { busy, error, launch } = useLaunch();
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        void launch("/workflows/exam-prep", { goal, reminder_time: reminder, ...plan.body(), contacts });
      }}
    >
      <Text label="Goal" value={goal} onChange={setGoal} />
      <Text label="Daily reminder time" type="time" value={reminder} onChange={setReminder} />
      {plan.fields}
      <Rows
        label="Contacts to email (study partner / teacher)"
        rows={contacts}
        setRows={setContacts}
        blank={{ name: "", email: "", purpose: "study_partner" }}
        max={5}
        render={(c, set) => (
          <>
            <input className={cell("w-40")} placeholder="Name" value={c.name} onChange={(e) => set({ name: e.target.value })} />
            <input className={cell("w-60")} type="email" placeholder="email@example.com" value={c.email} onChange={(e) => set({ email: e.target.value })} />
            <select className={cell("w-40")} value={c.purpose} onChange={(e) => set({ purpose: e.target.value })}>
              <option value="study_partner" className="bg-void">study partner</option>
              <option value="teacher" className="bg-void">teacher</option>
            </select>
          </>
        )}
      />
      <Launch busy={busy} error={error} disabled={!plan.ready} label={plan.ready ? undefined : "Name each subject to plan"} />
    </form>
  );
}

function MailForm({ initialGoal }: { initialGoal: string }) {
  const [goal, setGoal] = useState(initialGoal || "Triage my recent email");
  const [query, setQuery] = useState("in:inbox newer_than:2d");
  const [max, setMax] = useState("15");
  const { busy, error, launch } = useLaunch();
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        void launch("/workflows/mail", { goal, query: query || undefined, max_results: num(max) });
      }}
    >
      <Text label="Goal" value={goal} onChange={setGoal} />
      <Text label="Gmail search" value={query} onChange={setQuery} hint="Gmail query syntax" />
      <Text label="Max emails" type="number" value={max} onChange={setMax} hint="1–25" />
      <Launch busy={busy} error={error} label="Triage inbox" />
    </form>
  );
}

function ShoppingForm({ initialGoal }: { initialGoal: string }) {
  const deck = useDeck();
  const [goal, setGoal] = useState(initialGoal || "Find a laptop for college");
  const [query, setQuery] = useState("");
  const [budget, setBudget] = useState(() => String(budgetFromGoal(initialGoal) ?? ""));
  const [currency, setCurrency] = useState("INR");
  const [must, setMust] = useState("");
  const [nice, setNice] = useState("");
  const [exclude, setExclude] = useState("");
  const [candidates, setCandidates] = useState<{ title: string; price: string; url: string; seller: string }[]>([]);
  const [watchName, setWatchName] = useState("");
  const [target, setTarget] = useState("");
  const [every, setEvery] = useState("360");
  const { busy, error, launch, run } = useLaunch();
  const request = () => ({
    goal,
    query: query || undefined,
    budget_max: num(budget),
    currency,
    must_have: list(must),
    nice_to_have: list(nice),
    exclude: list(exclude),
    candidates: candidates.map((c) => ({ title: c.title, price: Number(c.price), url: c.url, seller: c.seller })),
  });
  const watch = async () => {
    const created = await run(
      () => post("/workflows/shopping/watch", { name: watchName || goal, request: request(), target_price: Number(target), every_minutes: Number(every) }),
      `Price watch started: you'll be notified at or below ${target}`,
    );
    if (created) {
      deck.refresh();
      go("autopilot");
    }
  };
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        void launch("/workflows/shopping", request());
      }}
    >
      <Text label="Goal" value={goal} onChange={setGoal} />
      <Text label="Search query" value={query} onChange={setQuery} hint="Optional; defaults to the goal" />
      <div className="grid grid-cols-[1fr_8rem] gap-3">
        <Text label="Budget (max)" type="number" value={budget} onChange={setBudget} />
        <Select label="Currency" value={currency} onChange={setCurrency} options={["INR", "USD", "EUR", "GBP"]} />
      </div>
      <Text label="Must have" value={must} onChange={setMust} hint="Comma separated, e.g. 16gb, ssd" />
      <Text label="Nice to have" value={nice} onChange={setNice} hint="Comma separated" />
      <Text label="Exclude" value={exclude} onChange={setExclude} hint="Comma separated" />
      <Rows
        label="Products you found yourself (optional)"
        rows={candidates}
        setRows={setCandidates}
        blank={{ title: "", price: "", url: "", seller: "" }}
        max={20}
        render={(c, set) => (
          <>
            <input className={cell("w-56")} placeholder="Title" value={c.title} onChange={(e) => set({ title: e.target.value })} />
            <input className={cell("w-28")} type="number" placeholder="Price" value={c.price} onChange={(e) => set({ price: e.target.value })} />
            <input className={cell("flex-1")} placeholder="URL" value={c.url} onChange={(e) => set({ url: e.target.value })} />
            <input className={cell("w-32")} placeholder="Seller" value={c.seller} onChange={(e) => set({ seller: e.target.value })} />
          </>
        )}
      />
      <Launch busy={busy} error={error} label="Compare products" />
      <div className="glass grid gap-3 rounded-xl p-4 md:col-span-2 md:grid-cols-[1fr_10rem_10rem_auto] md:items-end">
        <Text label="Price watch name" value={watchName} onChange={setWatchName} placeholder="Laptop under budget" />
        <Text label="Notify at or below" type="number" value={target} onChange={setTarget} />
        <Text label="Check every (min)" type="number" value={every} onChange={setEvery} hint="≥ 60" />
        <Button disabled={busy || !target} onClick={() => void watch()}>
          Start watch
        </Button>
      </div>
    </form>
  );
}

function TripForm({ initialGoal }: { initialGoal: string }) {
  const [goal, setGoal] = useState(initialGoal || "Weekend trip");
  // From the goal when it says ("manali 5 days for 4 budget 25k next weekend"); a typed goal
  // with no place leaves it blank for you to fill, rather than a sample city.
  const [destination, setDestination] = useState(() => destinationFromGoal(initialGoal) ?? (initialGoal ? "" : "Jaipur"));
  const [origin, setOrigin] = useState("");
  const [start, setStart] = useState(() => startFromGoal(initialGoal) ?? iso(14));
  const [days, setDays] = useState(() => String(daysFromGoal(initialGoal) ?? 3));
  const [travellers, setTravellers] = useState(() => String(peopleFromGoal(initialGoal) ?? 2));
  const [budget, setBudget] = useState(() => String(budgetFromGoal(initialGoal) ?? ""));
  const [interests, setInterests] = useState("fort, museum");
  const [pace, setPace] = useState("normal");
  const { busy, error, launch } = useLaunch();
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        void launch("/workflows/trip", {
          goal,
          destination,
          origin: origin || undefined,
          start_date: start,
          days: Number(days),
          travellers: Number(travellers),
          budget_max: num(budget),
          interests: list(interests),
          pace,
        });
      }}
    >
      <Text label="Goal" value={goal} onChange={setGoal} />
      <Text label="Destination" value={destination} onChange={setDestination} placeholder="Where to? e.g. Goa" />
      <Text label="From (optional)" value={origin} onChange={setOrigin} />
      <Text label="Start date" type="date" value={start} onChange={setStart} />
      <div className="grid grid-cols-2 gap-3">
        <Text label="Days" type="number" value={days} onChange={setDays} hint="1–14" />
        <Text label="Travellers" type="number" value={travellers} onChange={setTravellers} hint="1–8" />
      </div>
      <Text label="Budget (INR, optional)" type="number" value={budget} onChange={setBudget} />
      <Text label="Interests" value={interests} onChange={setInterests} hint="Comma separated" />
      <Select label="Pace" value={pace} onChange={setPace} options={["relaxed", "normal", "packed"]} />
      <Launch busy={busy} error={error} label={destination.trim() ? "Plan trip" : "Name the destination to plan"} disabled={!destination.trim()} />
    </form>
  );
}

const APPLIANCES = ["air_conditioner", "water_purifier", "geyser", "refrigerator", "chimney", "washing_machine", "smoke_detector", "car", "other"];

function HomeForm({ initialGoal }: { initialGoal: string }) {
  const [goal, setGoal] = useState(initialGoal || "Plan my home tasks");
  const [routine, setRoutine] = useState("none");
  const [tariff, setTariff] = useState("8");
  const [chores, setChores] = useState<{ name: string; every_days: string; last_done: string }[]>([]);
  const [appliances, setAppliances] = useState<{ name: string; kind: string; last_service: string }[]>([]);
  const { busy, error, launch } = useLaunch();
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        void launch("/workflows/home", {
          goal,
          routine,
          tariff_per_kwh: Number(tariff),
          ...(chores.length ? { chores: chores.map((c) => ({ name: c.name, every_days: Number(c.every_days), last_done: c.last_done || null })) } : {}),
          ...(appliances.length ? { appliances: appliances.map((a) => ({ name: a.name, kind: a.kind, last_service: a.last_service || null })) } : {}),
        });
      }}
    >
      <Text label="Goal" value={goal} onChange={setGoal} />
      <div className="grid grid-cols-2 gap-3">
        <Select label="Routine" value={routine} onChange={setRoutine} options={["none", "bedtime", "leaving_home"]} />
        <Text label="Tariff per kWh" type="number" value={tariff} onChange={setTariff} />
      </div>
      <Rows
        label="Chores (empty = your saved list)"
        rows={chores}
        setRows={setChores}
        blank={{ name: "", every_days: "7", last_done: "" }}
        max={30}
        render={(c, set) => (
          <>
            <input className={cell("w-48")} placeholder="Chore" value={c.name} onChange={(e) => set({ name: e.target.value })} />
            <input className={cell("w-28")} type="number" title="Every N days" value={c.every_days} onChange={(e) => set({ every_days: e.target.value })} />
            <input className={cell("w-40")} type="date" aria-label="Last done" value={c.last_done} onChange={(e) => set({ last_done: e.target.value })} />
          </>
        )}
      />
      <Rows
        label="Appliances (empty = your saved list)"
        rows={appliances}
        setRows={setAppliances}
        blank={{ name: "", kind: "air_conditioner", last_service: "" }}
        max={20}
        render={(a, set) => (
          <>
            <input className={cell("w-48")} placeholder="Appliance" value={a.name} onChange={(e) => set({ name: e.target.value })} />
            <select className={cell("w-44")} value={a.kind} onChange={(e) => set({ kind: e.target.value })}>
              {APPLIANCES.map((k) => (
                <option key={k} value={k} className="bg-void">
                  {k.replaceAll("_", " ")}
                </option>
              ))}
            </select>
            <input className={cell("w-40")} type="date" aria-label="Last service" value={a.last_service} onChange={(e) => set({ last_service: e.target.value })} />
          </>
        )}
      />
      <Launch busy={busy} error={error} label="Plan home" />
    </form>
  );
}

function GoalForm({ role, initialGoal }: { role: string; initialGoal: string }) {
  const [goal, setGoal] = useState(initialGoal);
  const { busy, error, launch } = useLaunch();
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        void launch(`/workflows/${role}`, { goal });
      }}
    >
      <Field label="Goal" className="md:col-span-2">
        <textarea className={`${inputClass} min-h-28`} value={goal} onChange={(e) => setGoal(e.target.value)} />
      </Field>
      <Launch busy={busy} error={error} disabled={!goal.trim()} />
    </form>
  );
}

// ---------------------------------------------------------------- food & groceries

interface FoodSuggestion {
  dish_id: string;
  name: string;
  uses: string[];
  missing: string[];
  score: number;
}

function FoodForm({ initialGoal }: { initialGoal: string }) {
  const [goal, setGoal] = useState(initialGoal || "Dinner from what I have");
  // Start from what you said, never from sample values: ingredients named in a goal you typed
  // (e.g. in the command bar) are filled in once the catalogue loads; otherwise the list is empty.
  const [ingredients, setIngredients] = useState<string[]>([]);
  const [fromGoal, setFromGoal] = useState(false);
  const catalogue = useApi(() => get<CatalogueIngredient[]>("/workflows/food/ingredients"), []);
  useEffect(() => {
    if (!initialGoal || !catalogue.data) return;
    const found = ingredientsFromGoal(initialGoal, catalogue.data);
    if (found.length) {
      setIngredients((current) => (current.length ? current : found));
      setFromGoal(true);
    }
  }, [initialGoal, catalogue.data]);
  const [servings, setServings] = useState(() => String(peopleFromGoal(initialGoal) ?? 2));
  const [diet, setDiet] = useState<string>(() => dietFromGoal(initialGoal) ?? "veg");
  const [budget, setBudget] = useState(() => String(budgetFromGoal(initialGoal) ?? ""));
  const [exclude, setExclude] = useState("");
  const [site, setSite] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [ideas, setIdeas] = useState<{ suggestions: FoodSuggestion[]; names: Record<string, string>; unknown: string[] } | null>(null);
  const stores = useApi(() => api.sites(), []);
  const { busy, error, launch, run } = useLaunch();
  const lines = () => ingredients;
  const name = (id: string) => ideas?.names[id] ?? id.replaceAll("_", " ");
  const grocery = stores.data?.sites.filter((s) => s.category === "grocery") ?? [];
  const saved = stores.data?.preferred.grocery;
  // A store named in the goal ("from zepto") is picked once the store list loads.
  useEffect(() => {
    const named = initialGoal && stores.data ? storeFromGoal(initialGoal, stores.data.sites.filter((x) => x.category === "grocery")) : null;
    if (named) setSite((current) => current || named);
  }, [initialGoal, stores.data]);
  const store = grocery.find((s) => s.id === (site || saved || "blinkit"));
  // Same link the Cart agent builds (quote_plus): you open it and check out yourself.
  const shopLink = (id: string) =>
    store?.search_url ? store.search_url.replace("{query}", encodeURIComponent(name(id)).replace(/%20/g, "+")) : store?.home_url;
  const chosen = ideas?.suggestions.find((s) => s.dish_id === picked);
  // Items open one at a time in a single store tab: each press moves it to the next item.
  // A store without a search link has one destination: its home page.
  const [nextItem, setNextItem] = useState(0);
  useEffect(() => setNextItem(0), [picked, site]);
  const openNext = (ids: string[]) => {
    const id = ids[nextItem % ids.length];
    const url = shopLink(id);
    if (url) openInStoreTab(url); // the same store tab moves from item to item
    setNextItem((n) => n + 1);
  };

  const suggestDishes = async () => {
    const found = await run(
      () =>
        post<{ pantry: { unknown: string[] }; suggestions: FoodSuggestion[]; names: Record<string, string> }>("/workflows/food/suggest", {
          goal,
          ingredients: lines(),
          diet,
          exclude: list(exclude),
        }),
      (r) => (r.suggestions.length ? `${r.suggestions.length} dishes you can make` : "No dish fits yet: add an ingredient or change the diet"),
    );
    if (found) {
      setIdeas({ suggestions: found.suggestions, names: found.names, unknown: found.pantry.unknown });
      setPicked(found.suggestions[0]?.dish_id ?? null);
    }
  };

  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        void launch("/workflows/food", {
          goal,
          ingredients: lines(),
          servings: Number(servings),
          diet,
          budget_max: num(budget),
          exclude: list(exclude),
          ...(site ? { site } : {}),
          ...(picked ? { dish_id: picked } : {}),
        });
      }}
    >
      <Text label="Goal" value={goal} onChange={setGoal} />
      <div className="grid grid-cols-2 gap-3">
        <Text label="Servings" type="number" value={servings} onChange={setServings} hint="1–12" />
        <Select label="Diet" value={diet} onChange={setDiet} options={["veg", "vegan", "jain", "non_veg"]} />
      </div>
      <IngredientPicker
        value={ingredients}
        onChange={(next) => {
          setIngredients(next);
          setFromGoal(false);
          setIdeas(null); // suggestions were for the old list
          setPicked(null);
        }}
      />
      {fromGoal && <p className="-mt-2 text-xs text-cyan md:col-span-2">Filled in from your goal. Add or remove items to match your kitchen.</p>}
      {!ingredients.length && (
        <p className="-mt-2 text-xs text-slate-400 md:col-span-2">Nothing at home? Leave it empty and name the dish in your goal (e.g. “paneer butter masala for 2”): everything it needs goes in your cart.</p>
      )}
      <Text label="Avoid" value={exclude} onChange={setExclude} hint="Comma separated, e.g. garlic, peanuts" />
      <div className="grid grid-cols-[1fr_1fr] gap-3">
        <Text label="Budget (INR)" type="number" value={budget} onChange={setBudget} />
        <Field label="Grocery site">
          <select className={inputClass} value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="" className="bg-void">
              {saved ? `Saved: ${grocery.find((s) => s.id === saved)?.name ?? saved}` : "Default: Blinkit"}
            </option>
            {grocery.map((s) => (
              <option key={s.id} value={s.id} className="bg-void">
                {s.name}
                {s.search_url ? "" : " (open only)"}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="md:col-span-2">
        <Button onClick={() => void suggestDishes()} disabled={busy}>
          1 · Suggest dishes
        </Button>
        {ideas && (
          <div className="mt-3 space-y-3">
            {ideas.unknown.length > 0 && <p className="text-xs text-amber">Not recognised: {ideas.unknown.join(", ")}</p>}
            <div className="grid gap-3 md:grid-cols-3">
              {ideas.suggestions.map((s) => (
                <button
                  key={s.dish_id}
                  type="button"
                  onClick={() => setPicked(s.dish_id)}
                  aria-pressed={picked === s.dish_id}
                  className={`rounded-xl p-4 text-left ring-1 transition ${picked === s.dish_id ? "bg-cyan/10 ring-cyan" : "bg-white/[0.03] ring-white/10 hover:ring-white/30"}`}
                >
                  <div className="font-semibold text-white">{s.name}</div>
                  <div className="mt-1 text-xs text-emerald-300">uses {s.uses.map(name).join(", ")}</div>
                  <div className="mt-0.5 text-xs text-slate-400">{s.missing.length ? `buy ${s.missing.map(name).join(", ")}` : "nothing to buy"}</div>
                </button>
              ))}
            </div>
            {chosen && store && chosen.missing.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/5">
                <span className="text-xs text-slate-400">Get {chosen.name} ingredients on {store.name}:</span>
                {!store.search_url ? (
                  <a
                    href={store.home_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-xl bg-amber px-3 py-1.5 text-xs font-bold text-void hover:bg-white"
                  >
                    Open {store.name} ↗
                  </a>
                ) : chosen.missing.map((id) => (
                  <a
                    key={id}
                    href={shopLink(id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-xl bg-amber px-3 py-1.5 text-xs font-bold text-void hover:bg-white"
                  >
                    {name(id)} ↗
                  </a>
                ))}
                {store.search_url && chosen.missing.length > 1 && (
                  <button type="button" onClick={() => openNext(chosen.missing)} className="rounded-xl px-3 py-1.5 text-xs font-bold text-amber ring-1 ring-amber/50 hover:bg-amber/10">
                    {nextItem < chosen.missing.length
                      ? `Open next: ${name(chosen.missing[nextItem])} (${nextItem + 1} of ${chosen.missing.length}) ↗`
                      : `All ${chosen.missing.length} opened · start again ↗`}
                  </button>
                )}
                <span className="w-full text-[11px] text-slate-500">Opens {store.name} in your browser. After you approve the plan, AgentOS adds these to your cart; you check out.</span>
              </div>
            )}
          </div>
        )}
      </div>
      <Launch busy={busy} label={picked ? "2 · Plan this dish and shop for it" : ingredients.length ? "Plan with the top match" : "Plan it: buy everything"} error={error} />
    </form>
  );
}

export function RoleForm({ roleId, goal }: { roleId: string; goal: string }) {
  switch (roleId) {
    case "student":
      return <StudentForm initialGoal={goal} />;
    case "assistant":
      return <AssistantForm initialGoal={goal} />;
    case "mail":
      return <MailForm initialGoal={goal} />;
    case "shopping":
      return <ShoppingForm initialGoal={goal} />;
    case "trip":
      return <TripForm initialGoal={goal} />;
    case "home":
      return <HomeForm initialGoal={goal} />;
    case "food":
      return <FoodForm initialGoal={goal} />;
    default:
      return <GoalForm role={roleId} initialGoal={goal} />;
  }
}

