import type { EnvironmentId } from "@t3tools/contracts";

import type { ModsAhead } from "~/state/mods";

export interface UpdateModsMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly ahead: ModsAhead;
  /** The mods that machine runs now. */
  readonly applied: ReadonlyArray<{ readonly id: string; readonly title: string }>;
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
  const rows = machines.flatMap(({ environmentId, label, ahead, applied }) => {
    const unapplied = ahead.unfit.filter((mod) => applied.every((other) => other.id !== mod.id));
    return [...applied, ...unapplied].map(({ id, title }): UpdateModRow => {
      const row = { modId: id, title, environmentId, machine: label, threadId: null };
      if (ahead.state === "checking") return { ...row, state: "checking" };
      if (ahead.state === "failed") return { ...row, state: "unbuilt" };
      const unfit = ahead.unfit.find((mod) => mod.id === id);
      if (unfit === undefined) return { ...row, state: "fits" };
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
