import type { ModsStatusResult } from "@t3tools/contracts/mods";
import { describe, expect, it } from "vite-plus/test";

import { modRowState } from "./ModsSettings.logic";

const mod = (id: string, enabled: boolean) => ({ id, title: id, enabled, intent: "" });
const status = (overrides: Partial<ModsStatusResult>): ModsStatusResult => ({
  serverVersion: "1.0.0",
  build: null,
  restartPending: false,
  canRestart: true,
  ...overrides,
});
const build = (ids: ReadonlyArray<string>) => ({
  buildId: "b",
  baseVersion: "1.0.0",
  artifactSha256: "a",
  restartRequired: true,
  clientFiles: [],
  mods: ids.map((id) => ({ id, title: id })),
});

describe("modRowState", () => {
  it("marks a mod in the running build as running, so it cannot be deleted", () => {
    expect(modRowState(status({ build: build(["a"]) }), mod("a", true))).toEqual({
      state: "on",
      running: true,
    });
    expect(
      modRowState(status({ build: build(["a"]), restartPending: true }), mod("a", true)),
    ).toEqual({ state: "restart", running: true });
  });

  it("lets a mod that is off, paused or broken be deleted", () => {
    expect(modRowState(status({}), mod("a", false))).toEqual({ state: "off", running: false });
    expect(
      modRowState(status({ needsRepair: [{ id: "a", title: "a" }] }), mod("a", false)),
    ).toEqual({ state: "repair", running: false });
    expect(
      modRowState(
        status({ paused: { mods: [{ id: "a", title: "a" }], rebuilding: false } }),
        mod("a", true),
      ),
    ).toEqual({ state: "paused", running: false });
  });
});
