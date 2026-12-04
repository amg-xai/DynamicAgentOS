// Typed client for the AgentOS API (same origin). Every write sends JSON, as the API's
// CSRF guard requires, even when the body is empty.

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const init: RequestInit = { method, headers: { Accept: "application/json" } };
  if (method !== "GET") {
    init.headers = { ...init.headers, "Content-Type": "application/json" };
    init.body = JSON.stringify(body ?? {});
  }
  const response = await fetch(path, init);
  // Server mode: a signed-out session goes back to the sign-in page.
  if (response.status === 401 && typeof window !== "undefined")
    window.location.assign("/login");
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const data = await response.json();
      detail =
        typeof data.detail === "string"
          ? data.detail
          : JSON.stringify(data.detail);
    } catch {
      /* keep status text */
    }
    throw new ApiError(response.status, explain(response.status, detail));
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

function explain(status: number, detail: string): string {
  if (status === 403) return `Not allowed: ${detail}`;
  if (status === 409) return `Changed or not possible right now: ${detail}`;
  if (status === 422) return detail;
  return detail || `HTTP ${status}`;
}

export const get = <T>(path: string) => request<T>("GET", path);
export const post = <T>(path: string, body?: unknown) =>
  request<T>("POST", path, body);
export const put = <T>(path: string, body?: unknown) =>
  request<T>("PUT", path, body);
export const patch = <T>(path: string, body?: unknown) =>
  request<T>("PATCH", path, body);
export const del = <T>(path: string) => request<T>("DELETE", path, {});

// ------------------------------------------------------------------ types

export type TaskStatus =
  | "PENDING"
  | "READY"
  | "RUNNING"
  | "WAITING_APPROVAL"
  | "BLOCKED"
  | "FAILED"
  | "COMPLETED"
  | "CANCELLED";

export interface Task {
  id: string;
  title: string;
  agent_id: string;
  dependencies: string[];
  inputs: Record<string, unknown>;
  input_bindings: Record<string, { task_id: string; output_key: string }>;
  review_required: boolean;
  status: TaskStatus;
  attempts: number;
  outputs: Record<string, unknown> | null;
  error: string | null;
  artifact_refs: string[];
}

export interface Mission {
  id: string;
  goal: string;
  role_id: string;
  status: TaskStatus;
  version: number;
  created_at: string;
  updated_at: string;
  tasks: Task[];
  planning: {
    contract?: string | null;
    rationale: string;
    constraints: string[];
  } | null;
}

export interface Role {
  id: string;
  name: string;
  description: string;
  agents: string[];
  tools: string[];
  keywords: string[];
  examples: string[];
}

export interface RouteDecision {
  role_id: string;
  role_name: string;
  score: number;
  matched: string[];
  intent?: string | null; // what the goal was understood as ("Buying groceries")
}

export interface MissionEvent {
  sequence: number;
  timestamp: string;
  actor: string;
  action: string;
  task_id: string | null;
  details: Record<string, unknown>;
}

export interface Artifact {
  id: string;
  task_id: string;
  name: string;
  media_type: string;
  sha256: string;
  size: number;
}

export interface Approval {
  id: string;
  mission_id: string;
  task_id: string;
  payload: { outputs: unknown; artifact_refs: string[] };
  payload_digest: string;
  status: string;
  created_at: string;
}

export interface ActionApproval {
  id: string;
  mission_id: string;
  task_id: string;
  agent_id: string;
  tool_id: string;
  summary: string;
  inputs: Record<string, unknown>;
  payload_digest: string;
  provider_mode: "offline" | "free" | "live";
  status:
    "PENDING" | "APPROVED" | "DENIED" | "EXECUTING" | "EXECUTED" | "FAILED";
  created_at: string;
  result: Record<string, unknown> | null;
  error: string | null;
}

