import type { ModsStatusResult } from "@t3tools/contracts/mods";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ModBuildInstallResult } from "@t3tools/contracts/mods";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  type AtomCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type M, getMessages, msg } from "gt-react";

import { reloadAfterRestart, reloadWhenInterfaceChanges } from "../lib/interfaceReload";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { desktopUpdateStateAtom } from "./desktopUpdate";
import { environmentPresentations } from "./presentation";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";
import { readPreparedConnection } from "./session";

/**
 * A mod is built on the machine its thread runs on. Every other machine this app is connected
 * to gets a copy of the finished build, carried by this app: it downloads the build from the
 * one machine and uploads it to the other, so the two never need to reach each other.
 */

const EXCLUDED_STORAGE_KEY = "t3code:mods:excluded-machines";
const DISMISSED_REPAIRS_STORAGE_KEY = "t3code:mods:dismissed-repairs";
const decodeInstallResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(ModBuildInstallResult),
);
const decodeNames = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeNames = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const readNames = (key: string): ReadonlyArray<string> => {
  try {
    return Option.getOrElse(decodeNames(localStorage.getItem(key)), () => []);
  } catch {
    return [];
  }
};

const writeNames = (key: string, names: ReadonlyArray<string>) => {
  try {
    localStorage.setItem(key, encodeNames(names));
  } catch {
    // Private windows refuse storage; the choice then lasts for this page only.
  }
};

/** Machines the user chose to leave out when a mod is applied. Everything else gets it. */
export const excludedModMachinesAtom = Atom.make<ReadonlyArray<string>>(
  readNames(EXCLUDED_STORAGE_KEY),
).pipe(Atom.keepAlive, Atom.withLabel("web-mods:excluded-machines"));

/** Mods the user was told need repair and waved away. */
export const dismissedModRepairsAtom = Atom.make<ReadonlyArray<string>>(
  readNames(DISMISSED_REPAIRS_STORAGE_KEY),
).pipe(Atom.keepAlive, Atom.withLabel("web-mods:dismissed-repairs"));

export function dismissModRepairs(modIds: ReadonlyArray<string>): void {
  const next = [...new Set([...appAtomRegistry.get(dismissedModRepairsAtom), ...modIds])];
  appAtomRegistry.set(dismissedModRepairsAtom, next);
  writeNames(DISMISSED_REPAIRS_STORAGE_KEY, next);
}

export function setModMachineIncluded(environmentId: EnvironmentId, included: boolean): void {
  const others = appAtomRegistry
    .get(excludedModMachinesAtom)
    .filter((excluded) => excluded !== environmentId);
  const next = included ? others : [...others, environmentId];
  appAtomRegistry.set(excludedModMachinesAtom, next);
  writeNames(EXCLUDED_STORAGE_KEY, next);
}

/** What each connected machine has applied, as of its last answer. */
export const modStatusesAtom = Atom.make<ReadonlyMap<EnvironmentId, ModsStatusResult>>(
  new Map(),
).pipe(Atom.keepAlive, Atom.withLabel("web-mods:statuses"));

export type ModMachineStep = "copying" | "waiting" | "restarting";

/** What a rollout is doing on each machine right now. */
export const modMachineStepsAtom = Atom.make<ReadonlyMap<EnvironmentId, ModMachineStep>>(
  new Map(),
).pipe(Atom.keepAlive, Atom.withLabel("web-mods:machine-steps"));

/** Why the last rollout stopped on a machine. */
export const modMachineFailuresAtom = Atom.make<ReadonlyMap<EnvironmentId, string>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-mods:machine-failures"),
);

const setEntry = <A>(
  atom: Atom.Writable<ReadonlyMap<EnvironmentId, A>>,
  environmentId: EnvironmentId,
  value: A | null,
) => {
  const next = new Map(appAtomRegistry.get(atom));
  if (value === null) next.delete(environmentId);
  else next.set(environmentId, value);
  appAtomRegistry.set(atom, next);
};

