import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { readLocalApi } from "../../localApi";
import { deleteMods } from "../../state/mods";

/** Deletes mods once the user confirms. `question` names what goes. */
export function useConfirmDeleteMods() {
  const gt = useGT();
  return async (
    question: string,
    mods: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: string }>,
  ) => {
    const confirmed = await readLocalApi()?.dialogs.confirm(
      [question, gt`Saved changes move to T3 Code’s mods-removed folder.`].join("\n"),
      { variant: "destructive" },
    );
    if (confirmed === true) await deleteMods(mods);
  };
}
