import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ModsRepairForUpdateInput, ModsRequestError } from "@t3tools/contracts/mods";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ModService from "./ModService.ts";

// Long enough for an agent to rework a big change; the check decides either way.
const REPAIR_TIMEOUT_MS = 2 * 60 * 60_000;

export interface ModRepairState {
  readonly version: string;
  readonly state: "preparing" | "running" | "passed" | "failed";
  readonly threadId?: ThreadId;
  readonly detail?: string;
}

/**
 * Repairs the applied mods that do not fit the version an update is about to install: an agent
 * reworks each in a checkout of that version, in a thread the user can follow, and the mod's
 * pinned check decides whether its change is taken. A taken change needs no approval. One mod
 * at a time, in the order they stack, so each repair is written on the ones before it.
 */
export class ModRepair extends Context.Service<
  ModRepair,
  {
    readonly repairForUpdate: (
      input: ModsRepairForUpdateInput,
    ) => Effect.Effect<void, ModsRequestError>;
    /** The repairs started this run, by mod id. */
    readonly repairs: Effect.Effect<ReadonlyMap<string, ModRepairState>>;
    readonly changes: Stream.Stream<void>;
  }
>()("t3/mods/ModRepair") {}

const repairPrompt = (input: {
  readonly title: string;
  readonly intent: string;
  readonly version: string;
  readonly workspace: ModService.ModRepairWorkspace;
}) =>
  [
    `The user's T3 Code mod "${input.title}" no longer fits T3 Code ${input.version}, the update they are about to install. Repair it so it does the same thing on ${input.version}.`,
    "",
    "What the mod does, in the user's words:",
    input.intent.trim(),
    "",
    `Work only in ${input.workspace.workspaceDir}, a checkout of T3 Code ${input.version}. The mod's earlier change is applied there as far as it goes${input.workspace.conflicted ? ", with conflict markers where it no longer fits" : ""}. Make the smallest change that keeps the same behavior on the new code.`,
    "",
    `The mod's check is saved at ${input.workspace.verifyPath}. Do not edit it. It must pass: run \`${input.workspace.verifyCommand}\` from ${input.workspace.workspaceDir}.`,
    "",
    "Do not call t3_mod_start or t3_mod_propose, commit, or open a pull request. When the check passes, end your turn: T3 Code runs the check itself and updates with your change. If the mod cannot work on this version, say why and end your turn.",
  ].join("\n");

const make = Effect.gen(function* () {
  const modService = yield* ModService.ModService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Scope.Scope;
  const repairs = yield* Ref.make<ReadonlyMap<string, ModRepairState>>(new Map());
  const changed = yield* PubSub.sliding<void>(1);

  const setRepair = (id: string, state: ModRepairState | null) =>
    Ref.update(repairs, (current) => {
      const next = new Map(current);
      if (state === null) next.delete(id);
      else next.set(id, state);
      return next;
    }).pipe(Effect.andThen(PubSub.publish(changed, undefined)));

  const failed = (message: string) => new ModsRequestError({ message });

  const repairOne = Effect.fn("ModRepair.repairOne")(function* (input: {
    readonly mod: ModService.SavedModRecord;
    readonly version: string;
    readonly projectId: Parameters<typeof threads.waitForThread>[0]["projectId"];
    readonly modelSelection: ThreadLaunchService.ThreadLaunchInput["modelSelection"];
  }) {
    const id = input.mod.metadata.id;
    const workspace = yield* modService.startRepair({ id, version: input.version });
    const uuid = yield* random.uuidV4();
    const launched = yield* threadLaunch.launch({
      commandId: CommandId.make(`server:mod-repair:${uuid}`),
      projectId: input.projectId,
      title: `Repair mod: ${input.mod.metadata.title}`,
      titleRenamed: true,
      modelSelection: input.modelSelection,
      // Nobody watches this thread to approve each edit; the pinned check guards the result.
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      initialMessage: {
        messageId: MessageId.make(`server:mod-repair-message:${uuid}`),
        text: repairPrompt({
          title: input.mod.metadata.title,
          intent: input.mod.intent,
          version: input.version,
          workspace,
        }),
        attachments: [],
      },
      createdBy: "system",
      creationSource: "server",
    });
    yield* setRepair(id, {
      version: input.version,
      state: "running",
      threadId: launched.threadId,
    });
    yield* threads.waitForThread({
      projectId: input.projectId,
      threadId: launched.threadId,
      timeoutMs: REPAIR_TIMEOUT_MS,
      untilDelegatedWorkSettled: true,
    });
    const result = yield* modService.finishRepair({ id, version: input.version });
    yield* setRepair(id, {
      version: input.version,
      state: result.passed ? "passed" : "failed",
      threadId: launched.threadId,
      ...(result.passed ? {} : { detail: result.detail }),
    });
    return result.passed;
  });

  const repairForUpdate: ModRepair["Service"]["repairForUpdate"] = Effect.fn(
    "ModRepair.repairForUpdate",
  )(function* (input) {
    const { ahead } = yield* modService.status().pipe(Effect.mapError((e) => failed(e.message)));
    if (ahead?.version !== input.version || ahead.state !== "ready") return;
    const current = yield* Ref.get(repairs);
    const todo = ahead.unfit.filter((mod) => {
      const repair = current.get(mod.metadata.id);
      return repair?.version !== input.version || repair.state === "failed";
    });
    if (todo.length === 0) return;

    const { projectId } = yield* folders.ensureScratchProject.pipe(
      Effect.mapError((error) => failed(error.message)),
    );
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((error) => failed(error.message)),
    );
    const resolved = resolveProjectSettings(settings, projectId).settings;
    const modelSelection = resolveNewThreadModelSelection({
      defaultSelection: resolved.defaultModelSelection,
      fallbackSelection: resolved.fallbackModelSelection,
      providers: yield* providers.getProviders,
      settings: resolved,
      projectId,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    }).selection;
    if (modelSelection === null) {
      return yield* failed("Choose a default model in Settings, then try again.");
    }

    yield* Effect.forEach(
      todo,
      (mod) => setRepair(mod.metadata.id, { version: input.version, state: "preparing" }),
      { discard: true },
    );
    yield* Effect.forEach(todo, (mod) =>
      repairOne({ mod, version: input.version, projectId, modelSelection }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("mod repair failed", { id: mod.metadata.id, cause }).pipe(
            Effect.andThen(
              Ref.get(repairs).pipe(
                Effect.flatMap((now) =>
                  setRepair(mod.metadata.id, {
                    ...now.get(mod.metadata.id),
                    version: input.version,
                    state: "failed",
                    detail: "The repair stopped before its check could run.",
                  }),
                ),
              ),
            ),
            Effect.as(false),
          ),
        ),
      ),
    ).pipe(
      Effect.flatMap((passed) =>
        passed.some(Boolean)
          ? modService
              .prepareForUpdate({ version: input.version, again: true })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("mods were not built again after a repair", { cause }),
                ),
              )
          : Effect.void,
      ),
      // What the build found replaces what the repairs said.
      Effect.andThen(
        Effect.forEach(
          todo,
          (mod) =>
            Ref.get(repairs).pipe(
              Effect.flatMap((now) =>
                now.get(mod.metadata.id)?.state === "passed"
                  ? setRepair(mod.metadata.id, null)
                  : Effect.void,
              ),
            ),
          { discard: true },
        ),
      ),
      Effect.forkIn(scope),
    );
  });

  return ModRepair.of({
    repairForUpdate,
    repairs: Ref.get(repairs),
    changes: Stream.fromPubSub(changed),
  });
});

export const layer = Layer.effect(ModRepair, make);