const failureText = (failure: unknown, m: M) =>
  typeof failure === "object" &&
  failure !== null &&
  "message" in failure &&
  typeof failure.message === "string" &&
  failure.message.trim().length > 0
    ? failure.message
    : m(msg("That machine did not answer."));

async function run<W, A, E>(
  command: AtomCommand<W, A, E>,
  value: W,
): Promise<
  { readonly ok: true; readonly value: A } | { readonly ok: false; readonly message: string }
> {
  const result = await runAtomCommand(appAtomRegistry, command, value, { reportFailure: false });
  return result._tag === "Success"
    ? { ok: true, value: result.value }
    : {
        ok: false,
        message: failureText(squashAtomCommandFailure(result), await getMessages()),
      };
}

async function refreshModStatus(environmentId: EnvironmentId): Promise<ModsStatusResult | null> {
  const status = await run(serverEnvironment.modsStatus, { environmentId, input: {} });
  if (!status.ok) return null;
  setEntry(modStatusesAtom, environmentId, status.value);
  return status.value;
}

const capabilitiesOf = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(environmentPresentations.presentationsAtom).get(environmentId)?.serverConfig
    ?.environment.capabilities;

const isConnected = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(environmentPresentations.presentationsAtom).get(environmentId)?.connection
    .phase === "connected";

/** True for a machine that can take a copy of a build: connected, and new enough to. */
function takesModBuilds(environmentId: EnvironmentId): boolean {
  return capabilitiesOf(environmentId)?.modBuildTransfer === true;
}

/** True for a machine that can delete a mod, and tells this app when its mods change. */
function deletesMods(environmentId: EnvironmentId): boolean {
  return capabilitiesOf(environmentId)?.modDelete === true;
}

/** True when this app may delete mods on each of `environmentIds`, one per line. */
export const modsDeletableAtom = Atom.family((environmentIds: string) =>
  Atom.make((get) => {
    const ids = environmentIds
      .split("\n")
      .filter((id) => id !== "")
      .map((id) => EnvironmentId.make(id));
    const presentations = get(environmentPresentations.presentationsAtom);
    return (
      ids.length > 0 &&
      ids.every(
        (id) =>
          presentations.get(id)?.serverConfig?.environment.capabilities.modDelete === true &&
          get(serverEnvironment.modsDelete.permissionAtom(id)),
      )
    );
  }).pipe(Atom.withLabel(`web-mods:deletable:${environmentIds}`)),
);

/** Deletes each mod on its machine. Each machine sends its new status once it is done. */
export async function deleteMods(
  targets: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: string }>,
): Promise<void> {
  await Promise.all(
    targets.map(({ environmentId, id }) =>
      runAtomCommand(appAtomRegistry, serverEnvironment.modsDelete, {
        environmentId,
        input: { id },
      }),
    ),
  );
}

/**
 * Copies the build `source` has applied to `target`. Resolves with what to tell the user when it
 * could not, and with `null` once that machine has the build.
 */
