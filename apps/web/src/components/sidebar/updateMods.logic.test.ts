import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { updateModRows } from "./updateMods.logic";

const DEV = EnvironmentId.make("environment:dev");
const MAC = EnvironmentId.make("environment:mac");
const keep = { id: "keep-thread", title: "Keep thread where it is", patchSha256: "a" };
const wide = { id: "wide-chat", title: "Wide chat", patchSha256: "b" };

it("says what the update does to each mod on each machine, a mod's machines together", () => {
  const rows = updateModRows([
    {
      environmentId: DEV,
      label: "dev",
      applied: [keep, wide],
      ahead: {
        version: "1.0.1",
        state: "ready",
        unfit: [{ ...keep, repair: { state: "running", threadId: "thread-1" } }],
      },
    },
    {
      environmentId: MAC,
      label: "Mac",
      applied: [keep, wide],
      ahead: { version: "1.0.1", state: "ready", unfit: [keep] },
    },
  ]);

  expect(rows.map((row) => [row.title, row.machine, row.state, row.threadId])).toEqual([
    ["Keep thread where it is", "dev", "running", "thread-1"],
    ["Keep thread where it is", "Mac", "unfit", null],
    ["Wide chat", "dev", "fits", null],
    ["Wide chat", "Mac", "fits", null],
  ]);
});

it("shows a machine's mods while it still checks them, and when it could not build them", () => {
  const rows = updateModRows([
    {
      environmentId: DEV,
      label: "dev",
      applied: [keep],
      ahead: { version: "1.0.1", state: "checking", unfit: [] },
    },
    {
      environmentId: MAC,
      label: "Mac",
      applied: [keep],
      ahead: { version: "1.0.1", state: "failed", unfit: [], failure: "No network." },
    },
  ]);

  expect(rows.map((row) => [row.machine, row.state])).toEqual([
    ["dev", "checking"],
    ["Mac", "unbuilt"],
  ]);
});