export interface StandingMission {
  id: string;
  name: string;
  role_id: string;
  goal: string;
  trigger:
    | { kind: "interval"; every_minutes: number }
    | { kind: "daily"; at: string; weekdays: number[] }
    | { kind: "once"; at: string }
    | { kind: "event"; event: string };
  enabled: boolean;
  last_run_at: string | null;
  last_outcome: string | null;
  last_error: string | null;
  run_count: number;
}

export interface ProviderHealth {
  provider: string;
  mode: string;
  status: "offline" | "ready" | "missing_credentials" | "degraded";
  detail: string;
  credentials: string[];
}

export interface IntegrationEvent {
  timestamp: string;
  provider: string;
  operation: string;
  mode: string;
  source: string;
  outcome: string;
  latency_ms: number;
  error_category: string | null;
}

export interface Notification {
  id: string;
  created_at: string;
  title: string;
  body: string;
  level: "info" | "action_required" | "warning";
  mission_id: string | null;
  action_id: string | null;
  read: boolean;
}

export interface Preference {
  role_id: string;
  key: string;
  value: unknown;
  updated_at: string;
}

export interface Reminder {
  id: string;
  mission_id: string | null;
  due_at: string;
  title: string;
  body: string;
  delivered: boolean;
}

export type SiteCategory = "grocery" | "travel" | "shopping";

export interface Site {
  id: string;
  name: string;
  category: SiteCategory;
  domain: string;
  home_url: string;
  search_url: string | null;
  icon: string;
  capabilities: ("search_handoff" | "open_only")[];
  verified: string | null;
  note: string | null;
  automation: "allowed" | "forbidden" | "unknown";
  automation_evidence: string | null;
  automation_checked: string | null;
}

export interface SystemStatus {
  user_role: "viewer" | "operator" | "admin";
  desktop_session?: string | null; // set when the desktop app started this backend
  repository_url?: string | null; // the workspace repository on GitHub, if it has a GitHub remote
  active_runs: number;
  workflows: {
    role_id: string;
    name: string;
    ready: boolean;
    reason: string | null;
  }[];
}

export interface AccountInfo {
  id: string;
  name: string;
  used_for: string;
  identity: string | null; // whose account it is: an address, a plan, a repository
  status: "ok" | "attention" | "off" | "info";
  detail: string;
  fix: string | null;
}

export interface AccountsReport {
  checked_at: string;
  accounts: AccountInfo[];
  needs_you: number;
}

// ------------------------------------------------------------------ calls

export interface TaskProgress {
  id: string;
  title: string;
  agent_id: string;
  capability: string | null;
  status: TaskStatus;
  started_at: string | null;
  finished_at: string | null;
  elapsed_seconds: number | null;
  estimated_seconds: number;
  low_seconds: number;
  high_seconds: number;
  samples: number;
  predicted_start_seconds: number | null;
  predicted_end_seconds: number | null;
  waiting_for_you: boolean;
  after_approval: boolean;
  overdue: boolean;
}

export interface MissionProgress {
  mission_id: string;
  status: TaskStatus;
  computed_at: string;
  percent: number;
  eta_seconds: number | null;
  eta_low_seconds: number | null;
  eta_high_seconds: number | null;
  eta_at: string | null;
  after_approval_seconds: number;
  waiting_for_you: string[];
  confidence: "low" | "medium" | "high";
  basis: string;
  tasks: TaskProgress[];
}

export interface AgentInfo {
  id: string;
  name: string;
  role: string;
  capability: string | null;
  tools: string[];
  permissions: string[];
}