async function copyBuild(source: EnvironmentId, target: EnvironmentId): Promise<string | null> {
  const m = await getMessages();
  try {
    const [from, to] = await Promise.all([refreshModStatus(source), refreshModStatus(target)]);
    const sourceUrl = readPreparedConnection(source)?.httpBaseUrl;
    const targetUrl = readPreparedConnection(target)?.httpBaseUrl;
    if (from === null || to === null || sourceUrl === undefined || targetUrl === undefined) {
      return m(msg("That machine is not connected right now."));
    }
    if (from.build === null) return m(msg("There is no applied mod to copy."));
    if (to.build?.buildId === from.build.buildId) return null;
    if (to.serverVersion !== from.serverVersion) {
      return m(
        msg`It runs T3 Code ${{ version: to.serverVersion }}. Update it to ${{ wanted: from.serverVersion }} first.`,
      );
    }

    const offer = await run(serverEnvironment.modsOfferBuild, {
      environmentId: target,
      input: { clientFiles: from.build.clientFiles },
    });
    if (!offer.ok) return offer.message;
    const pack = await run(serverEnvironment.modsPackBuild, {
      environmentId: source,
      input: { buildId: from.build.buildId, clientFiles: offer.value.missingClientFiles },
    });
    if (!pack.ok) return pack.message;
    const downloadUrl = resolveAssetUrl(sourceUrl, pack.value.downloadUrl);
    const uploadUrl = resolveAssetUrl(targetUrl, offer.value.uploadUrl);
    if (downloadUrl === null || uploadUrl === null) return m(msg("That machine did not answer."));

    const downloaded = await fetch(downloadUrl);
    if (!downloaded.ok)
      return m(msg("Could not download the mod from the machine it was made on."));
    const uploaded = await fetch(uploadUrl, { method: "POST", body: await downloaded.blob() });
    const answer = await uploaded.text();
    if (!uploaded.ok || Option.isNone(decodeInstallResult(answer))) {
      return answer.trim().length > 0 && answer.length < 300
        ? answer
        : m(msg("That machine could not take the mod."));
    }
    await refreshModStatus(target);
    return null;
  } catch {
    return m(msg("That machine did not answer."));
  }
}

const RESTART_POLL_MS = 1_500;
const RESTART_WAIT_MS = 120_000;
// A machine that was already restarting by itself drops the request; it is back well within this.
const RESTART_UNCONFIRMED_WAIT_MS = 30_000;
const SETTLE_POLL_MS = 5_000;

/**
 * Asks a machine's T3 Code to restart and waits for it to come back on the applied build.
 * Resolves with what to tell the user on failure.
 */
async function restartServer(environmentId: EnvironmentId): Promise<string | null> {
  const restarted = await run(serverEnvironment.modsRestart, { environmentId, input: {} });
  const deadline = Date.now() + (restarted.ok ? RESTART_WAIT_MS : RESTART_UNCONFIRMED_WAIT_MS);
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
    // No answer while it is down, and the old answer until the connection is new.
    if ((await refreshModStatus(environmentId))?.restartPending === false) return null;
  }
  return restarted.ok
    ? (await getMessages())(msg("It did not come back yet. Check that machine."))
    : restarted.message;
}

/**
 * Brings the build `source` has applied to each of `targets`: copies it to the ones that lack it,
 * then restarts every one that must restart to switch to it. What it is doing and where it
 * stopped shows in the two atoms above.
 */
export async function rollOutMod(input: {
  readonly source: EnvironmentId;
  readonly targets: ReadonlyArray<EnvironmentId>;
}): Promise<void> {
  for (const target of input.targets) {
    setEntry(modMachineFailuresAtom, target, null);
    if (target !== input.source) setEntry(modMachineStepsAtom, target, "copying");
  }
  await refreshModStatus(input.source);
  const waitsToRestart = (target: EnvironmentId) =>
    appAtomRegistry.get(modStatusesAtom).get(target)?.restartPending === true ? "waiting" : null;
  const ready = (
    await Promise.all(
      input.targets.map(async (target) => {
        if (target === input.source) setEntry(modMachineStepsAtom, target, waitsToRestart(target));
        const failed = target === input.source ? null : await copyBuild(input.source, target);
        setEntry(modMachineFailuresAtom, target, failed);
        setEntry(modMachineStepsAtom, target, failed === null ? waitsToRestart(target) : null);
        return failed === null ? [target] : [];
      }),
    )
  ).flat();

  await restartModMachines(ready);
}

