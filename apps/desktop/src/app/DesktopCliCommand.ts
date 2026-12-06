import type { DesktopCliCommandState } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-cli-command");

export class DesktopCliCommandError extends Schema.TaggedError<DesktopCliCommandError>()(
  "DesktopCliCommandError",
  { message: Schema.String },
) {}

const pathEntries = (value: string | undefined, separator: string) =>
  (value ?? "").split(separator).filter((entry) => entry.length > 0);

const sameWindowsPath = (left: string, right: string) =>
  left.replace(/[\\/]+$/, "").toLowerCase() === right.replace(/[\\/]+$/, "").toLowerCase();

// Preserve REG_EXPAND_SZ and %VAR% expansion; notify Explorer with WM_SETTINGCHANGE.
// Failed reads must exit nonzero to prevent replacing PATH wholesale.
const WINDOWS_USER_PATH_SCRIPT = `
$ErrorActionPreference = 'Stop'
if ($env:T3_SET -eq '1') {
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
  $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
  if ($key.GetValueNames() -contains 'Path' -and $key.GetValueKind('Path') -eq 'String') {
    $kind = [Microsoft.Win32.RegistryValueKind]::String
  }
  $key.SetValue('Path', $env:T3_PATH, $kind)
  Add-Type -Namespace T3 -Name Env -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);'
  $result = [System.UIntPtr]::Zero
  [void][T3.Env]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
} else {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
  $value = if ($key) { $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames') } else { '' }
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$value)))
}
`;

