import type { ClientSettingsPatch, DesktopSnapShotState, SnapShotSound } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import { captureSetupAccessReady } from "./SnapShotSetupDialog.logic";

export function snapShotStatus(
  state: DesktopSnapShotState | null,
  enabled: boolean,
  resolve: MessageResolver = m,
): string {
  if (!state) return resolve(msg("Checking snapshots…"));
  if (state.mode === "unavailable")
    return state.message ?? resolve(msg("Not supported on this platform."));
  if (!enabled) return resolve(msg("Turn this on to set up snapshots."));
  return snapShotSetupSummary(state, enabled, resolve);
}

export function snapShotSetupSummary(
  state: DesktopSnapShotState,
  enabled: boolean,
  resolve: MessageResolver = m,
): string {
  if (state.message) return resolve(msg("Capture needs attention"));
  if (!enabled) return resolve(msg("Enable capture to continue"));
  if (state.shortcutPending) return resolve(msg("Waiting for shortcut permission"));
  if (state.shortcutVerified) return resolve(msg("Ready to capture"));
  if (state.shortcutRegistered)
    return state.shortcutLabel ? resolve(msg("Ready to capture")) : resolve(msg("Shortcut saved"));
  return resolve(msg("Finish shortcut setup"));
}

export function snapShotShortcutStatus(
  state: DesktopSnapShotState | null,
  resolve: MessageResolver = m,
): string | null {
  if (!state) return null;
  if (state.shortcutPending)
    return resolve(msg("Approve the shortcut permission prompt to continue."));
  if (state.shortcutRegistered) return resolve(msg("Shortcut saved."));
  return state.shortcutMessage;
}

export function snapShotSetupButtonLabel(
  state: DesktopSnapShotState | null,
  resolve: MessageResolver = m,
): string {
  if (!state) return resolve(msg("Continue setup"));
  if (captureSetupAccessReady(state)) return resolve(msg("Manage capture"));
  return resolve(msg("Continue setup"));
}

export function snapShotSetupComplete(
  state: DesktopSnapShotState | null,
  _includeAccessibility: boolean,
): boolean {
  return Boolean(state?.windows);
}

export type SnapShotSoundSelection = SnapShotSound | "off";

export function snapShotFeedbackUnavailableMessage(
  _state: DesktopSnapShotState | null,
  _resolve: MessageResolver = m,
): string | undefined {
  return undefined;
}

export function snapShotDescription(
  _state: DesktopSnapShotState | null,
  resolve: MessageResolver = m,
): string {
  return resolve(msg("Capture a window and attach it to your current draft."));
}

export function snapShotAccessibilityUnavailableMessage(
  _state: DesktopSnapShotState | null,
  _resolve: MessageResolver = m,
): string | undefined {
  return undefined;
}

export function snapShotUnavailableMessage(
  hasBridge: boolean,
  resolve: MessageResolver = m,
): string | undefined {
  if (hasBridge) return undefined;
  return typeof window !== "undefined" && window.desktopBridge
    ? resolve(msg("Update the desktop app to use snapshots."))
    : resolve(msg("Only available in the desktop app."));
}

export function snapShotSoundPatch(sound: SnapShotSoundSelection): ClientSettingsPatch {
  return sound === "off"
    ? { snapShotPlaySound: false }
    : { snapShotPlaySound: true, snapShotSound: sound };
}

export function createRecordingRequestTracker() {
  let currentRequest: symbol | null = null;

  return {
    tryBegin() {
      if (currentRequest) return null;
      currentRequest = Symbol();
      return currentRequest;
    },
    clear() {
      currentRequest = null;
    },
    owns(request: symbol) {
      return currentRequest === request;
    },
  };
}
