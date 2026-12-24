// oxlint-disable t3code/no-mock-soup-in-tests -- Written before the rule, like the tests in legacy-mock-soup-allowlist.json; that list is not edited so it merges cleanly.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModsStatusResult } from "@t3tools/contracts/mods";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const DEV = EnvironmentId.make("environment:dev");
const MAC = EnvironmentId.make("environment:mac");
const NAS = EnvironmentId.make("environment:nas");
const VPS = EnvironmentId.make("environment:vps");
const PI = EnvironmentId.make("environment:pi");

const state = vi.hoisted(() => ({
  machines: new Map<string, ModsStatusResult>(),
  /** Machines whose upload is refused. */
  refuses: new Set<string>(),
  servesThisPage: "environment:mac",
  log: [] as Array<string>,
  presentations: null as Atom.Writable<ReadonlyMap<string, unknown>> | null,
  desktopUpdate: null as Atom.Writable<unknown> | null,
  /** What each machine sends when its mods change. */
  pushes: new Map<string, Atom.Writable<unknown>>(),
}));

vi.mock("gt-react", () => ({
  msg: (message: string) => message,
  getMessages: async () => (message: string) => message,
}));
vi.mock("../lib/interfaceReload", () => ({
  reloadAfterRestart: async () => {
    state.log.push("reload after the restart");
    return true;
  },
  reloadWhenInterfaceChanges: async () => {
    state.log.push("reload if the interface changed");
    return true;
  },
}));
vi.mock("./presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  state.presentations = Atom.make<ReadonlyMap<string, unknown>>(new Map());
  return { environmentPresentations: { presentationsAtom: state.presentations } };
});
vi.mock("./desktopUpdate", async () => {
  const { Atom } = await import("effect/reactivity");
  state.desktopUpdate = Atom.make<unknown>(AsyncResult.success(null));
  return { desktopUpdateStateAtom: state.desktopUpdate };
});
vi.mock("./primaryEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { localEnvironmentIdAtom: Atom.make(() => state.servesThisPage) };
});
vi.mock("./session", () => ({
  readPreparedConnection: (environmentId: string) => ({ httpBaseUrl: `${environmentId}|` }),
}));
vi.mock("./server", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    serverEnvironment: {
      modsStatus: "status",
      modsOfferBuild: "offer",
      modsPackBuild: "pack",
      modsRestart: "restart",
      modsPrepareForUpdate: "prepare",
      modsRepairForUpdate: "repair",
      modsStatusChanges: ({ environmentId }: { environmentId: string }) => {
        const pushes = state.pushes.get(environmentId) ?? Atom.make<unknown>(AsyncResult.initial());
        state.pushes.set(environmentId, pushes);
        return pushes;
      },
    },
  };
});
vi.mock("@t3tools/client-runtime/state/assets", () => ({
  resolveAssetUrl: (base: string, path: string) => `${base}${path}`,
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  squashAtomCommandFailure: () => ({ message: "It refused." }),
  runAtomCommand: async (
    _registry: unknown,
    command: string,
    value: { environmentId: string; input: { version?: string } },
  ) => {
    const machine = state.machines.get(value.environmentId);
    if (machine === undefined) return AsyncResult.failure(null as never);
    if (command === "prepare") {
      state.log.push(`build ahead for ${value.input.version} on ${value.environmentId}`);
      return AsyncResult.success(undefined);
    }
    if (command === "repair") {
      state.log.push(`repair for ${value.input.version} on ${value.environmentId}`);
      const ahead = machine.ahead!;
      state.machines.set(value.environmentId, {
        ...machine,
        ahead: {
          ...ahead,
          unfit: ahead.unfit.map((mod) => ({ ...mod, repair: { state: "preparing" as const } })),
        },
      });
      return AsyncResult.success(undefined);
    }
    if (command === "status") return AsyncResult.success(structuredClone(machine));
    if (command === "offer") {
      return AsyncResult.success({ missingClientFiles: [], uploadUrl: "/upload" });
    }
    if (command === "pack") return AsyncResult.success({ downloadUrl: "/download" });
    state.log.push(`restart ${value.environmentId}`);
    state.machines.set(value.environmentId, { ...machine, restartPending: false });
    return AsyncResult.success(undefined);
  },
}));

