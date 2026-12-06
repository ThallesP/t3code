import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import type { ModsAhead } from "~/state/mods";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Spinner } from "../ui/spinner";

export interface UpdateModsMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly ahead: ModsAhead;
}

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
  const named = machines.length > 1;
  const rows = machines.flatMap(({ environmentId, label, ahead }) => {
    const on = (text: string) => (named ? `${label}: ${text}` : text);
    if (ahead.state === "checking") {
      return [
        <Row key={environmentId} busy>
          {on(gt`Checking your mods against this version…`)}
        </Row>,
      ];
    }
    return ahead.unfit.map((mod) => {
      const title = mod.title;
      const thread =
        mod.repair?.threadId === undefined ? null : (
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(
              scopeThreadRef(environmentId, ThreadId.make(mod.repair.threadId)),
            )}
            onClick={onOpenThread}
            className="ms-1 whitespace-nowrap text-foreground underline decoration-muted-foreground/60 underline-offset-3 hover:decoration-current"
          >
            {gt`Open thread`}
          </Link>
        );
      const key = `${environmentId}:${mod.id}`;
      switch (mod.repair?.state) {
        case undefined:
          return (
            <Row key={key} tone="warning">
              {on(
                gt`“${{ title }}” doesn't fit this version. An agent fixes it with your default model before the update.`,
              )}
            </Row>
          );
        case "preparing":
          return (
            <Row key={key} busy>
              {on(gt`Getting “${{ title }}” ready for an agent…`)}
            </Row>
          );
        case "running":
          return (
            <Row key={key} busy>
              {on(gt`An agent is fixing “${{ title }}”.`)}
              {thread}
            </Row>
          );
        case "passed":
          return (
            <Row key={key} busy>
              {on(gt`“${{ title }}” is fixed. Building it for this version…`)}
            </Row>
          );
        case "failed":
          return (
            <Row key={key} tone="warning">
              {on(gt`Could not fix “${{ title }}”. It stays off after the update.`)}
              {thread}
            </Row>
          );
      }
    });
  });
  if (rows.length === 0) return null;
  return <ul className="flex flex-col gap-1.5 text-sm">{rows}</ul>;
}

function Row({
  children,
  busy = false,
  tone = "muted",
}: {
  readonly children: ReactNode;
  readonly busy?: boolean;
  readonly tone?: "muted" | "warning";
}) {
  return (
    <li
      className={
        tone === "warning"
          ? "flex items-start gap-2 text-warning"
          : "flex items-start gap-2 text-muted-foreground"
      }
    >
      {busy ? <Spinner size="sm" tone="muted" className="mt-0.75 shrink-0" /> : null}
      <span className="min-w-0">{children}</span>
    </li>
  );
}