export class DesktopCliCommand extends Context.Service<
  DesktopCliCommand,
  {
    readonly state: Effect.Effect<DesktopCliCommandState>;
    readonly install: Effect.Effect<DesktopCliCommandState, DesktopCliCommandError>;
    readonly uninstall: Effect.Effect<DesktopCliCommandState, DesktopCliCommandError>;
    /** Adds the installed command's folder to PATH in the user's shell startup file. */
    readonly addToPath: Effect.Effect<DesktopCliCommandState, DesktopCliCommandError>;
    /** Installs the command on a fresh install's first launch; removing it in Settings sticks. */
    readonly installOnFirstLaunch: Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopCliCommand") {}

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Read the live env: shell discovery patches PATH after startup, and Windows variable
  // names are case-insensitive only on process.env, not on Config's copy of it.
  const env = yield* HostProcess.Environment;
  const path = environment.path;
  const launcher = DesktopCliShim.launcherPath(environment);
  const binDirectory = path.dirname(launcher);
  const ownedPathMarker = path.join(environment.stateDir, "cli-command-path-entry");
  // Written before PATH changes, so a retry can claim an entry whose record failed.
  const pendingPathMarker = path.join(environment.stateDir, "cli-command-path-entry-pending");
  const firstLaunchMarker = path.join(environment.stateDir, "cli-command-first-launch");

  const fail = (message: string) => new DesktopCliCommandError({ message });
  const exists = (target: string) => fs.exists(target).pipe(Effect.orElseSucceed(() => false));
  // Read before this launch writes either one: an app that ran before left its launcher or
  // settings. Its user may have removed t3 or chosen another, so only Settings installs there.
  const freshInstall =
    !(yield* exists(launcher)) && !(yield* exists(environment.desktopSettingsPath));
  const powershell = (overrides: Record<string, string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = env.SystemRoot ?? env.WINDIR;
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            root ? `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : "powershell.exe",
            ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_USER_PATH_SCRIPT],
            { stdin: "ignore", stderr: "ignore", env: overrides, extendEnv: true },
          ),
        );
        const [stdout, exitCode] = yield* Effect.all(
          [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
          { concurrency: "unbounded" },
        );
        if (exitCode !== 0) return yield* Effect.fail(`powershell exited with ${exitCode}`);
        return stdout;
      }),
    );
  // Explicit, so an inherited T3_SET=1 can never turn a read into a PATH write.
  const readUserPath = powershell({ T3_SET: "0" }).pipe(
    Effect.map((encoded) => Buffer.from(encoded.trim(), "base64").toString("utf8")),
    Effect.mapError(() => fail("Could not read your PATH, so it was left unchanged.")),
  );
  const writeUserPath = (value: string) =>
    powershell({ T3_SET: "1", T3_PATH: value }).pipe(
      Effect.asVoid,
      Effect.mapError(() => fail("Could not update your PATH.")),
    );

  const installedAt = Effect.gen(function* () {
    if (!(yield* exists(ownedPathMarker))) return Option.none<string>();
    const entries = pathEntries(yield* readUserPath, ";");
    return entries.some((entry) => sameWindowsPath(entry, binDirectory))
      ? Option.some(launcher)
      : Option.none<string>();
  });

  const state: DesktopCliCommand["Service"]["state"] = Effect.gen(function* () {
    if (!environment.isPackaged) {
      return { supported: false, installedPath: null, onPath: false, launcherPath: null } as const;
    }
    const launcherPath = (yield* exists(launcher)) ? launcher : null;
    const installed = yield* installedAt;
    return {
      supported: true,
      installedPath: Option.getOrNull(installed),
      onPath: Option.isSome(installed),
      launcherPath,
    };
  }).pipe(
    Effect.orElseSucceed(() => ({
      supported: false,
      installedPath: null,
      onPath: false,
      launcherPath: null,
    })),
  );

  const ensureLauncher = DesktopCliShim.install.pipe(
    Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(fail(`Could not set up the t3 launcher at ${launcher}.`)),
        onSome: () => Effect.void,
      }),
    ),
  );

  const install: DesktopCliCommand["Service"]["install"] = Effect.gen(function* () {
    if (!environment.isPackaged) return yield* fail("The t3 command needs an installed app.");
    yield* ensureLauncher;
    {
      // PATH would split the folder at the `;`, leaving two wrong entries behind.
      if (binDirectory.includes(";")) {
        return yield* fail(
          `Weft cannot put ${binDirectory} on PATH because it has a ";". Run ${launcher} directly.`,
        );
      }
      const entries = pathEntries(yield* readUserPath, ";");
      const present = entries.some((entry) => sameWindowsPath(entry, binDirectory));
      if (!present) {
        yield* fs
          .writeFileString(pendingPathMarker, `${binDirectory}\n`)
          .pipe(
            Effect.mapError(() =>
              fail("Could not record t3 on your PATH, so it was left unchanged."),
            ),
          );
        // PowerShell can fail after setting PATH (e.g. on the change notification), so the pending
        // record is dropped only when the entry did not land.
        yield* writeUserPath([...entries, binDirectory].join(";")).pipe(
          Effect.tapError(() =>
            readUserPath.pipe(
              Effect.map((value) =>
                pathEntries(value, ";").some((entry) => sameWindowsPath(entry, binDirectory)),
              ),
              Effect.orElseSucceed(() => false),
              Effect.flatMap((landed) =>
                landed ? Effect.void : fs.remove(pendingPathMarker).pipe(Effect.ignore),
              ),
            ),
          ),
        );
      }
      // An entry already present is ours only if an earlier install began adding it.
      if (!present || (!(yield* exists(ownedPathMarker)) && (yield* exists(pendingPathMarker)))) {
        yield* fs
          .writeFileString(ownedPathMarker, `${binDirectory}\n`)
          .pipe(Effect.mapError(() => fail("Added t3 to your PATH but could not record it.")));
        yield* fs.remove(pendingPathMarker).pipe(Effect.ignore);
      }
      return yield* state;
    }
  }).pipe(Effect.withSpan("desktop.cliCommand.install"));

  const uninstall: DesktopCliCommand["Service"]["uninstall"] = Effect.gen(function* () {
    // A first launch put off for the shell PATH must not bring back what the user removed.
    yield* fs.writeFileString(firstLaunchMarker, "").pipe(Effect.ignore);
    {
      if (yield* exists(ownedPathMarker)) {
        const entries = pathEntries(yield* readUserPath, ";");
        const kept = entries.filter((entry) => !sameWindowsPath(entry, binDirectory));
        if (kept.length !== entries.length) yield* writeUserPath(kept.join(";"));
        yield* fs.remove(ownedPathMarker).pipe(Effect.ignore);
      }
      yield* fs.remove(pendingPathMarker).pipe(Effect.ignore);
      return yield* state;
    }
  }).pipe(Effect.withSpan("desktop.cliCommand.uninstall"));

  // One at a time, so Settings and onboarding cannot both append the line.
  const addToPathPermit = yield* Semaphore.make(1);
  const addToPath: DesktopCliCommand["Service"]["addToPath"] = Effect.gen(function* () {
    const installed = yield* installedAt;
    if (Option.isNone(installed)) {
      return yield* fail("Install the t3 command first.");
    }
    return yield* state;
  }).pipe(addToPathPermit.withPermits(1), Effect.withSpan("desktop.cliCommand.addToPath"));

  const installOnFirstLaunch: DesktopCliCommand["Service"]["installOnFirstLaunch"] = Effect.gen(
    function* () {
      if (!environment.isPackaged || (yield* exists(firstLaunchMarker))) return;
      // Mark first so a failed or removed install is never retried behind the user's back.
      yield* fs.writeFileString(firstLaunchMarker, "");
      if (!freshInstall) {
        return yield* logInfo("left the t3 command to Settings on an existing install");
      }
      // Another T3 home's app owns the existing link; only Install in Settings may take it over.
      const existing = Option.getOrUndefined(yield* installedAt);
      if (existing !== undefined) {
        const target = yield* fs.readLink(existing).pipe(Effect.option);
        if (Option.getOrUndefined(target) !== launcher) {
          return yield* logInfo("left another Weft app's t3 command in place", {
            existing,
          });
        }
      }
      // A t3 that is not ours in these folders, even off PATH, means the user has one already. On
      // Windows the app never writes there, so any t3 there is someone else's.
      for (const directory of [
        `${environment.homeDirectory}/.local/bin`,
        `${environment.homeDirectory}/bin`,
      ]) {
        for (const name of ["t3.cmd", "t3.exe"]) {
          const other = path.join(directory, name);
          const present =
            (yield* exists(other)) || Option.isSome(yield* fs.readLink(other).pipe(Effect.option));
          if (present) {
            return yield* logInfo("left the t3 command to Settings beside another t3", { other });
          }
        }
      }
      const installed = yield* install;
      yield* logInfo("installed the t3 command on first launch", {
        installedPath: installed.installedPath,
        onPath: installed.onPath,
      });
    },
  ).pipe(
    // Our own messages are short and name only paths; anything else is logged as a category.
    Effect.catch((error) =>
      logWarning("did not install the t3 command on first launch", {
        reason: error._tag === "DesktopCliCommandError" ? error.message : "state-write-failed",
      }),
    ),
    Effect.withSpan("desktop.cliCommand.installOnFirstLaunch"),
  );

  return DesktopCliCommand.of({ state, install, uninstall, addToPath, installOnFirstLaunch });
});

export const layer = Layer.effect(DesktopCliCommand, make);
