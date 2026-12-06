import { PermissionContinueButton } from "../permissions/PermissionChecklist";
import {
  isModifierPairShortcut,
  type DesktopSnapShotSetupAction,
  type DesktopSnapShotState,
} from "@t3tools/contracts";
import { useState } from "react";
import type { ReactNode } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogDescription } from "../ui/dialog";
import { WizardSteps, WizardPopup, WizardHeader, WizardPanel, WizardFooter } from "../ui/wizard";
import {
  captureSetupAccessReady,
  captureSetupInitialStep,
  captureSetupShortcutReady,
  type CaptureSetupStep,
} from "./SnapShotSetupDialog.logic";
import { msg, T, useGT, useMessages } from "gt-react";

const SETUP_STEPS = [
  { id: "access", label: msg({ context: "setup step: capture permissions" })`Access` },
  { id: "shortcut", label: msg({ context: "setup step: keyboard shortcut" })`Shortcut` },
] as const;

export function SnapShotSetupDialog({
  state,
  initialStep,
  wasEnabled,
  busy: actionBusy,
  error,
  shortcutInput,
  shortcutStatus,
  shortcutChanged,
  canSaveShortcut,
  onSaveShortcut,
  onEnable,
  onAction,
  onClose,
  onLeaveStep,
}: {
  state: DesktopSnapShotState;
  initialStep: CaptureSetupStep;
  wasEnabled: boolean;
  busy: boolean;
  error: string | null;
  shortcutInput: ReactNode;
  shortcutStatus: string | null | undefined;
  shortcutChanged: boolean;
  canSaveShortcut: boolean;
  onSaveShortcut: () => Promise<boolean>;
  onEnable: () => Promise<boolean>;
  onAction: (action: DesktopSnapShotSetupAction) => Promise<void>;
  onClose: (completed: boolean) => Promise<void>;
  onLeaveStep: () => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const [step, setStep] = useState(() => captureSetupInitialStep(state, initialStep));
  const busy = actionBusy;
  const accessReady = captureSetupAccessReady(state);
  const shortcutReady = captureSetupShortcutReady(state, shortcutChanged);
  const changeStep = (next: CaptureSetupStep) => {
    onLeaveStep();
    setStep(next);
  };
  const accessCopy = state.message
    ? {
        title: gt`Let's try that again`,
        description: gt`Couldn't check snapshots. Try again to continue.`,
      }
    : {
        title: gt`Allow snapshots`,
        description: gt`Allow access when prompted to start capturing windows.`,
      };
  const title = step === "access" ? accessCopy.title : gt`Choose your shortcut`;
  const description =
    step === "access"
      ? accessCopy.description
      : gt`Use both Shift keys, or record a different shortcut.`;
  const stepIndex = SETUP_STEPS.findIndex(({ id }) => id === step);
  const details = [
    ...new Set(
      [error, ...(step === "access" ? [state.message] : [])].filter((detail) => detail !== null),
    ),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) void onClose(false);
      }}
    >
      <WizardPopup showCloseButton={!busy}>
        <WizardHeader title={gt`Set up snapshots`}>
          <WizardSteps
            steps={SETUP_STEPS.map((item) => messages(item.label))}
            currentStep={stepIndex}
            isStepDisabled={(index) => busy || index > stepIndex}
            onStepChange={(index) => {
              const next = SETUP_STEPS[index];
              if (next && next.id !== step) changeStep(next.id);
            }}
          />
        </WizardHeader>
        <WizardPanel>
          <div className="space-y-4 text-sm">
            <div className="space-y-2" aria-live="polite">
              <h3 className="flex items-center gap-2 font-medium">{title}</h3>
              <DialogDescription>{description}</DialogDescription>
            </div>
            {step === "access" ? null : (
              <div className="space-y-3">
                {shortcutInput}
                {shortcutStatus ? (
                  <p className="text-xs text-muted-foreground" role="status">
                    {shortcutStatus}
                  </p>
                ) : null}
                {!shortcutChanged &&
                !state.shortcutRegistered &&
                !state.shortcutPending &&
                state.shortcutCanRetry !== false &&
                !isModifierPairShortcut(state.shortcut) ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void onAction("retry-shortcut")}
                  >
                    <T>Try again</T>
                  </Button>
                ) : null}
              </div>
            )}
            {step === "shortcut" && !accessReady ? (
              <p role="alert" className="text-destructive">
                <T>Capture needs attention. Go back to check access.</T>
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive">
                <T>Couldn't finish this step. Try again or check Advanced for help.</T>
              </p>
            ) : null}
            {details.length > 0 ? (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  <T>Advanced</T>
                </summary>
                <div className="mt-3 space-y-3">
                  {details.map((detail) => (
                    <p key={detail} className="break-words">
                      {detail}
                    </p>
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        </WizardPanel>
        <WizardFooter>
          {step !== "access" ? (
            <Button variant="ghost" disabled={busy} onClick={() => changeStep("access")}>
              <T>Back</T>
            </Button>
          ) : null}
          <Button variant="ghost" disabled={busy} onClick={() => void onClose(false)}>
            {wasEnabled ? gt`Close` : gt`Finish later`}
          </Button>
          {step === "access" ? (
            <PermissionContinueButton
              ready
              busy={busy}
              onClick={async () => {
                if (await onEnable()) changeStep("shortcut");
              }}
            >
              {busy ? gt`Working…` : gt`Allow capture`}
            </PermissionContinueButton>
          ) : (
            <Button
              disabled={
                busy || !accessReady || (shortcutChanged ? !canSaveShortcut : !shortcutReady)
              }
              onClick={async () => {
                if (!shortcutChanged || (await onSaveShortcut())) await onClose(true);
              }}
            >
              {busy ? gt`Saving…` : shortcutChanged ? gt`Save and finish` : gt`Done`}
            </Button>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