/** Restarts each of `targets` that must restart to run the mods applied there. */
export async function restartModMachines(targets: ReadonlyArray<EnvironmentId>): Promise<void> {
  const servesThisPage = appAtomRegistry.get(localEnvironmentIdAtom);
  const restart = async (target: EnvironmentId) => {
    // A machine with nothing running restarts by itself, and may have done so by now.
    const status =
      (await refreshModStatus(target)) ?? appAtomRegistry.get(modStatusesAtom).get(target);
    if (status?.restartPending === true && status.canRestart) {
      setEntry(modMachineStepsAtom, target, "restarting");
      setEntry(modMachineFailuresAtom, target, await restartServer(target));
    }
    setEntry(modMachineStepsAtom, target, null);
  };
  // The machine that serves this page goes last: the reload that shows the mods ends this work.
  await Promise.all(targets.filter((target) => target !== servesThisPage).map(restart));
  if (servesThisPage !== null && targets.includes(servesThisPage)) {
    // Until it restarts it serves its plain interface, which is not one to reload for.
    if ((await refreshModStatus(servesThisPage))?.restartPending === true) {
      void reloadAfterRestart(RESTART_WAIT_MS);
    }
    await restart(servesThisPage);
    // For a mod that needed no restart, and for a restart too quick to be seen.
    void reloadWhenInterfaceChanges(0);
  }
}

type ModRef = NonNullable<ModsStatusResult["build"]>["mods"][number];

// The same change, or the one an agent repaired it from: a paused machine still names the old one.
const holds = (mods: ReadonlyArray<ModRef>, mod: ModRef) =>
  mods.some(
    (other) =>
      other.id === mod.id &&
      mod.patchSha256 !== undefined &&
      (other.patchSha256 === mod.patchSha256 || other.repairedFromSha256 === mod.patchSha256),
  );

const CATCH_UP_RETRY_MS = 30_000;
const CATCH_UP_TRIES = 5;
// A copy that failed is sent again a few times, spaced out: the other machine may be restarting.
const caughtUp = new Map<string, { readonly tries: number; readonly at: number }>();

/**
 * After an update a machine that lacks some of its mods gets the build of a machine that has
 * them: one that cannot rebuild its mods itself, or one whose mods were repaired on the other
 * machine. Each of its mods is in that build, or was left out of it as one that no longer fits.
 * It restarts itself into the build once nothing runs there.
 */
async function catchUp(target: EnvironmentId): Promise<void> {
  const status = appAtomRegistry.get(modStatusesAtom).get(target);
  if (status === undefined || !isConnected(target)) return;
  const paused = status.paused;
  if (paused?.rebuilding === true) return;
  if (appAtomRegistry.get(excludedModMachinesAtom).includes(target)) return;
  const own = status.build?.mods ?? [];
  const lacks = paused?.mods ?? status.needsRepair ?? [];
  const source = [...appAtomRegistry.get(modStatusesAtom)].find(
    ([environmentId, other]) =>
      environmentId !== target &&
      other.serverVersion === status.serverVersion &&
      other.build !== null &&
      other.build.buildId !== status.build?.buildId &&
      own.every((mod) => holds(other.build?.mods ?? [], mod)) &&
      lacks.every(
        (mod) => holds(other.build?.mods ?? [], mod) || holds(other.needsRepair ?? [], mod),
      ) &&
      // A machine that runs its mods takes another build only for a mod that build brings back.
      (paused !== undefined || lacks.some((mod) => holds(other.build?.mods ?? [], mod))),
  );
  const buildId = source?.[1].build?.buildId;
  if (source === undefined || buildId === undefined) return;
  // A rollout or an earlier copy is still at work there.
  if (appAtomRegistry.get(modMachineStepsAtom).has(target)) return;
  const key = `${target}:${buildId}`;
  const tried = caughtUp.get(key) ?? { tries: 0, at: 0 };
  if (tried.tries >= CATCH_UP_TRIES || Date.now() - tried.at < CATCH_UP_RETRY_MS) return;
  caughtUp.set(key, { tries: tried.tries + 1, at: Date.now() });
  setEntry(modMachineStepsAtom, target, "copying");
  const failure = await copyBuild(source[0], target);
  setEntry(modMachineFailuresAtom, target, failure);
  setEntry(modMachineStepsAtom, target, null);
  // Nothing asks a machine that runs its mods again, so nothing else would try once more.
  if (failure !== null) setTimeout(() => void catchUp(target), CATCH_UP_RETRY_MS);
}

// One request per machine, build and version; the machine ignores a repeat anyway.
const builtAhead = new Set<string>();

