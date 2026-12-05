// @effect-diagnostics nodeBuiltinImport:off -- The process fixture runs real shell commands with isolated config files.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import * as NodeOS from "node:os";
import { vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopShellEnvironment from "./DesktopShellEnvironment.ts";

vi.mock("node:os", { spy: true });

const textEncoder = new TextEncoder();
function envOutput(values: Readonly<Record<string, string>>): string {
  return Object.entries(values)
    .flatMap(([name, value]) => [
      `__T3CODE_ENV_${name}_START__`,
      value,
      `__T3CODE_ENV_${name}_END__`,
    ])
    .join("\n");
}

function makeProcess(output: string, exitCode = 0): ChildProcessSpawner.ChildProcessHandle {
  const stdout = output.length === 0 ? Stream.empty : Stream.make(textEncoder.encode(output));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout,
    stderr: Stream.empty,
    all: stdout,
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(exitCode) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
}

function makeSlowProcess(
  output: string,
  delay: Duration.Input,
): ChildProcessSpawner.ChildProcessHandle {
  const stdout = Stream.fromEffect(Effect.as(Effect.sleep(delay), textEncoder.encode(output)));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(125),
    stdout,
    stderr: Stream.empty,
    all: stdout,
    exitCode: Effect.as(Effect.sleep(delay), ChildProcessSpawner.ExitCode(0)),
    exitStatus: Effect.as(Effect.sleep(delay), {
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(0),
    }),
    isRunning: Effect.succeed(true),
    kill: () => Effect.void,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
}

function makeHungProcess(): ChildProcessSpawner.ChildProcessHandle {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(124),
    stdout: Stream.never,
    stderr: Stream.never,
    all: Stream.never,
    exitCode: Effect.never,
    exitStatus: Effect.never,
    isRunning: Effect.succeed(true),
    kill: () => Effect.never,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
}

function withProcessEnv<A, E, R>(
  env: NodeJS.ProcessEnv,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env;
      process.env = env;
      return previous;
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        process.env = previous;
      }),
  );
}

function runShellEnvironment(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly userShell?: string;
  readonly stateDir?: string;
  readonly use?: (
    service: DesktopShellEnvironment.DesktopShellEnvironment["Service"],
  ) => Effect.Effect<boolean, never, import("effect/Scope").Scope>;
  readonly handler: (
    command: ChildProcess.Command,
  ) => string | { output: string; exitCode: number };
  readonly failure?: PlatformError.PlatformError;
  readonly processSpawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
}) {
  const layerEnvironment = Layer.effect(
    DesktopEnvironment.DesktopEnvironment,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = input.stateDir ?? (yield* fs.makeTempDirectoryScoped());
      return DesktopEnvironment.DesktopEnvironment.of({
        platform: input.platform,
        stateDir,
        homeDirectory: "/test-home",
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
    }),
  ).pipe(Layer.provide(NodeServices.layer));
  const layerSpawner = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      if (input.processSpawner) return input.processSpawner.spawn(command);
      if (input.failure !== undefined) return Effect.fail(input.failure);
      const result = input.handler(command);
      return Effect.succeed(
        typeof result === "string"
          ? makeProcess(result)
          : makeProcess(result.output, result.exitCode),
      );
    }),
  );

  const program = Effect.gen(function* () {
    const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
    if (input.use) return yield* input.use(shellEnvironment);
    const prepared = yield* shellEnvironment.awaitDiscovery;
    assert.equal(yield* shellEnvironment.awaitDiscovery, prepared);
    return prepared;
  }).pipe(
    Effect.provide(
      DesktopShellEnvironment.layer.pipe(
        Layer.provide(Layer.mergeAll(layerEnvironment, NodeServices.layer, layerSpawner)),
      ),
    ),
  );

  return Effect.acquireUseRelease(
    Effect.sync(() =>
      vi.spyOn(NodeOS, "userInfo").mockReturnValue({
        ...NodeOS.userInfo(),
        shell: input.userShell ?? null,
      }),
    ),
    () => withProcessEnv(input.env, program),
    (spy) => Effect.sync(() => spy.mockRestore()),
  );
}

