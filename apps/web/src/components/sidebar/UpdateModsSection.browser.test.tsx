import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { ModsAhead } from "~/state/mods";
import { UpdateEverythingDialog } from "./UpdateEverythingDialog";
import { UpdateModsSection } from "./UpdateModsSection";

const DEV = EnvironmentId.make("environment:dev");
const MAC = EnvironmentId.make("environment:mac");
const mod = { id: "keep-thread", title: "Keep thread where it is", patchSha256: "a" };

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
          }))}
          onOpenThread={() => {}}
        />
      }
      {...props}
    />,
  );
}

it("names the mod that does not fit and what fixes it before the update", async () => {
  await using _ = await show(
    [{ environmentId: DEV, ahead: { version: "0.1.15", state: "ready", unfit: [mod] } }],
    { confirmLabel: "Fix and update" },
  );
  await expect.element(page.getByText(/doesn't fit this version. An agent fixes it/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Fix and update" })).toBeEnabled();
});

it("shows each machine's progress while the update waits, and can start it anyway", async () => {
  const updateNow = vi.fn();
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
    { onUpdateNow: updateNow },
  );
  await expect
    .element(page.getByText(/^dev: An agent is fixing “Keep thread where it is”\./))
    .toBeVisible();
  await expect.element(page.getByRole("link", { name: "Open thread" })).toBeVisible();
  await expect
    .element(page.getByText("Mac: Checking your mods against this version…"))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: /Waiting for mods…/ })).toBeDisabled();

  // Unstyled, the dialog's inert backdrop covers its own buttons, so this clicks the element.
  (page.getByRole("button", { name: "Update now" }).element() as HTMLElement).click();
  expect(updateNow).toHaveBeenCalledOnce();
});
