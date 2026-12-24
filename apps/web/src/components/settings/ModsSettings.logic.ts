import type { ModsStatusResult } from "@t3tools/contracts/mods";

export type SavedMod = NonNullable<ModsStatusResult["saved"]>[number];
export type ModState = "on" | "restart" | "paused" | "repair" | "off";

export function modRowState(status: ModsStatusResult, mod: SavedMod) {
  const listed = (mods: ReadonlyArray<{ readonly id: string }> | undefined) =>
    mods?.some((other) => other.id === mod.id) === true;
  // The server refuses to delete a mod in the build it runs; rolling back takes it out first.
  const running = listed(status.build?.mods);
  const state: ModState = listed(status.needsRepair)
    ? "repair"
    : listed(status.paused?.mods)
      ? "paused"
      : running
        ? status.restartPending
          ? "restart"
          : "on"
        : mod.enabled
          ? "on"
          : "off";
  return { state, running };
}
