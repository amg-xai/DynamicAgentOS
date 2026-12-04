// Where a routed goal goes next: a role's form, or (for one calendar event) straight to
// Approvals, where the event waits until you hold to approve. Nothing is written before that.
import { post, type ActionApproval, type RouteDecision } from "@/api";
import { go } from "@/lib/router";

export const CALENDAR_ROLE_ID = "calendar";
// A goal naming an email address: the email is written for you and waits in Approvals.
export const COMPOSE_ROLE_ID = "compose";

export async function openGoal(decision: RouteDecision, goal: string): Promise<string> {
  if (decision.role_id === COMPOSE_ROLE_ID) {
    const email = await post<ActionApproval>("/mail/compose", { goal });
    go("approvals");
    return `${email.summary}. Read it, then hold to approve and it is sent.`;
  }
  if (decision.role_id !== CALENDAR_ROLE_ID) {
    go("roles", decision.role_id, { goal });
    return `${decision.role_name} takes this.`;
  }
  const action = await post<ActionApproval>("/calendar/events", { goal });
  go("approvals");
  return `${action.summary}. Hold to approve it in Approvals.`;
}