describe("DesktopShellEnvironment", () => {
  it.effect("loads PowerShell profile environment on Windows", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = {
        PATH: "C:\\Windows\\System32",
        APPDATA: "C:\\Users\\testuser\\AppData\\Roaming",
        LOCALAPPDATA: "C:\\Users\\testuser\\AppData\\Local",
        USERPROFILE: "C:\\Users\\testuser",
      };

      const scripts: Array<string> = [];
      const prepared = yield* runShellEnvironment({
        env,
        platform: "win32",
        handler: (command) => {
          if (command._tag !== "StandardCommand") return "";
          scripts.push(String(command.args.at(-1)));
          const loadProfile = !command.args.includes("-NoProfile");
          return loadProfile
            ? envOutput({
                PATH: "C:\\Profile\\Node;C:\\Windows\\System32",
                FNM_DIR: "C:\\Users\\testuser\\AppData\\Roaming\\fnm",
                FNM_MULTISHELL_PATH: "C:\\Users\\testuser\\AppData\\Local\\fnm_multishells\\123",
              })
            : envOutput({ PATH: 'C:\\Custom\\Bin;C:";C:\\Windows\\System32' });
        },
      });

      assert.isTrue(prepared);
      assert.equal(
        env.PATH,
        [
          "C:\\Profile\\Node",
          "C:\\Windows\\System32",
          "C:\\Users\\testuser\\AppData\\Roaming\\npm",
          "C:\\Users\\testuser\\AppData\\Local\\Programs\\nodejs",
          "C:\\Users\\testuser\\AppData\\Local\\Volta\\bin",
          "C:\\Users\\testuser\\AppData\\Local\\pnpm",
          "C:\\Users\\testuser\\.local\\bin",
          "C:\\Users\\testuser\\.bun\\bin",
          "C:\\Users\\testuser\\scoop\\shims",
          "C:\\Custom\\Bin",
          "C:",
        ].join(";"),
      );
      assert.equal(env.FNM_DIR, "C:\\Users\\testuser\\AppData\\Roaming\\fnm");
      assert.equal(
        env.FNM_MULTISHELL_PATH,
        "C:\\Users\\testuser\\AppData\\Local\\fnm_multishells\\123",
      );
      assert.isNotEmpty(scripts);
      for (const script of scripts) {
        assert.include(
          script,
          "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
        );
      }
    }),
  );

  it.effect.each([false, true])(
    "leaves Windows preparation incomplete when loadProfile=%s fails",
    (loadProfile) =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = { PATH: "C:\\Windows\\System32" };
        let calls = 0;
        const prepared = yield* runShellEnvironment({
          env,
          platform: "win32",
          handler: (command) => {
            calls++;
            if (command._tag !== "StandardCommand") return "";
            return !command.args.includes("-NoProfile") === loadProfile
              ? { output: "", exitCode: 1 }
              : envOutput({ PATH: "C:\\Working" });
          },
        }).pipe(Effect.provide(Logger.layer([])));
        assert.isFalse(prepared);
        assert.equal(calls, 3);
        assert.include(env.PATH, "C:\\Working");
        assert.include(env.PATH, "C:\\Windows\\System32");
      }),
  );

  it.effect("asks pwsh again when it timed out and only Windows PowerShell answered", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "C:\\Windows" };
      let pwshProbes = 0;
      yield* runShellEnvironment({
        env,
        platform: "win32",
        handler: () => "",
        processSpawner: ChildProcessSpawner.make((command) => {
          if (command._tag !== "StandardCommand") return Effect.succeed(makeProcess(""));
          if (command.command === "powershell.exe") {
            return Effect.succeed(makeProcess(envOutput({ PATH: "C:\\mise\\shims;C:\\Windows" })));
          }
          pwshProbes += 1;
          // Right after sign-in, both startup pwsh probes outlast the 5 s timeout.
          if (pwshProbes <= 2) return Effect.succeed(makeSlowProcess("", "1 hour"));
          return Effect.succeed(
            makeProcess(envOutput({ PATH: "C:\\mise\\installs\\node\\bin;C:\\Windows" })),
          );
        }),
        use: (service) =>
          Effect.gen(function* () {
            yield* service.installIntoProcess;
            yield* TestClock.adjust("10 minutes");
            return true;
          }),
      }).pipe(Effect.provide(Logger.layer([])));

      assert.isAbove(pwshProbes, 2);
      assert.include(env.PATH, "C:\\mise\\installs\\node\\bin");
    }),
  );

  it.effect.each(["timeout", "nonzero exit"] as const)(
    "recovers the PowerShell 7 profile PATH after a startup %s",
    (failure) =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = { PATH: "C:\\Windows" };
        let pwshProbes = 0;
        let failedProfile = false;
        yield* runShellEnvironment({
          env,
          platform: "win32",
          handler: () => "",
          processSpawner: ChildProcessSpawner.make((command) => {
            if (command._tag !== "StandardCommand") return Effect.succeed(makeProcess(""));
            if (command.command === "powershell.exe") {
              return Effect.succeed(
                makeProcess(envOutput({ PATH: "C:\\mise\\shims;C:\\Windows" })),
              );
            }
            if (failure === "nonzero exit") {
              if (command.args.includes("-NoProfile")) {
                return Effect.succeed(makeProcess(envOutput({ PATH: "C:\\Windows" })));
              }
              if (!failedProfile) {
                failedProfile = true;
                return Effect.succeed(makeProcess("", 7));
              }
            }
            pwshProbes += 1;
            // Both startup probes and their slow retries outlast their timeouts.
            if (failure === "timeout" && pwshProbes <= 4)
              return Effect.succeed(makeSlowProcess("", "1 hour"));
            return Effect.succeed(
              makeProcess(envOutput({ PATH: "C:\\mise\\installs\\node\\bin;C:\\Windows" })),
            );
          }),
          use: (service) =>
            Effect.gen(function* () {
              yield* service.installIntoProcess;
              if (failure === "timeout") {
                yield* TestClock.adjust("25 seconds");
                assert.isFalse(yield* service.awaitUserShellDiscovery);
              }
              // Windows PowerShell's PATH serves until PowerShell 7 answers.
              assert.isTrue(yield* service.awaitDiscovery);
              assert.include(env.PATH, "C:\\mise\\shims");
              assert.notInclude(env.PATH, "C:\\mise\\installs\\node\\bin");
              yield* TestClock.adjust("10 minutes");
              return true;
            }),
        }).pipe(Effect.provide(Logger.layer([])));

        assert.include(env.PATH, "C:\\mise\\installs\\node\\bin");
      }),
  );

  it.effect("gives up on a Windows shell that survives the kill", () =>
    Effect.gen(function* () {
      const commands: Array<string> = [];
      // Both PowerShell probes spawn pwsh, time out, wait once longer for pwsh, then spawn
      // powershell. Each probe's timeout is armed before its spawn runs, so waiting for the spawns
      // keeps the clock in step.
      const spawned = yield* Effect.forEach([0, 1, 2, 3, 4, 5], () => Deferred.make<void>());
      const fiber = yield* runShellEnvironment({
        env: { PATH: "C:\\Windows", APPDATA: "C:\\Roaming" },
        platform: "win32",
        handler: () => "",
        processSpawner: ChildProcessSpawner.make((command) => {
          const spawn = spawned[commands.length];
          commands.push(command._tag === "StandardCommand" ? command.command : "");
          return (spawn ? Deferred.succeed(spawn, undefined) : Effect.void).pipe(
            Effect.andThen(
              Effect.acquireRelease(Effect.succeed(makeHungProcess()), () => Effect.never),
            ),
          );
        }),
      }).pipe(Effect.forkChild({ startImmediately: true }));

      yield* Effect.forEach(spawned.slice(0, 2), Deferred.await);
      yield* TestClock.adjust("5 seconds");
      yield* Effect.forEach(spawned.slice(2, 4), Deferred.await);
      yield* TestClock.adjust("20 seconds");
      yield* Effect.forEach(spawned.slice(4), Deferred.await);
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(fiber);
      assert.deepEqual([...new Set(commands)], ["pwsh.exe", "powershell.exe"]);
    }),
  );

  it.effect("applies saved Windows user telemetry opt-outs missing from the launcher", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "C:\\Windows\\System32" };

      yield* runShellEnvironment({
        env,
        platform: "win32",
        handler: (command) =>
          command._tag === "StandardCommand" &&
          String(command.args.at(-1)).includes("T3CODE_TELEMETRY_ENABLED")
            ? envOutput({
                PATH: "C:\\Windows\\System32",
                T3CODE_TELEMETRY_ENABLED: "false",
                DO_NOT_TRACK: "1",
              })
            : envOutput({ PATH: "C:\\Windows\\System32" }),
      });

      assert.equal(env.T3CODE_TELEMETRY_ENABLED, "false");
      assert.equal(env.DO_NOT_TRACK, "1");
    }),
  );

  it.effect("replaces a Path-spelled Windows PATH instead of adding a second key", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { Path: "C:\\Windows\\System32" };

      yield* runShellEnvironment({
        env,
        platform: "win32",
        handler: (command) =>
          command._tag === "StandardCommand" && command.args.includes("-NoProfile")
            ? envOutput({ PATH: "C:\\Shell\\Bin" })
            : "",
      });

      assert.deepEqual(env, { PATH: "C:\\Shell\\Bin;C:\\Windows\\System32" });
    }),
  );
});