/**
 * Once this app is offered an update, every machine running the user's mods starts building them
 * for that version, so its first start on the update already has them. A machine that cannot
 * build does nothing, and gets its copy after the update as before.
 */
function buildModsAheadOfUpdate(): void {
  const version = AsyncResult.getOrElse(
    appAtomRegistry.get(desktopUpdateStateAtom),
    () => null,
  )?.availableVersion;
  if (version === null || version === undefined) return;
  for (const [environmentId, status] of appAtomRegistry.get(modStatusesAtom)) {
    if (status.build === null || status.serverVersion === version) continue;
    const key = `${environmentId}:${status.build.buildId}:${version}`;
    if (builtAhead.has(key)) continue;
    builtAhead.add(key);
    void run(serverEnvironment.modsPrepareForUpdate, { environmentId, input: { version } }).then(
      (asked) => {
        // It was restarting or unreachable: its next answer about its mods asks again.
        if (!asked.ok) builtAhead.delete(key);
      },
    );
  }
}

export type ModsAhead = NonNullable<ModsStatusResult["ahead"]>;

/**
 * Machines that built the user's mods ahead of the update to `version`, with what they found.
 * Mods are repaired once: `repairedOn` names the machine that holds every mod this one does,
 * whose build this one takes after the update. Null on a machine that repairs its own.
 */
export function modsAheadOf(
  statuses: ReadonlyMap<EnvironmentId, ModsStatusResult>,
  version: string | null,
  excluded: ReadonlyArray<string>,
) {
  const machines = [...statuses].flatMap(([environmentId, status]) =>
    version !== null && status.ahead?.version === version
      ? [{ environmentId, ahead: status.ahead, applied: status.build?.mods ?? [] }]
      : [],
  );
  // The machine with the most mods repairs them, the first of those that hold the same.
  const repairers = machines
    .filter(({ ahead }) => ahead.state !== "failed")
    .toSorted((left, right) => right.applied.length - left.applied.length);
  return machines.map((machine) => {
    const repairer = repairers.find((other) =>
      machine.applied.every((mod) => holds(other.applied, mod)),
    );
    const takesItsBuild =
      repairer !== undefined &&
      repairer.environmentId !== machine.environmentId &&
      !excluded.includes(machine.environmentId);
    return { ...machine, repairedOn: takesItsBuild ? repairer.environmentId : null };
  });
}

const repairing = (mod: ModsAhead["unfit"][number]) =>
  mod.repair !== undefined && mod.repair.state !== "failed";

/** Mods an agent still has to be started on before the update. */
export const unrepairedMods = (machines: ReturnType<typeof modsAheadOf>) =>
  machines.flatMap(({ environmentId, ahead, repairedOn }) =>
    ahead.state === "ready" && repairedOn === null
      ? ahead.unfit.filter((mod) => mod.repair === undefined).map((mod) => ({ environmentId, mod }))
      : [],
  );

/** Nothing to wait for: every machine is done building, and no repair is under way. */
export const modsAheadSettled = (machines: ReturnType<typeof modsAheadOf>) =>
  machines.every(({ ahead }) => ahead.state !== "checking" && !ahead.unfit.some(repairing));

/**
 * Starts an agent on each mod that does not fit `version`, on the one machine that repairs it,
 * then resolves once every machine is done: its mods built for that version, repaired or left out. Resolves early when `signal`
 * aborts. Returns why a machine could not start its repairs.
 */
