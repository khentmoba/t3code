import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const electron = vi.hoisted(() => ({
  showMessageBox: vi.fn(),
  fromWebContents: vi.fn(),
}));

vi.mock("electron", () => ({
  dialog: { showMessageBox: electron.showMessageBox },
  BrowserWindow: { fromWebContents: electron.fromWebContents },
  webContents: { fromFrame: () => undefined },
}));

import * as PreviewPasskeys from "./Passkeys.ts";

describe("PreviewPasskeys", () => {
  it.effect("leaves passkeys to Windows Hello: bridge disabled and guest attach is a no-op", () =>
    Effect.gen(function* () {
      const passkeys = yield* PreviewPasskeys.PreviewPasskeys;
      assert.isFalse(passkeys.bridgeEnabled);
      yield* passkeys.configure;
      const handle = vi.fn();
      const guest = { ipc: { handle } } as unknown as Electron.WebContents;
      const detach = passkeys.attachGuest(guest);
      assert.isFunction(detach);
      detach();
      assert.strictEqual(handle.mock.calls.length, 0);
    }).pipe(Effect.provide(PreviewPasskeys.layer)),
  );

  it.effect(
    "registers the account picker once per session and short-circuits a single account",
    () =>
      Effect.gen(function* () {
        const passkeys = yield* PreviewPasskeys.PreviewPasskeys;
        const on = vi.fn();
        const session = { on } as unknown as Electron.Session;
        passkeys.installSessionHandlers(session);
        passkeys.installSessionHandlers(session);
        assert.strictEqual(on.mock.calls.length, 1);
        const handler = on.mock.calls[0]?.[1] as (
          event: unknown,
          details: Electron.SelectWebauthnAccountDetails,
          callback: (credentialId?: string) => void,
        ) => void;
        const called = yield* Deferred.make<string | undefined>();
        const callback = vi.fn((credentialId?: string) => {
          Deferred.doneUnsafe(called, Effect.succeed(credentialId));
        });
        handler(
          {},
          {
            accounts: [{ credentialId: "cred-1", name: "user@example.com" }],
          } as Electron.SelectWebauthnAccountDetails,
          callback,
        );
        yield* Deferred.await(called);
        assert.deepStrictEqual(callback.mock.calls, [["cred-1"]]);
      }).pipe(Effect.provide(PreviewPasskeys.layer)),
  );
});
