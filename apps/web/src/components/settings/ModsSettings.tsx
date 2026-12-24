import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModsStatusResult } from "@t3tools/contracts/mods";
import { useGT } from "gt-react";
import { PuzzleIcon, Trash2Icon } from "lucide-react";

import { useEnvironments } from "../../state/environments";
import { modsDeletableAtom, modStatusesAtom } from "../../state/mods";
import { useConfirmDeleteMods } from "../mods/useConfirmDeleteMods";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { modRowState, type SavedMod } from "./ModsSettings.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function ModRow(props: {
  readonly environmentId: EnvironmentId;
  readonly status: ModsStatusResult;
  readonly mod: SavedMod;
}) {
  const gt = useGT();
  const confirmDeleteMods = useConfirmDeleteMods();
  const deletable = useAtomValue(modsDeletableAtom(props.environmentId));
  const { state, running } = modRowState(props.status, props.mod);
  const badge = {
    on: <Badge variant="success">{gt({ context: "mod state" })`On`}</Badge>,
    restart: <Badge variant="info">{gt`On after a restart`}</Badge>,
    paused: <Badge variant="secondary">{gt`Paused since the update`}</Badge>,
    repair: <Badge variant="warning">{gt`Needs repair`}</Badge>,
    off: <Badge variant="outline">{gt({ context: "mod state" })`Off`}</Badge>,
  }[state];

  return (
    <SettingsRow
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          {props.mod.title}
          {badge}
        </span>
      }
      description={props.mod.intent}
      status={
        running
          ? gt`To delete it, ask in a thread to turn your mods off first.`
          : state === "repair"
            ? gt`Ask in a thread to repair it, or delete it.`
            : undefined
      }
      control={
        deletable && !running ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                variant="destructive-outline"
                size="icon-sm"
                aria-label={gt`Delete ${{ title: props.mod.title }}`}
                onClick={() =>
                  void confirmDeleteMods(gt`Delete “${{ title: props.mod.title }}”?`, [
                    { environmentId: props.environmentId, id: props.mod.id },
                  ])
                }
              />
            }
            label={gt`Delete`}
          >
            <Trash2Icon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null
      }
    />
  );
}

/** The user's changes to T3 Code itself, on each machine this app is connected to. */
export function ModsSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const statuses = useAtomValue(modStatusesAtom);
  const { environments } = useEnvironments();
  const machines = environments.flatMap((environment) => {
    const status = statuses.get(environment.environmentId);
    return status?.saved === undefined || status.saved.length === 0
      ? []
      : [{ environmentId: environment.environmentId, label: environment.label, status }];
  });
  const mods = searchableSetting("mods");

  return (
    <SettingsPageContainer>
      {machines.length === 0 ? (
        <SettingsSection id={mods.id} title={mods.title}>
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                <PuzzleIcon className="size-3.5 text-muted-foreground" />
                {gt`No mods yet`}
              </span>
            }
            description={gt`Ask in any thread to change how T3 Code looks or works. Each change you apply shows up here.`}
          />
        </SettingsSection>
      ) : (
        machines.map(({ environmentId, label, status }, index) => (
          <SettingsSection
            key={environmentId}
            id={index === 0 ? mods.id : undefined}
            title={machines.length === 1 ? mods.title : label}
          >
            {status.saved?.map((mod) => (
              <ModRow key={mod.id} environmentId={environmentId} status={status} mod={mod} />
            ))}
          </SettingsSection>
        ))
      )}
    </SettingsPageContainer>
  );
}
