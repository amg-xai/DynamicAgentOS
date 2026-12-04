// Roles as a record shelf. The browse view floods the stage with the focused role's
// colour and lines the records up with the focused one in the middle; arrows, the
// keyboard or a click on a side record turn the shelf, a click on the middle record
// opens it. The open view pulls the record half out of its sleeve, with the line-up,
// a tracklist of example goals and the launch form below.
import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import type { Role } from "@/api";
import { Disc, RoleCover, inkOn, shortName, stageOf } from "@/components/Vinyl";
import "@/components/vinyl.css";
import { useDeck } from "@/lib/deck";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { Panel } from "@/ui";
import { RoleForm } from "./forms";

// The shelf opens where you left it when you come back from a role.
let lastRole: string | null = null;

const vars = (v: Record<string, string | number>) => v as CSSProperties;

function Title({ text }: { text: string }) {
  const words = text.split(" ");
  const half = Math.ceil(words.length / 2);
  return (
    <>
      {words.slice(0, half).join(" ")}
      {words.length > 1 && <br />}
      {words.slice(half).join(" ")}
    </>
  );
}

function Shelf({ roles }: { roles: Role[] }) {
  const { lite } = usePerf();
  const n = roles.length;
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      roles.findIndex((r) => r.id === lastRole),
    ),
  );
  const turn = useCallback(
    (step: number) => setActive((a) => (a + step + n) % n),
    [n],
  );
  const role = roles[active % n];
  const stage = stageOf(role.id, active);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (e.key === "ArrowLeft") turn(-1);
      if (e.key === "ArrowRight") turn(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [turn]);

  const open = (r: Role) => {
    lastRole = r.id;
    go("roles", r.id);
  };

  return (
    <section
      className="vn-stage"
      data-still={lite || undefined}
      style={vars({ "--stage": stage, "--ink": inkOn(stage) })}
      aria-roledescription="carousel"
      aria-label="Roles"
    >
      <header key={role.id} className="vn-head">
        <h1 className="vn-title">
          <Title text={shortName(role)} />
        </h1>
        <p className="vn-blurb">
          “{shortName(role)}” {role.description.charAt(0).toLowerCase()}
          {role.description.slice(1)}
        </p>
      </header>

      <div className="vn-track">
        {roles.map((r, i) => {
          let off = (((i - active) % n) + n) % n;
          if (off > n / 2) off -= n;
          const far = Math.abs(off);
          const centre = off === 0;
          return (
            <button
              key={r.id}
              type="button"
              className="vn-slot"
              data-centre={centre || undefined}
              aria-hidden={far > 2 || undefined}
              tabIndex={far > 1 ? -1 : 0}
              aria-label={
                centre ? `Open ${shortName(r)}` : `Show ${shortName(r)}`
              }
              style={vars({
                "--off": off,
                "--scale": centre ? 1 : far === 1 ? 0.72 : 0.6,
                "--show": far > 2 ? 0 : 1,
                zIndex: 10 - far,
              })}
              onClick={() => (centre ? open(r) : setActive(i))}
            >
              <Disc role={r} index={i} spin={centre && !lite} />
            </button>
          );
        })}
      </div>

      <div className="vn-controls">
        <button
          type="button"
          aria-label="Previous role"
          onClick={() => turn(-1)}
        >
          ‹
        </button>
        <span className="vn-count">
          {String(active + 1).padStart(2, "0")} / {String(n).padStart(2, "0")}
        </span>
        <button type="button" aria-label="Next role" onClick={() => turn(1)}>
          ›
        </button>
      </div>
      <p className="vn-hint">Click the record to open {shortName(role)}</p>
    </section>
  );
}

function Opened({
  role,
  index,
  goal,
}: {
  role: Role;
  index: number;
  goal: string;
}) {
  const { lite } = usePerf();
  const deck = useDeck();
  const readiness = deck.status?.workflows.find((w) => w.role_id === role.id);
  const stage = stageOf(role.id, index);
  lastRole = role.id;

  return (
    <div>
      <section
        className="vn-stage vn-open"
        data-still={lite || undefined}
        style={vars({ "--stage": stage, "--ink": inkOn(stage) })}
      >
        <button
          type="button"
          className="vn-close"
          aria-label="Back to all roles"
          onClick={() => go("roles")}
        >
          ×
        </button>
        <div className="vn-record" key={role.id}>
          <span className="vn-out">
            <Disc role={role} index={index} spin={!lite} />
          </span>
          <span className="vn-sleeve">
            <RoleCover role={role} index={index} />
            <span className="vn-sleeve-tag">
              {shortName(role)}
              <br />
              AgentOS · {role.agents.length} agents
            </span>
          </span>
        </div>
        <div className="vn-info">
          <h1 className="vn-name">{shortName(role)}</h1>
          <p className="vn-meta">
            {role.agents.length} agents · {role.tools.length} tools
          </p>
          <p className="vn-desc">{role.description}</p>
          {readiness && !readiness.ready && readiness.reason && (
            <p className="vn-warn">{readiness.reason}</p>
          )}
          <button
            type="button"
            className="vn-pill"
            onClick={() =>
              document
                .getElementById("launch")
                ?.scrollIntoView({
                  behavior: lite ? "auto" : "smooth",
                  block: "start",
                })
            }
          >
            Launch a mission
          </button>
        </div>
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[22rem_1fr]">
        <div className="grid content-start gap-6">
          {role.examples.length > 0 && (
            <Panel title="Tracklist">
              <ol className="vn-tracks">
                {role.examples.map((e, i) => (
                  <li key={e}>
                    <button
                      type="button"
                      onClick={() => go("roles", role.id, { goal: e })}
                    >
                      <span>{String(i + 1).padStart(2, "0")}</span>
                      {e}
                    </button>
                  </li>
                ))}
              </ol>
            </Panel>
          )}
          <Panel title="Line-up">
            <div className="flex flex-wrap gap-1.5">
              {role.agents.map((a) => (
                <span
                  key={a}
                  className="rounded-md bg-white/5 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                >
                  {a}
                </span>
              ))}
            </div>
            {role.tools.length > 0 && (
              <>
                <div className="mt-5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Tools
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {role.tools.map((t) => (
                    <span
                      key={t}
                      className="rounded-md bg-violet/15 px-2 py-0.5 font-mono text-[11px] text-violet-200"
                    >
                      {t}
                    </span>
                  ))}
                </div>
              </>
            )}
          </Panel>
        </div>
        <div id="launch">
          <Panel title="Launch a mission">
            <RoleForm key={role.id + goal} roleId={role.id} goal={goal} />
          </Panel>
        </div>
      </div>
    </div>
  );
}

export default function Roles({
  roleId,
  goal,
}: {
  roleId: string | null;
  goal: string;
}) {
  const deck = useDeck();
  const index = deck.roles.findIndex((r) => r.id === roleId);
  if (index >= 0)
    return <Opened role={deck.roles[index]} index={index} goal={goal} />;
  if (!deck.roles.length)
    return <section className="vn-stage vn-empty">Loading roles…</section>;
  return <Shelf roles={deck.roles} />;
}
