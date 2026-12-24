import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Spinner } from "../ui/spinner";
import { type UpdateModsMachine, type UpdateModState, updateModRows } from "./updateMods.logic";

const STATES: Record<
  UpdateModState,
  { readonly label: string; readonly look: "busy" | "done" | "muted" | "warning" }
> = {
  checking: { label: msg("Checking…"), look: "busy" },
  fits: { label: msg("Ready"), look: "done" },
  unfit: { label: msg("Needs a fix"), look: "warning" },
  preparing: { label: msg("Getting ready for an agent…"), look: "busy" },
  running: { label: msg("An agent is fixing it"), look: "busy" },
  passed: { label: msg("Fixed, building…"), look: "busy" },
  failed: { label: msg("Could not fix, stays off"), look: "warning" },
  unbuilt: { label: msg("Comes back after the update"), look: "muted" },
};

/**
 * What an update does to the user's mods: each machine checks them against the new version,
 * and an agent repairs the ones that no longer fit before the update goes ahead.
 */
export function UpdateModsSection({
  machines,
  onOpenThread,
}: {
  readonly machines: ReadonlyArray<UpdateModsMachine>;
  /** The thread opens behind this dialog, which closes; the update still waits for it. */
  readonly onOpenThread: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const rows = updateModRows(machines);
  const named = machines.length > 1;
  const needsFix = rows.some((row) => row.state === "unfit");
  if (rows.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <div
        role="table"
        aria-label={gt`Your mods`}
        className={cn(
          "grid gap-x-4 text-sm",
          named
            ? "grid-cols-[minmax(6rem,1fr)_minmax(3rem,max-content)_fit-content(60%)]"
            : "grid-cols-[minmax(6rem,1fr)_fit-content(60%)]",
        )}
      >
        <div
          role="row"
          className="col-span-full grid grid-cols-subgrid border-b pb-1.5 text-muted-foreground text-xs"
        >
          <span role="columnheader">
            <T>Mod</T>
          </span>
          {named ? (
            <span role="columnheader">
              <T>Machine</T>
            </span>
          ) : null}
          <span role="columnheader">
            <T>In this update</T>
          </span>
        </div>
        {rows.map((row, index) => {
          const { label, look } = STATES[row.state];
          const startsMod = rows[index - 1]?.modId !== row.modId;
          return (
            <div
              key={`${row.environmentId}:${row.modId}`}
              role="row"
              className={cn(
                "col-span-full grid grid-cols-subgrid py-1.5",
                startsMod && index > 0 && "border-t border-border/50",
              )}
            >
              <span role="cell" className="min-w-0 wrap-anywhere">
                <span className={startsMod ? undefined : "sr-only"}>{row.title}</span>
              </span>
              {named ? (
                <span role="cell" className="max-w-32 min-w-0 text-muted-foreground">
                  <span className="sr-only">{row.machine}</span>
                  <MiddleTruncate value={row.machine} aria-hidden />
                </span>
              ) : null}
              <span
                role="cell"
                className={cn(
                  "flex flex-wrap items-center gap-x-1.5 self-start",
                  look === "warning" ? "text-warning" : "text-muted-foreground",
                )}
              >
                <span className="flex items-center gap-1.5">
                  {look === "busy" ? <Spinner size="sm" tone="muted" className="shrink-0" /> : null}
                  {look === "done" ? <CheckIcon className="size-3.5 shrink-0" aria-hidden /> : null}
                  {m(label)}
                </span>
                {row.threadId === null ? null : (
                  <Link
                    to="/$environmentId/$threadId"
                    params={buildThreadRouteParams(
                      scopeThreadRef(row.environmentId, ThreadId.make(row.threadId)),
                    )}
                    onClick={onOpenThread}
                    className="whitespace-nowrap text-foreground underline decoration-muted-foreground/60 underline-offset-3 hover:decoration-current"
                  >
                    {gt`Open thread`}
                  </Link>
                )}
              </span>
            </div>
          );
        })}
      </div>
      {needsFix ? (
        <p className="text-muted-foreground text-xs">
          <T>An agent fixes the ones that need it with your default model before the update.</T>
        </p>
      ) : null}
    </div>
  );
}
