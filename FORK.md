# Weft fork ledger

Local checkout: `C:/APPLICATIONS/Weft` (renamed from `KhentCode` on 2026-12-05)
Fork: https://github.com/khentmoba/t3code (public)
Upstream: https://github.com/pingdotgg/t3code (public, MIT)

## Branch model

| Branch                    | Meaning                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `main`                    | Mirror of `upstream/main`. Fast-forward only. Never commit here.                                |
| `tuned`                   | Every Weft change. Always rebased onto a pinned upstream ref.                                   |
| `t3/release-updater-logo` | Windows-only desktop, release tags, updater feed, and Weft logo work, on top of `34b399babc38`. |

## Update loop

Rebase onto the nightly you actually install, not moving `main`, so builds stay reproducible:

```bash
git fetch upstream --no-tags --tags
git switch tuned
git rebase v0.1.14-nightly.20261204.5734   # or a newer pinned tag
vp run check:changed
```

Rules that keep rebases cheap:

- Never merge upstream into `tuned`. Rebase only.
- Keep `tuned` small and clustered: one commit per concern, touching as few files as possible.
- Keep fork changes out of files upstream is actively rewriting. Prefer `packages/provider-pi/` and `packages/provider-core/` over shared server plumbing.
- Do not hop backwards to an older nightly: database migrations move forward only.

## Identity rules

MIT covers the code, not the brand. This fork ships as **Weft** (not KhentCode, which was
the working name): product name `Weft`, app id `com.khentmoba.weft`, artifacts
`Weft-<version>-<arch>.exe`. `assets/weft/logo.svg` is the icon source; `scripts/export-weft-icons.ts`
rasterizes it. **Do not run `vp run icons:export`** — it writes T3 artwork into the brand paths this
fork now points at `assets/weft`.

- State plainly that the build is unofficial and not affiliated with T3 Tools, Inc.
- Do not use `t3.codes`, `app.t3.codes`, or the `t3` npm name.
- `DesktopUserData` still looks for `T3 Code (Dev)` / `T3 Code (Alpha)`: those are directories
  old installs left behind, not branding. Do not rename them.
- Weft shares T3 Code's live data home (`~/.t3/userdata`) by default, in dev as well as packaged
  builds. Do not reintroduce a separate Weft home; see [Local data home](#local-data-home).
- No GitHub Actions workflow in this fork runs test suites. The `test`, `test_web`, and
  `test_server` jobs (and the Rust `cargo test` step) are gone from `ci.yml`, the release test
  jobs are gone from `release.yml` (publishing no longer waits on them), and the manual
  `windows-tests.yml` lane was deleted. Lint, build, Rust formatting, and the `Check` aggregate
  still run on PRs; tests run locally (`vp test run <files>`, `vp run check:changed`).
- Still T3-branded, deliberately: server CLI output, the mobile app, the marketing site, and code
  comments. The shipped desktop UI is Weft throughout.
- T3 Connect is enabled by pointing the build at T3's production relay and Clerk tenant (the
  public identifiers in `.env.example`). That is upstream's infrastructure, documented for source
  builds. Self-host `infra/relay` before handing this to anyone else.

## Releasing

`.github/workflows/release-weft.yml` builds the Windows NSIS installer on a tag and publishes it
with `latest.yml`, its blockmap, and a checksum. Unsigned, so SmartScreen warns.

```bash
git tag -a weft-v0.1.0 -m "Weft 0.1.0"
git push origin weft-v0.1.0
```

- Tags are `weft-vX.Y.Z`, never plain `vX.Y.Z`: the fork inherits upstream's tags and `v0.1.0` is
  already one of theirs.
- The updater uses a **generic** feed (`releases/latest/download`), because electron-updater's
  GitHub provider parses a version out of the tag and `weft-v0.1.0` is not a version. Do not switch
  it back to the GitHub provider without also renaming the tags.
- The build version comes from the tag, so `weft-v0.1.1` ships an app that reports `0.1.1`.
- The desktop app is **Windows-only**: the macOS and Linux desktop build, CI, and runtime
  support are removed, not merely left unbuilt by this workflow. (Previously macOS was only
  download-only because electron-updater cannot apply an unsigned macOS update, and Linux was
  not built; both are now gone entirely.) The server, web, and mobile clients are unaffected,
  and WSL on Windows stays.

## Local toolchain (Windows)

