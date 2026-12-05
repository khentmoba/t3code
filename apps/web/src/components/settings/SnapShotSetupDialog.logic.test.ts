import { DEFAULT_CLIENT_SETTINGS, type DesktopSnapShotState } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  captureSetupAccessReady,
  captureSetupBackend,
  captureSetupCheckMessage,
  captureSetupDesktopName,
  captureSetupInitialStep,
  captureSetupShortcutReady,
  captureSetupShouldDisableOnClose,
} from "./SnapShotSetupDialog.logic";

const windows: DesktopSnapShotState = {
  mode: "direct",
  windows: true,
  shortcut: DEFAULT_CLIENT_SETTINGS.snapShotShortcut,
  shortcutRegistered: true,
  shortcutMessage: "Requested",
  shortcutVerified: false,
  message: null,
};

it("treats Windows direct capture as the only backend", () => {
  expect(captureSetupBackend(windows)).toBe("direct");
  expect(captureSetupDesktopName(windows)).toBeUndefined();
  expect(captureSetupAccessReady(windows)).toBe(true);
  expect(captureSetupInitialStep(windows)).toBe("shortcut");
});

it("keeps setup on the access step while capture cannot be checked", () => {
  const state = { ...windows, message: "Desktop disconnected" };
  expect(captureSetupAccessReady(state)).toBe(false);
  expect(captureSetupInitialStep(state)).toBe("access");
  expect(captureSetupInitialStep(state, "shortcut")).toBe("access");
  expect(captureSetupShortcutReady(state, false)).toBe(false);
  expect(captureSetupCheckMessage(state)).toContain("Still unable to check access");
});

it("does not skip shortcut setup when no shortcut is registered yet", () => {
  expect(captureSetupInitialStep({ ...windows, shortcutRegistered: false })).toBe("access");
  expect(captureSetupInitialStep({ ...windows, shortcutRegistered: false }, "shortcut")).toBe(
    "shortcut",
  );
  expect(captureSetupAccessReady({ ...windows, mode: "unavailable" })).toBe(false);
  expect(captureSetupCheckMessage({ ...windows, mode: "unavailable" })).toContain(
    "Not ready yet. Finish the step above.",
  );
});

it("requires saving a changed chord before finishing setup", () => {
  expect(captureSetupShortcutReady(windows, true)).toBe(false);
  expect(captureSetupShortcutReady(windows, false)).toBe(true);
  expect(captureSetupShortcutReady({ ...windows, shortcutRegistered: false }, false)).toBe(false);
});

it("allows leaving setup while the shortcut prompt is pending but never after an explicit denial", () => {
  const pending = { ...windows, shortcutRegistered: false, shortcutPending: true };
  expect(captureSetupShortcutReady(pending, false)).toBe(true);
  expect(captureSetupShortcutReady(pending, true)).toBe(false);
  expect(captureSetupShortcutReady({ ...pending, shortcutPending: false }, false)).toBe(false);
});

it("blocks finishing if desktop access is lost during the wizard", () => {
  expect(
    captureSetupShortcutReady(
      {
        ...windows,
        shortcutVerified: true,
        message: "Desktop disconnected",
      },
      false,
    ),
  ).toBe(false);
  expect(captureSetupAccessReady({ ...windows, mode: "unavailable" })).toBe(false);
});

it.each([
  [false, false, true],
  [true, false, false],
] as const)(
  "closing setup (previously enabled=%s, completed=%s) disables only an unfinished first opt-in",
  (wasEnabled, completed, disable) => {
    expect(captureSetupShouldDisableOnClose(wasEnabled, completed)).toBe(disable);
  },
);
