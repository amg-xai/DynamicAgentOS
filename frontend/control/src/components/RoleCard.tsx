// The bright card beside the Command hero: one role at a time, turning over every few
// seconds (paused while hovered or focused, and in still mode), with dots to pick one.
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { Role } from "@/api";
import { go } from "@/lib/router";
import { lookOf } from "@/roles";

export default function RoleCard({
  roles,
  counts,
  still,
}: {
  roles: Role[];
  counts: Map<string, number>;
  still: boolean;
}) {
  const [index, setIndex] = useState(0);
  const [held, setHeld] = useState(false);
  const count = roles.length;

  useEffect(() => {
    if (still || held || count < 2) return;
    const timer = window.setInterval(
      () => setIndex((i) => (i + 1) % count),
      4500,
    );
    return () => window.clearInterval(timer);
  }, [still, held, count]);

  if (!count) return <aside className="bd-card" />;
  const role = roles[index % count];
  const look = lookOf(role.id);
  const name = role.name.split(" (")[0];

  return (
    <aside
      className="bd-card"
      aria-label="Meet your agents"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={role.id}
          className="bd-card-body"
          initial={still ? false : { opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          exit={still ? undefined : { opacity: 0, y: -14 }}
          transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
        >
          <span className="bd-chip">
            Agent {index + 1} of {count}
          </span>
          <p className="bd-card-title">Say hello to {name}.</p>
          <p className="bd-card-text">{role.description}</p>
          <div className="bd-card-art" aria-hidden>
            <span
              className="bd-card-glyph"
              style={{ ["--role" as string]: look.color }}
            >
              {look.glyph}
            </span>
            <span className="bd-card-count">
              {counts.get(role.id) ?? 0} missions
            </span>
          </div>
        </motion.div>
      </AnimatePresence>
      <div className="bd-card-foot">
        <div className="bd-dots" role="group" aria-label="Choose an agent">
          {roles.map((r, i) => (
            <button
              key={r.id}
              type="button"
              aria-label={r.name.split(" (")[0]}
              aria-pressed={i === index % count}
              onClick={() => setIndex(i)}
            />
          ))}
        </div>
        <button
          type="button"
          className="bd-cta"
          onClick={() => go("roles", role.id)}
        >
          Meet {name} →
        </button>
      </div>
    </aside>
  );
}