- `vp` (Vite+) v1.9.0 at `C:\Users\Admin\AppData\Local\vite-plus\bin\vp.exe`. The user PATH already lists that bin dir and `...\data\fallback-bin`, so a restarted terminal finds `vp` without extra setup.
- Node is managed per-project from `package.json` `engines.node` = 26.13.1, installed under `%LOCALAPPDATA%\vite-plus\data\js_runtime\node\26.13.1`. `vp env on node` and `vp env on pm` are enabled, so the system Node (nvm4w 24.22.3) is bypassed inside this repo.
- pnpm 12.14.0 comes from `packageManager` and is managed by `vp`.
- The user-level `C:\Users\Admin\.local\pnpm.cmd` shim is broken (points at a missing path). `vp` does not use it; a bare `pnpm` in a terminal still fails.
- `vp i` takes ~5m30s. `node_modules` is ~4.6 GB and the whole checkout ~6.4 GB.
- Known install warning: `react-native-enriched-markdown`'s postinstall fails because Git Bash's GNU `tar` reads `C:\...` as a remote host. It only affects mobile assets (code highlighting, iOS math). Desktop and server work are unaffected.

## Local data home

Weft uses the live T3 Code home on the machine — packaged builds always did (`~/.t3/userdata`),
and dev does too: `vp run dev` passes `T3CODE_HOME=~/.t3` explicitly (see `scripts/dev-runner.ts`)
and the desktop dev state dir is `userdata`, not `dev` (see `DesktopStatePaths`). There is no
separate Weft data folder and no snapshot to refresh; Weft and T3 Code see the same threads,
projects, settings, and secrets.

- Only one server may own the home at a time (the home-owner lock enforces this). Quit T3 Code
  Nightly before starting Weft dev, and vice versa: the two apps take turns on the same data,
  they do not run side by side against it.
- Database migrations move forward only. If a Weft build rebased on a newer upstream migrates
  the database, an older T3 Code build may no longer open it cleanly. Take a copy of
  `~/.t3/userdata/statev2.sqlite` before big-version jumps.
- Pass `--home-dir <path>` to `vp run dev` only for an isolated home (throwaway DB, or a
  side-by-side snapshot). First-start seeding from the live DB applies only when the selected
  home is a worktree's `.t3`; other isolated homes start with an empty database.

```bash
vp run dev          # server + web, live ~/.t3 home (quit T3 Code Nightly first)
vp run dev:server   # server only, live ~/.t3 home
```

The dev runner picks its own ports (observed: server 13773, web 5733) and prints them.

`C:/APPLICATIONS/WeftHome` is the old point-in-time snapshot (`statev2.sqlite` via `VACUUM INTO`,
plus copied `attachments/` and `secrets/`; renamed from `KhentCodeHome` on 2026-12-05). Weft no
longer reads it. Delete it whenever you want the space back.

Known: `native/resource-monitor` needs rustc >= 1.95. `1.95.0` is now installed as a non-default
toolchain (`rustup toolchain install 1.95.0`); build with `RUSTUP_TOOLCHAIN=1.95.0` rather than
changing the machine default.

## Ledger

Upstream tip SHA: `a74d538667` (the branding and release commits sit on top of it)

Forked at: `4e4ca04855`; rebases since: `9f6a930356`, then `a74d538667`

Latest nightly tag: `v0.1.14-nightly.20261204.5734` = 8e685b0d1efa5ccb7e353e885af3012448c9a603 (`main` is ahead of the newest tag)

Releases: `weft-v0.1.0` — first Weft build (Windows, unsigned, T3 Connect on).

Desktop platform: Windows-only. The macOS/Linux desktop build, CI workflows, and runtime code
are removed; releases keep the `weft-vX.Y.Z` tag namespace and the generic
`releases/latest/download` update feed (`latest.yml` from the newest release, so the tag never
has to parse as a version). T3 Connect still runs on the upstream public identifiers in
`.env.example` (see Identity rules), and upstream's `icons:export` still must not be run — it
needs Icon Composer on macOS and would overwrite the `assets/weft` brand paths; use
`scripts/export-weft-icons.ts`.

PR #44205 @ ec2b0e5180141b5eb863aeda7159c73dba771cb0: Watch (generic `PromptSuggestionService`; gives non-native providers, including Pi, next-prompt suggestions through the thread text-generation model. Currently open and conflicting with `main`. If it lands, drop the local Pi suggestion patch and rebase.)

## Why this fork exists

Upstream's Labs "Suggest next prompt" only works for Claude and Codex because it rides their native suggestion paths. Pi threads get nothing. Pi already ships a text-generation runner upstream (`packages/provider-pi/src/server/textGeneration.ts`), so the fork adds the missing suggestion path for Pi.
