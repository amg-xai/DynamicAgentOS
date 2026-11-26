// Dependency order for the task graph's node-by-node unfold (pure, tested).
import type { Task } from "@/api";

/** Tasks in dependency order (stable for ties), for the node-by-node unfold. */
export function topoOrder(tasks: Pick<Task, "id" | "dependencies">[]): string[] {
  const done = new Set<string>();
  const order: string[] = [];
  while (order.length < tasks.length) {
    const next = tasks.filter((t) => !done.has(t.id) && t.dependencies.every((d) => done.has(d) || !tasks.some((x) => x.id === d)));
    if (!next.length) break; // a cycle cannot happen (the backend validates plans), but never loop
    next.forEach((t) => {
      done.add(t.id);
      order.push(t.id);
    });
  }
  return order;
}
