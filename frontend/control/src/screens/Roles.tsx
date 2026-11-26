import { useMemo } from "react";
import { motion } from "motion/react";
import InfiniteMenu from "@/components/rb/InfiniteMenu";
import SpotlightCard from "@/components/rb/SpotlightCard";
import { useDeck } from "@/lib/deck";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { lookOf, roleImage } from "@/roles";
import { Panel, ScreenTitle } from "@/ui";
import { RoleForm } from "./forms";

export default function Roles({ roleId, goal }: { roleId: string | null; goal: string }) {
  const deck = useDeck();
  const { lite } = usePerf();
  const items = useMemo(
    () => deck.roles.map((r) => ({ image: roleImage(r.id, r.name), title: r.name.split(" (")[0], description: r.description, link: r.id })),
    [deck.roles],
  );
  const role = deck.roles.find((r) => r.id === roleId);
  const readiness = deck.status?.workflows.find((w) => w.role_id === roleId);

  return (
    <div>
      <ScreenTitle kicker="Crew manifest" title={role ? role.name : "Roles"} />
      {!lite && items.length > 0 && !role && (
        <div className="glass relative mb-8 h-[520px] overflow-hidden rounded-3xl">
          <InfiniteMenu
            items={items}
            theme="dark"
            accentColor="#3df5ff"
            backgroundColor="transparent"
            onItemClick={(item) => item.link && go("roles", item.link)}
          />
          <div className="pointer-events-none absolute bottom-4 left-0 right-0 text-center font-mono text-[11px] uppercase tracking-[0.3em] text-slate-500">
            Drag to spin · click a role to open it
          </div>
        </div>
      )}

      {!role && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {deck.roles.map((r, i) => {
            const look = lookOf(r.id);
            const card = (
              <button type="button" onClick={() => go("roles", r.id)} className="flex h-full w-full flex-col p-5 text-left">
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl text-xl font-bold text-void" style={{ background: look.color, boxShadow: `0 0 30px -6px ${look.color}` }}>
                  {look.glyph}
                </div>
                <div className="font-semibold text-white">{r.name}</div>
                <p className="mt-2 line-clamp-4 text-sm text-slate-400">{r.description}</p>
                <div className="mt-auto pt-4 font-mono text-[11px] text-slate-500">
                  {r.agents.length} agents · {r.tools.length} tools
                </div>
              </button>
            );
            return (
              <motion.div key={r.id} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }} whileHover={lite ? undefined : { rotateX: 4, rotateY: -4, y: -4 }} style={{ perspective: 800 }}>
                {lite ? (
                  <div className="glass h-full rounded-2xl">{card}</div>
                ) : (
                  <SpotlightCard className="glass h-full rounded-2xl" spotlightColor={`${look.color}44`}>
                    {card}
                  </SpotlightCard>
                )}
              </motion.div>
            );
          })}
        </div>
      )}

      {role && (
        <div className="grid gap-6 lg:grid-cols-[22rem_1fr]">
          <Panel title="About this role">
            <button type="button" onClick={() => go("roles")} className="mb-4 text-xs text-cyan hover:underline">
              ← All roles
            </button>
            <p className="text-sm text-slate-300">{role.description}</p>
            {readiness && !readiness.ready && readiness.reason && (
              <p className="mt-4 rounded-lg bg-amber/10 p-3 text-xs text-amber">{readiness.reason}</p>
            )}
            <div className="mt-5 text-xs font-semibold uppercase tracking-wider text-slate-500">Agents</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {role.agents.map((a) => (
                <span key={a} className="rounded-md bg-white/5 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                  {a}
                </span>
              ))}
            </div>
            {role.tools.length > 0 && (
              <>
                <div className="mt-5 text-xs font-semibold uppercase tracking-wider text-slate-500">Tools</div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {role.tools.map((t) => (
                    <span key={t} className="rounded-md bg-violet/15 px-2 py-0.5 font-mono text-[11px] text-violet-200">
                      {t}
                    </span>
                  ))}
                </div>
              </>
            )}
            {role.examples.length > 0 && (
              <>
                <div className="mt-5 text-xs font-semibold uppercase tracking-wider text-slate-500">Try</div>
                <ul className="mt-2 space-y-1.5">
                  {role.examples.map((e) => (
                    <li key={e}>
                      <button type="button" className="text-left text-sm text-slate-300 hover:text-cyan" onClick={() => go("roles", role.id, { goal: e })}>
                        “{e}”
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Panel>
          <Panel title="Launch a mission">
            <RoleForm key={role.id + goal} roleId={role.id} goal={goal} />
          </Panel>
        </div>
      )}
    </div>
  );
}