export const api = {
  status: () => get<SystemStatus>("/status"),
  accounts: () => get<AccountsReport>("/accounts"),
  refreshAccounts: () => post<AccountsReport>("/accounts/refresh", {}),
  agents: () => get<AgentInfo[]>("/agents"),
  progress: (id: string) => get<MissionProgress>(`/missions/${id}/progress`),
  roles: () => get<Role[]>("/roles"),
  route: (goal: string) => post<RouteDecision>("/route", { goal }),
  missions: (params = "") => get<Mission[]>(`/missions?limit=100${params}`),
  mission: (id: string) => get<Mission>(`/missions/${id}`),
  /** All events, oldest first. The API pages ascending by sequence, so follow `after`. */
  events: async (id: string) => {
    const all: MissionEvent[] = [];
    for (let page = 0; page < 20; page++) {
      const after = all.length ? all[all.length - 1].sequence : 0;
      const batch = await get<MissionEvent[]>(
        `/missions/${id}/events?after=${after}&limit=1000`,
      );
      all.push(...batch);
      if (batch.length < 1000) break;
    }
    return all;
  },
  artifacts: (id: string) => get<Artifact[]>(`/missions/${id}/artifacts`),
  artifactText: async (id: string) => {
    const response = await fetch(`/artifacts/${id}/content`);
    if (!response.ok)
      throw new ApiError(response.status, "Artifact unavailable");
    return response.text();
  },
  run: (m: Mission) =>
    post<Mission>(`/missions/${m.id}/run`, { expected_version: m.version }),
  approvals: (missionId: string) =>
    get<Approval[]>(`/missions/${missionId}/approvals`),
  decide: (a: Approval, version: number, decision: "approve" | "deny") =>
    post<Mission>(`/approvals/${a.id}/decision`, {
      expected_version: version,
      decision,
      payload_digest: a.payload_digest,
    }),
  actions: (status = "PENDING") =>
    get<ActionApproval[]>(`/actions?status=${status}`),
  decideAction: (a: ActionApproval, decision: "approve" | "deny") =>
    post<ActionApproval>(`/actions/${a.id}/decision`, {
      decision,
      payload_digest: a.payload_digest,
      confirm: decision === "approve",
    }),
  standing: () =>
    get<{
      items: {
        standing: StandingMission & { budget?: { max_tool_calls: number } };
        running: boolean;
        next_run_at?: string | null;
        last_run_tool_calls?: number | null;
      }[];
      supported_roles: string[];
    }>("/standing-missions"),
  createStanding: (body: unknown) =>
    post<StandingMission>("/standing-missions", body),
  toggleStanding: (id: string, enabled: boolean) =>
    patch<StandingMission>(`/standing-missions/${id}`, { enabled }),
  triggerStanding: (id: string) =>
    post<StandingMission>(`/standing-missions/${id}/trigger`, {}),
  killStanding: (id: string) =>
    post<StandingMission>(`/standing-missions/${id}/kill`, {}),
  deleteStanding: (id: string) => del<void>(`/standing-missions/${id}`),
  killAll: () => post<{ killed: string[] }>("/standing-missions/kill-all", {}),
  health: () => get<ProviderHealth[]>("/integrations/health"),
  integrationEvents: () =>
    get<IntegrationEvent[]>("/integrations/events?limit=50"),
  notifications: () => get<Notification[]>("/notifications?limit=50"),
  markRead: (id: string) => post<void>(`/notifications/${id}/read`, {}),
  preferences: () => get<Preference[]>("/preferences"),
  deletePreference: (role: string, key: string) =>
    del<{ deleted: number }>(`/preferences/${role}/${key}`),
  reminders: () => get<Reminder[]>("/reminders?pending_only=true"),
  deleteReminder: (id: string) => del<void>(`/reminders/${id}`),
  create: (path: string, body: unknown) => post<Mission>(path, body),
  sites: () =>
    get<{ sites: Site[]; preferred: Record<SiteCategory, string | null> }>(
      "/sites",
    ),
  chooseSite: (category: SiteCategory, siteId: string) =>
    put<{ sites: Site[]; preferred: Record<SiteCategory, string | null> }>(
      `/sites/preferred/${category}`,
      { site_id: siteId },
    ),
  clearSite: (category: SiteCategory) =>
    del<{ sites: Site[]; preferred: Record<SiteCategory, string | null> }>(
      `/sites/preferred/${category}`,
    ),
};
