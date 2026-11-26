// Mail showcase: four lanes filling in as triage runs. Subjects are rendered as text only;
// flagged (suspicious) mail is marked and never promoted to Urgent.
import { AnimatePresence, motion } from "motion/react";
import type { Lane, MailView } from "./views";

const LANES: { id: Lane; label: string; colour: string }[] = [
  { id: "urgent", label: "Urgent", colour: "#f43f5e" },
  { id: "reply", label: "Needs reply", colour: "#ffb020" },
  { id: "fyi", label: "FYI", colour: "#64748b" },
  { id: "tasks", label: "Tasks", colour: "#3df5ff" },
];

export default function MailShowcase({ view }: { view: MailView }) {
  return (
    <div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {LANES.map((lane) => {
          const cards = view.lanes[lane.id];
          return (
            <section key={lane.id} aria-label={`${lane.label}: ${cards.length}`} className="min-w-0 rounded-lg bg-white/[0.03] p-2">
              <h4 className="mb-1.5 flex items-center justify-between font-mono text-[10px] font-bold uppercase tracking-widest" style={{ color: lane.colour }}>
                {lane.label}
                <span className="rounded bg-white/5 px-1.5 text-slate-300">{cards.length}</span>
              </h4>
              <ul className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
                <AnimatePresence initial>
                  {cards.slice(0, 12).map((c, i) => (
                    <motion.li
                      key={c.id}
                      layout
                      initial={{ opacity: 0, x: -16 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: i * 0.05 }}
                      className="rounded-md border-l-2 bg-black/30 px-2 py-1 text-[11px] leading-snug"
                      style={{ borderColor: c.flagged ? "#f43f5e" : lane.colour }}
                    >
                      <span className="line-clamp-2 text-slate-200">{c.subject}</span>
                      <span className="block truncate text-[10px] text-slate-500">
                        {c.flagged && <strong className="mr-1 text-rose-400">FLAGGED</strong>}
                        {[c.sender, c.note].filter(Boolean).join(" · ")}
                      </span>
                    </motion.li>
                  ))}
                </AnimatePresence>
                {cards.length > 12 && <li className="px-1 text-[10px] text-slate-500">+{cards.length - 12} more</li>}
              </ul>
            </section>
          );
        })}
      </div>
      <p className="mt-3 text-[11px] text-slate-500">
        {view.total} email{view.total === 1 ? "" : "s"} read · {view.drafts} draft repl{view.drafts === 1 ? "y" : "ies"} · {view.archive} suggested for archiving. Nothing is sent or archived without your approval.
      </p>
    </div>
  );
}
