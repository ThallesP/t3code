import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { ModsAhead } from "~/state/mods";

export interface UpdateModsMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly ahead: ModsAhead;
  /** The mods that machine runs now. */
  readonly applied: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  /** The machine that repairs this one's mods too. This one takes its build after the update. */
  readonly repairedOn: EnvironmentId | null;
}

export type UpdateModState =
  | "checking"
  | "fits"
  | "unfit"
  | "preparing"
  | "running"
  | "passed"
  | "failed"
  | "unbuilt";

export interface UpdateModRow {
  readonly modId: string;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  readonly state: UpdateModState;
  /** The thread of the agent repairing it. */
  readonly threadId: string | null;
}

/** What the update does to each mod on each machine, with one mod's machines next to each other. */
export function updateModRows(
  machines: ReadonlyArray<UpdateModsMachine>,
): ReadonlyArray<UpdateModRow> {
  const rows = machines.flatMap(({ environmentId, label, ahead, applied, repairedOn }) => {
    const repairer = machines.find((other) => other.environmentId === repairedOn);
    const unapplied = ahead.unfit.filter((mod) => applied.every((other) => other.id !== mod.id));
    return [...applied, ...unapplied].map(({ id, title }): UpdateModRow => {
      const row = { modId: id, title, environmentId, machine: label, threadId: null };
      if (ahead.state === "checking") return { ...row, state: "checking" };
      if (ahead.state === "failed") return { ...row, state: "unbuilt" };
      const unfit = ahead.unfit.find((mod) => mod.id === id);
      if (unfit === undefined) return { ...row, state: "fits" };
      if (repairer !== undefined) {
        // One agent repairs it there, and this machine takes that build after the update.
        const there = repairer.ahead.unfit.find((mod) => mod.id === id);
        if (there !== undefined && there.repair === undefined) return { ...row, state: "unfit" };
        return { ...row, state: there?.repair?.state === "failed" ? "failed" : "unbuilt" };
      }
      return {
        ...row,
        state: unfit.repair?.state ?? "unfit",
        threadId: unfit.repair?.threadId ?? null,
      };
    });
  });
  const order = [...new Set(rows.map((row) => row.modId))];
  return rows.toSorted((left, right) => order.indexOf(left.modId) - order.indexOf(right.modId));
}