export function readyModsForUpdate(
  version: string,
  signal: AbortSignal,
): Promise<ReadonlyArray<string>> {
  const asked = new Set<EnvironmentId>();
  const pending = new Set<EnvironmentId>();
  const failures: Array<string> = [];
  return new Promise((resolve) => {
    let stop = () => {};
    let done = false;
    const finish = () => {
      done = true;
      stop();
      resolve(failures);
    };
    const check = () => {
      if (done) return;
      const machines = modsAheadOf(
        appAtomRegistry.get(modStatusesAtom),
        version,
        appAtomRegistry.get(excludedModMachinesAtom),
      );
      for (const environmentId of new Set(
        unrepairedMods(machines).map((entry) => entry.environmentId),
      )) {
        if (asked.has(environmentId)) continue;
        asked.add(environmentId);
        pending.add(environmentId);
        void run(serverEnvironment.modsRepairForUpdate, { environmentId, input: { version } })
          .then(async (started) => {
            if (!started.ok) failures.push(started.message);
            // Its answer says the repairs started; this sees them before deciding it is done.
            await refreshModStatus(environmentId);
          })
          .finally(() => {
            pending.delete(environmentId);
            check();
          });
      }
      if (pending.size === 0 && modsAheadSettled(machines)) finish();
    };
    if (signal.aborted) return resolve(failures);
    signal.addEventListener("abort", finish, { once: true });
    stop = appAtomRegistry.subscribe(modStatusesAtom, check);
    check();
  });
}

/** True while a machine still has something to do before it runs the user's mods. */
const unsettled = (status: ModsStatusResult) =>
  status.paused !== undefined || status.restartPending;

/**
 * Asks each machine what it has applied once it is connected, and again after it reconnects.
 * One that is not settled yet, as after an update, is asked again until it is. A machine that
 * tells this app when its mods change, as when an agent deletes one, is followed as well.
 */
export function startModSync(): void {
  const asked = new Map<EnvironmentId, ReturnType<typeof setTimeout> | null>();
  const followed = new Map<EnvironmentId, () => void>();
  const forget = (environmentId: EnvironmentId) => {
    clearTimeout(asked.get(environmentId) ?? undefined);
    asked.delete(environmentId);
    followed.get(environmentId)?.();
    followed.delete(environmentId);
  };
  const settle = (environmentId: EnvironmentId, status: ModsStatusResult) => {
    // Its interface changes without this page asking when it rebuilds or restarts by itself.
    if (environmentId === appAtomRegistry.get(localEnvironmentIdAtom)) {
      void reloadWhenInterfaceChanges(0);
    }
    // This answer may show the build another machine waits for, as well as what this one lacks.
    for (const target of appAtomRegistry.get(modStatusesAtom).keys()) void catchUp(target);
    // A check already scheduled asks again by itself.
    if (!unsettled(status) || asked.get(environmentId)) return;
    asked.set(
      environmentId,
      setTimeout(() => ask(environmentId), SETTLE_POLL_MS),
    );
  };
  const ask = (environmentId: EnvironmentId) => {
    asked.set(environmentId, null);
    void refreshModStatus(environmentId).then((status) => {
      if (!asked.has(environmentId)) return;
      // Not connected far enough yet: the next change to the list asks again.
      if (status === null) return forget(environmentId);
      settle(environmentId, status);
    });
  };
  const follow = (environmentId: EnvironmentId) =>
    appAtomRegistry.subscribe(
      serverEnvironment.modsStatusChanges({ environmentId, input: {} }),
      (result) => {
        if (!AsyncResult.isSuccess(result) || !asked.has(environmentId)) return;
        setEntry(modStatusesAtom, environmentId, result.value);
        settle(environmentId, result.value);
      },
    );
  appAtomRegistry.subscribe(
    environmentPresentations.presentationsAtom,
    (presentations) => {
      for (const [environmentId, presentation] of presentations) {
        if (presentation.connection.phase !== "connected") {
          forget(environmentId);
          continue;
        }
        if (asked.has(environmentId) || !takesModBuilds(environmentId)) continue;
        if (readPreparedConnection(environmentId) === null) continue;
        ask(environmentId);
        if (deletesMods(environmentId)) followed.set(environmentId, follow(environmentId));
      }
    },
    { immediate: true },
  );
  appAtomRegistry.subscribe(desktopUpdateStateAtom, buildModsAheadOfUpdate, { immediate: true });
  appAtomRegistry.subscribe(modStatusesAtom, buildModsAheadOfUpdate);
}
