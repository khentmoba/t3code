import type { DesktopSnapShotState } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

export type CaptureSetupStep = "access" | "shortcut";

export function captureSetupBackend(_state: DesktopSnapShotState): "direct" {
  return "direct";
}

export function captureSetupDesktopName(_state: DesktopSnapShotState): string | undefined {
  return undefined;
}

export function captureSetupAccessReady(state: DesktopSnapShotState): boolean {
  return state.mode !== "unavailable" && !state.message;
}

export function captureSetupCheckMessage(
  state: DesktopSnapShotState,
  resolve: MessageResolver = m,
): string {
  if (state.message) {
    return resolve(msg("Still unable to check access. See Advanced for help."));
  }
  return captureSetupAccessReady(state)
    ? resolve(msg("Ready. Continue to choose your shortcut."))
    : resolve(msg("Not ready yet. Finish the step above."));
}

export function captureSetupShortcutReady(state: DesktopSnapShotState, unsaved: boolean): boolean {
  if (unsaved || !captureSetupAccessReady(state)) return false;
  return state.shortcutRegistered || Boolean(state.shortcutPending);
}

export function captureSetupInitialStep(
  state: DesktopSnapShotState,
  requested: CaptureSetupStep | "resume" = "resume",
): CaptureSetupStep {
  if (!captureSetupAccessReady(state)) return "access";
  if (requested === "resume") {
    return state.shortcutRegistered || state.shortcutPending ? "shortcut" : "access";
  }
  return requested;
}

export function captureSetupShouldDisableOnClose(wasEnabled: boolean, completed: boolean): boolean {
  return !wasEnabled && !completed;
}
