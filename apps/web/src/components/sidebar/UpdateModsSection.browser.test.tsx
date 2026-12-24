import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { ModsAhead } from "~/state/mods";
import { UpdateEverythingDialog } from "./UpdateEverythingDialog";
import { UpdateModsSection } from "./UpdateModsSection";

const DEV = EnvironmentId.make("environment:dev");
const MAC = EnvironmentId.make("environment:mac");
const mod = { id: "keep-thread", title: "Keep thread where it is", patchSha256: "a" };
const other = { id: "wide-chat", title: "Wide chat", patchSha256: "b" };

function show(
  machines: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly ahead: ModsAhead }>,
  props: Partial<Parameters<typeof UpdateEverythingDialog>[0]> = {},
) {
  return render(
    <UpdateEverythingDialog
      open
      onOpenChange={() => {}}
      version="0.1.15"
      providerCount={0}
      rows={[
        {
          environmentId: DEV,
          label: "dev",
          app: "desktop-app",
          providers: [],
          skipped: null,
        },
      ]}
      restarts={[]}
      onConfirm={() => {}}
      mods={
        <UpdateModsSection
          machines={machines.map((machine) => ({
            ...machine,
            label: machine.environmentId === DEV ? "dev" : "Mac",
            applied: [mod, other],
            repairedOn: null,
          }))}
          onOpenThread={() => {}}
        />
      }
      {...props}
    />,
  );
}

const rowOf = (name: RegExp) =>
  page.getByRole("table", { name: "Your mods" }).getByRole("row", { name });

it("lists each mod with what the update does to it, and what fixes the one that does not fit", async () => {
  await using _ = await show(
    [{ environmentId: DEV, ahead: { version: "0.1.15", state: "ready", unfit: [mod] } }],
    { confirmLabel: "Fix and update" },
  );
  await expect.element(rowOf(/Keep thread where it is.*Needs a fix/)).toBeVisible();
  await expect.element(rowOf(/Wide chat.*Ready/)).toBeVisible();
  await expect.element(page.getByText(/An agent fixes the ones that need it/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Fix and update" })).toBeEnabled();
});

it("shows each machine's progress while the update waits, and can start it or call it off", async () => {
  const updateNow = vi.fn();
  const cancelUpdate = vi.fn();
  await using _ = await show(
    [
      {
        environmentId: DEV,
        ahead: {
          version: "0.1.15",
          state: "ready",
          unfit: [{ ...mod, repair: { state: "running", threadId: "thread-1" } }],
        },
      },
      { environmentId: MAC, ahead: { version: "0.1.15", state: "checking", unfit: [] } },
    ],
    { onUpdateNow: updateNow, onCancelUpdate: cancelUpdate },
  );
  await expect
    .element(rowOf(/Keep thread where it is.*dev.*An agent is fixing it.*Open thread/))
    .toBeVisible();
  await expect.element(page.getByRole("link", { name: "Open thread" })).toBeVisible();
  await expect.element(rowOf(/Keep thread where it is.*Mac.*Checking…/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Keep waiting" })).toBeEnabled();

  // Unstyled, the dialog's inert backdrop covers its own buttons, so this clicks the element.
  (page.getByRole("button", { name: "Update now" }).element() as HTMLElement).click();
  expect(updateNow).toHaveBeenCalledOnce();
  (page.getByRole("button", { name: "Cancel update" }).element() as HTMLElement).click();
  expect(cancelUpdate).toHaveBeenCalledOnce();
});
