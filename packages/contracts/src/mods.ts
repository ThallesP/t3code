import * as Schema from "effect/Schema";

const ModName = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** Names the change itself: two machines hold the same mod when this is the same. */
  patchSha256: Schema.optionalKey(Schema.String),
  /** The change an agent repaired this one from for an update: the same mod as one with that hash. */
  repairedFromSha256: Schema.optionalKey(Schema.String),
});

/** The build of the user's mods a machine has applied. */
export const ModBuildStatus = Schema.Struct({
  buildId: Schema.String,
  baseVersion: Schema.String,
  artifactSha256: Schema.String,
  /** True when the build changes the server, so it only runs after a restart. */
  restartRequired: Schema.Boolean,
  /** The build's interface files, for another machine to say which it lacks. */
  clientFiles: Schema.Array(Schema.String),
  mods: Schema.Array(ModName),
});
export type ModBuildStatus = typeof ModBuildStatus.Type;

export const ModsStatusResult = Schema.Struct({
  serverVersion: Schema.String,
  build: Schema.NullOr(ModBuildStatus),
  /** The applied build is not what this server runs yet. */
  restartPending: Schema.Boolean,
  /** This server can restart itself when asked. */
  canRestart: Schema.Boolean,
  /** Approved mods an update left out of what runs. Absent when there are none. */
  paused: Schema.optionalKey(
    Schema.Struct({
      mods: Schema.Array(ModName),
      /** This machine is building them again itself. Otherwise it waits for a copy. */
      rebuilding: Schema.Boolean,
      /** Why its own build of them failed. */
      failure: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Mods an update turned off because they no longer fit this version. */
  needsRepair: Schema.optionalKey(Schema.Array(ModName)),
  /** What building the applied mods ahead of the update to `version` found. */
  ahead: Schema.optionalKey(
    Schema.Struct({
      version: Schema.String,
      state: Schema.Literals(["checking", "ready", "failed"]),
      /** Applied mods that do not fit `version`, and how an agent's repair of each is going. */
      unfit: Schema.Array(
        Schema.Struct({
          ...ModName.fields,
          repair: Schema.optionalKey(
            Schema.Struct({
              state: Schema.Literals(["preparing", "running", "passed", "failed"]),
              threadId: Schema.optionalKey(Schema.String),
              detail: Schema.optionalKey(Schema.String),
            }),
          ),
        }),
      ),
      failure: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Every saved mod, on or off. Absent on servers that cannot delete one. */
  saved: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...ModName.fields,
        enabled: Schema.Boolean,
        /** What the mod changes, in the user's words. */
        intent: Schema.String,
      }),
    ),
  ),
});
export type ModsStatusResult = typeof ModsStatusResult.Type;

/** Sent to a machine that builds its own mods, once an update to `version` is on offer. */
export const ModsPrepareForUpdateInput = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/)),
});
export type ModsPrepareForUpdateInput = typeof ModsPrepareForUpdateInput.Type;

/** Starts an agent, each in its own thread, on every applied mod that does not fit `version`. */
export const ModsRepairForUpdateInput = ModsPrepareForUpdateInput;
export type ModsRepairForUpdateInput = typeof ModsRepairForUpdateInput.Type;

/** Deletes one saved mod. A mod in the build that runs is refused until mods are rolled back. */
export const ModsDeleteInput = Schema.Struct({
  id: Schema.String,
});
export type ModsDeleteInput = typeof ModsDeleteInput.Type;

/** Sent to the machine that is to receive a build. */
export const ModsOfferBuildInput = Schema.Struct({
  clientFiles: Schema.Array(Schema.String),
});
export type ModsOfferBuildInput = typeof ModsOfferBuildInput.Type;

export const ModsOfferBuildResult = Schema.Struct({
  missingClientFiles: Schema.Array(Schema.String),
  /** Where to PUT the packed build. Signed, short-lived and relative to that machine's address. */
  uploadUrl: Schema.String,
});
export type ModsOfferBuildResult = typeof ModsOfferBuildResult.Type;

/** Sent to the machine the build was made on. */
export const ModsPackBuildInput = Schema.Struct({
  buildId: Schema.String,
  clientFiles: Schema.Array(Schema.String),
});
export type ModsPackBuildInput = typeof ModsPackBuildInput.Type;

export const ModsPackBuildResult = Schema.Struct({
  /** Where to GET the packed build. Signed, short-lived and relative to that machine's address. */
  downloadUrl: Schema.String,
});
export type ModsPackBuildResult = typeof ModsPackBuildResult.Type;

/** The body a machine answers an uploaded build with. */
export const ModBuildInstallResult = Schema.Struct({
  buildId: Schema.String,
  restartRequired: Schema.Boolean,
});
export type ModBuildInstallResult = typeof ModBuildInstallResult.Type;

export class ModsRequestError extends Schema.TaggedError<ModsRequestError>()("ModsRequestError", {
  message: Schema.String,
}) {}