const build = {
  buildId: "mod-1",
  baseVersion: "1.0.0",
  artifactSha256: "a",
  restartRequired: true,
  clientFiles: [],
  mods: [],
};
const running = (applied: boolean): ModsStatusResult => ({
  serverVersion: "1.0.0",
  build: applied ? build : null,
  restartPending: applied,
  canRestart: true,
});

beforeEach(() => {
  vi.useFakeTimers();
  state.log.length = 0;
  state.refuses.clear();
  state.machines = new Map([
    [DEV, running(true)],
    [MAC, running(false)],
    [NAS, running(false)],
  ]);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return new Response("pack");
    const environmentId = EnvironmentId.make(url.split("|")[0] ?? "");
    if (state.refuses.has(environmentId)) {
      return new Response("Its disk is full.", { status: 422 });
    }
    state.log.push(`copy to ${environmentId}`);
    state.machines.set(environmentId, running(true));
    return new Response(JSON.stringify({ buildId: build.buildId, restartRequired: true }));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("copies a mod to every machine, then restarts each, the one serving this page last", async () => {
  const { rollOutMod } = await import("./mods");

  const done = rollOutMod({ source: DEV, targets: [DEV, MAC, NAS] });
  await vi.runAllTimersAsync();
  await done;

  expect(state.log.slice(0, 2).toSorted()).toEqual([`copy to ${MAC}`, `copy to ${NAS}`]);
  expect(state.log.slice(2, 4).toSorted()).toEqual([`restart ${DEV}`, `restart ${NAS}`]);
  expect(state.log.slice(4)).toEqual([
    "reload after the restart",
    `restart ${MAC}`,
    "reload if the interface changed",
  ]);
});

it("leaves a machine that could not take the mod alone and says why", async () => {
  const { modMachineFailuresAtom, modMachineStepsAtom, rollOutMod } = await import("./mods");
  const { appAtomRegistry } = await import("../rpc/atomRegistry");
  state.refuses.add(NAS);

  const done = rollOutMod({ source: DEV, targets: [DEV, NAS] });
  await vi.runAllTimersAsync();
  await done;

  expect(state.log).toEqual([`restart ${DEV}`]);
  expect(appAtomRegistry.get(modMachineFailuresAtom).get(NAS)).toBe("Its disk is full.");
  expect(appAtomRegistry.get(modMachineStepsAtom).size).toBe(0);
});

it("after an update, hands a machine that cannot rebuild its mods the build of one that did", async () => {
  const { startModSync } = await import("./mods");
  const { appAtomRegistry } = await import("../rpc/atomRegistry");
  const mod = { id: "hide-issues", title: "Hide the Issues button", patchSha256: "a" };
  // An agent repaired the mod on dev for this version, so dev's change is no longer the Mac's.
  const repaired = { ...mod, patchSha256: "b", repairedFromSha256: "a" };
  state.machines = new Map([
    [DEV, { ...running(true), restartPending: false, build: { ...build, mods: [repaired] } }],
    [MAC, { ...running(false), paused: { mods: [mod], rebuilding: false } }],
    // Its own edit of the mod is not the one dev repaired, so dev's build would take it away.
    [
      NAS,
      { ...running(false), paused: { mods: [{ ...mod, patchSha256: "c" }], rebuilding: false } },
    ],
  ]);
  const connected = {
    connection: { phase: "connected" },
    serverConfig: { environment: { capabilities: { modBuildTransfer: true } } },
  };

  startModSync();
  appAtomRegistry.set(
    state.presentations!,
    new Map([
      [DEV, connected],
      [MAC, connected],
      [NAS, connected],
    ]),
  );
  await vi.advanceTimersByTimeAsync(12_000);

  expect(state.log.filter((entry) => entry.startsWith("copy"))).toEqual([`copy to ${MAC}`]);
  // The Mac serves this page, so the page looks for its new interface each time it asks.
  expect(state.log).toContain("reload if the interface changed");
});

it("hands a machine the build of the one that repaired its mods for the update", async () => {
  const { startModSync } = await import("./mods");
  const { appAtomRegistry } = await import("../rpc/atomRegistry");
  const kept = { id: "wide-chat", title: "Wide chat", patchSha256: "k" };
  const mod = { id: "hide-issues", title: "Hide the Issues button", patchSha256: "a" };
  const repaired = { ...mod, patchSha256: "b", repairedFromSha256: "a" };
  const settled = { ...running(true), restartPending: false };
  state.machines = new Map([
    [DEV, { ...settled, build: { ...build, buildId: "mod-3", mods: [kept, repaired] } }],
    // The update left the mod off here: only dev had an agent repair it.
    [VPS, { ...settled, build: { ...build, mods: [kept] }, needsRepair: [mod] }],
    // Nothing dev's build would bring back, so this one keeps its own.
    [NAS, { ...settled, build: { ...build, mods: [kept] } }],
  ]);
  const connected = {
    connection: { phase: "connected" },
    serverConfig: { environment: { capabilities: { modBuildTransfer: true } } },
  };

  startModSync();
  appAtomRegistry.set(
    state.presentations!,
    new Map([
      [DEV, connected],
      [VPS, connected],
      [NAS, connected],
    ]),
  );
  await vi.advanceTimersByTimeAsync(1_000);

  expect(state.log.filter((entry) => entry.startsWith("copy"))).toEqual([`copy to ${VPS}`]);
});

it("sends a copy that failed again later, while the other machine was restarting", async () => {
  const { modMachineFailuresAtom, startModSync } = await import("./mods");
  const { appAtomRegistry } = await import("../rpc/atomRegistry");
  const mod = { id: "hide-issues", title: "Hide the Issues button", patchSha256: "a" };
  state.machines = new Map([
    [
      DEV,
      {
        ...running(true),
        restartPending: false,
        build: { ...build, buildId: "mod-2", mods: [mod] },
      },
    ],
    [PI, { ...running(false), paused: { mods: [mod], rebuilding: false } }],
  ]);
  state.refuses.add(PI);
  const connected = {
    connection: { phase: "connected" },
    serverConfig: { environment: { capabilities: { modBuildTransfer: true } } },
  };

  startModSync();
  appAtomRegistry.set(
    state.presentations!,
    new Map([
      [DEV, connected],
      [PI, connected],
    ]),
  );
  await vi.advanceTimersByTimeAsync(12_000);
  expect(state.log.filter((entry) => entry.startsWith("copy"))).toEqual([]);
  expect(appAtomRegistry.get(modMachineFailuresAtom).get(PI)).toBe("Its disk is full.");

  state.refuses.delete(PI);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(state.log.filter((entry) => entry.startsWith("copy"))).toEqual([`copy to ${PI}`]);
  expect(appAtomRegistry.get(modMachineFailuresAtom).has(PI)).toBe(false);
});

it("asks a machine running the user's mods to build them for an update once it is offered", async () => {
  const { startModSync } = await import("./mods");
  const { appAtomRegistry } = await import("../rpc/atomRegistry");
  state.machines = new Map([
    [DEV, { ...running(true), restartPending: false }],
    [MAC, running(false)],
  ]);
  const connected = {
    connection: { phase: "connected" },
    serverConfig: { environment: { capabilities: { modBuildTransfer: true } } },
  };

  startModSync();
  appAtomRegistry.set(
    state.presentations!,
    new Map([
      [DEV, connected],
      [MAC, connected],
    ]),
  );
  await vi.advanceTimersByTimeAsync(1_000);
  expect(state.log.filter((entry) => entry.startsWith("build ahead"))).toEqual([]);

  const offered = AsyncResult.success({ availableVersion: "1.0.1" });
  appAtomRegistry.set(state.desktopUpdate!, offered);
  // The same offer again, as on every download progress report.
  appAtomRegistry.set(state.desktopUpdate!, AsyncResult.success({ availableVersion: "1.0.1" }));
  await vi.advanceTimersByTimeAsync(1_000);

  expect(state.log.filter((entry) => entry.startsWith("build ahead"))).toEqual([
    `build ahead for 1.0.1 on ${DEV}`,
  ]);
});

it("shows a change an agent made on a machine as soon as the machine sends it", async () => {
  const { modStatusesAtom, startModSync } = await import("./mods");
  const { appAtomRegistry } = await import("../rpc/atomRegistry");
  const mod = { id: "hide-issue-button", title: "Hide the issue button", patchSha256: "a" };
  const settled = { ...running(false), restartPending: false };
  // Earlier tests' syncs already asked the other machines.
  state.machines = new Map([[VPS, { ...settled, needsRepair: [mod] }]]);

  startModSync();
  appAtomRegistry.set(
    state.presentations!,
    new Map([
      [
        VPS,
        {
          connection: { phase: "connected" },
          serverConfig: {
            environment: { capabilities: { modBuildTransfer: true, modDelete: true } },
          },
        },
      ],
    ]),
  );
  await vi.advanceTimersByTimeAsync(1_000);
  expect(appAtomRegistry.get(modStatusesAtom).get(VPS)?.needsRepair).toEqual([mod]);

  // An agent deleted the mod; the page does not ask again by itself for a settled machine.
  appAtomRegistry.set(state.pushes.get(VPS)!, AsyncResult.success(settled));

  expect(appAtomRegistry.get(modStatusesAtom).get(VPS)?.needsRepair).toBeUndefined();
});

it("holds an update until the mods are ready, repairing each on one machine only", async () => {
  const { modStatusesAtom, readyModsForUpdate } = await import("./mods");
  const { appAtomRegistry } = await import("../rpc/atomRegistry");
  const mod = { id: "keep-thread-settled", title: "Keep thread where it is", patchSha256: "a" };
  const holding = { ...running(true), restartPending: false, build: { ...build, mods: [mod] } };
  // The Mac holds the same mod, so it takes dev's build after the update and repairs nothing.
  const mac: ModsStatusResult = {
    ...holding,
    ahead: { version: "1.0.1", state: "ready", unfit: [mod] },
  };
  state.machines.set(MAC, mac);
  const report = (ahead: NonNullable<ModsStatusResult["ahead"]>) => {
    const status = { ...holding, ahead };
    state.machines.set(DEV, status);
    appAtomRegistry.set(
      modStatusesAtom,
      new Map([
        [DEV, status],
        [MAC, mac],
      ]),
    );
  };
  report({ version: "1.0.1", state: "checking", unfit: [] });

  let ready = false;
  const waited = readyModsForUpdate("1.0.1", new AbortController().signal).then((failures) => {
    ready = true;
    return failures;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(ready).toBe(false);

  report({ version: "1.0.1", state: "ready", unfit: [mod] });
  await vi.advanceTimersByTimeAsync(0);
  report({
    version: "1.0.1",
    state: "ready",
    unfit: [{ ...mod, repair: { state: "running", threadId: "thread-1" } }],
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(ready).toBe(false);

  // The repair passed and the build for 1.0.1 now holds the mod.
  report({ version: "1.0.1", state: "ready", unfit: [] });
  expect(await waited).toEqual([]);
  expect(state.log.filter((entry) => entry.startsWith("repair"))).toEqual([
    `repair for 1.0.1 on ${DEV}`,
  ]);
});
