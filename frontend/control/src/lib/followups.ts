// What an approved result does next, by itself: the server computes the exact actions from the
// reviewed outputs ("Add 9 trip stops to your Google Calendar", "Send reply to ..."), the card
// lists them, and the one approval that approves the result also carries them out.
import { get, post, type Mission } from "@/api";

export type FollowUp = {
  tool_id: string;
  summary: string;
  inputs: Record<string, unknown>;
  available: boolean;
  action: {
    status: string;
    error?: string | null;
    result?: Record<string, unknown> | null;
  } | null;
};
export type FollowUpPlan = {
  mission_id: string;
  plan_digest: string;
  followups: FollowUp[];
};

const CONTRACTS = ["trip_v1", "home_v1", "mail_triage_v1"];
export const actsAfterApproval = (mission: Mission) =>
  CONTRACTS.includes(mission.planning?.contract ?? "");

// The plan each card showed, so the approval runs exactly that plan (by its digest).
const shown = new Map<string, FollowUpPlan>();
export const shownPlan = (missionId: string) => shown.get(missionId) ?? null;

export async function loadFollowUps(
  mission: Mission,
): Promise<FollowUpPlan | null> {
  if (!actsAfterApproval(mission)) return null;
  const plan = await get<FollowUpPlan>(`/missions/${mission.id}/followups`);
  shown.set(mission.id, plan);
  return plan;
}

/** After the result is approved: do what the card showed. Returns one line on what happened. */
export async function runFollowUps(missionId: string): Promise<string | null> {
  const plan = shown.get(missionId);
  if (!plan || plan.followups.length === 0) return null;
  const done = await post<FollowUpPlan>(
    `/missions/${missionId}/followups/run`,
    {
      plan_digest: plan.plan_digest,
    },
  );
  shown.set(missionId, done);
  return outcome(done.followups);
}

export function outcome(items: FollowUp[]): string {
  const ok = items.filter((f) => f.action?.status === "EXECUTED");
  const failed = items.filter((f) => f.action && f.action.status === "FAILED");
  const offline = ok.some(
    (f) =>
      (f.action?.result as { provenance?: { source?: string } } | null)
        ?.provenance?.source === "fixture",
  );
  const parts = [];
  if (ok.length)
    parts.push(
      `Done: ${ok.map((f) => f.summary.replace(/^Add /, "added ").replace(/^Send /, "sent ")).join("; ")}`,
    );
  if (failed.length)
    parts.push(
      `Failed: ${failed.map((f) => `${f.summary} (${f.action?.error ?? "error"})`).join("; ")}`,
    );
  if (offline) parts.push("(offline demo: nothing reached Google)");
  return parts.join(". ") || "Nothing needed doing.";
}
