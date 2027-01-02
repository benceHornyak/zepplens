# ZeppLens reference

[Back to ZeppLens](../README.md) · [Installation](#install-a-standalone-binary) · [Commands](#command-reference) · [Backups](#backups-restore-and-data-retention) · [Limitations](#limitations-and-import-policy)

## What works today

- macOS Apple Silicon: login, macOS Keychain storage, credential restart/readback, authenticated API probes, local storage, backup/restore, export, dashboard, and MCP are locally verified.
- Linux x64 and Windows x64: standalone baseline binaries are produced. Check the [CI results](https://github.com/benceHornyak/zepplens/actions/workflows/ci.yml) for native builds, smoke tests and credential-store checks with synthetic data.
- Real first health sync passed on macOS/international Europe/de2 on 2026-09-02. A later incremental sync advanced the archive through 2026-09-04.
- Live sign-in on Linux and Windows and mainland-China accounts remain unverified.
- Heart-rate minute samples now come from the daily band stream, with source timezone offsets and non-measurement bytes kept as gaps.
- Workout history and details are fetched separately. The dashboard and MCP expose normalized duration, distance, energy and ascent/descent, plus the recorded heart-rate detail range and encoded-point count. Precise routes and other encoded workout channels are excluded.
- Readiness, sleep HRV, resting heart rate, daily training load, and VO₂ max (`vo2_max_run`/`vo2_max_walking`, with `0` treated as unmeasured) have real-account observations. Weight and recovery-time requests returned empty results for the tested window; nonempty payloads for those two streams are not live-verified, and weight/recovery units must be explicit before values are accepted. Body Charge `samples` records returned on `Charge/real_data` are normalized into `body_charge` (`0..100` score, omitting `255` uncomputed sentinels and pre-pairing app curves), while `recovery_time_hours` is recorded as unsupported when `Charge/real_data` carries Body Charge data.

See the [testing guide](testing.md) for reproducible checks and the [security model](security.md) for limitations.

## Homebrew distribution

The community tap is `bencehornyak/tap`. It supports Apple Silicon macOS and x86-64 Linux. On other platforms, [download a release](#install-a-standalone-binary) or use the [source build](../README.md#build-from-source). Install and launch with

```sh
brew install bencehornyak/tap/zepplens
zepplens setup --open
```

Update with `brew update` followed by `brew upgrade zepplens`. If another copy is earlier on your PATH, check `type -a zepplens` and run `"$(brew --prefix zepplens)/bin/zepplens" version` to identify the Homebrew build. Uninstall with `brew uninstall zepplens`. Your local archive and saved session remain.

### Publishing the tap

1. Match the Git tag to the CLI version in `packages/contracts/src/product.ts`. For example, version `0.1.0` requires `v0.1.0`. Run the release workflow only after binary distribution is approved.
2. After the tagged release succeeds, verify that both public tarballs match the published checksums. Download the separate `homebrew-tap` artifact from that same run. A local rebuild can have different hashes.
3. Publish its `Formula/zepplens.rb` in the public GitHub repository `benceHornyak/homebrew-tap`. Repeat this step on each release. The workflow has no cross-repository write access.
4. Verify the fully qualified install above, then run `brew test bencehornyak/tap/zepplens`. Update the installation instructions once the public install passes.

## Install a standalone binary

Download the files for your platform from the [latest release](https://github.com/benceHornyak/zepplens/releases/latest). Each release contains these files.

- `zepplens-darwin-arm64`
- `zepplens-linux-x64`
- `zepplens-windows-x64.exe`
- `zepplens-darwin-arm64.tar.gz` and `zepplens-linux-x64.tar.gz` for Homebrew, each with the executable, application bundle, license, runtime guide and notices
- `LICENSE`, `THIRD_PARTY_NOTICES.md`, `RUNTIME.md` and `zepplens.js` for [use with a separate runtime](runtime.md)
- `SHA256SUMS` (hashes of every file above)

The `Release artifacts` workflow ([.github/workflows/release.yml](../.github/workflows/release.yml)) runs on `v*` tags or manual dispatch, builds all three binaries on macOS, smokes the macOS binary in the build job and the uploaded Linux and Windows binaries on their native runners, and creates a draft GitHub Release on `v*` tags only after both `build` and `smoke` succeed. For manual dispatches (or before a tag release), download the `zepplens-standalone-binaries` artifact from a workflow run whose jobs all passed. Contributors can build the same folder locally with `bun run build:release`, which writes it to `dist/release`. The artifact zip does not keep the executable bit, so the `chmod` below is required.

Verify the hashes before installation. With the whole folder, `shasum -a 256 -c SHA256SUMS` must report `OK` for every file. If you kept only your binary and `SHA256SUMS`, add `--ignore-missing`; otherwise the files you did not keep are reported as `FAILED open or read` and the command exits 1:

Releases built after the repository became public also carry a [build provenance attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations). With the GitHub CLI, `gh attestation verify zepplens-darwin-arm64 --repo benceHornyak/zepplens` confirms that the file was built by this repository's release workflow.

```bash
shasum -a 256 --ignore-missing -c SHA256SUMS
chmod 755 zepplens-darwin-arm64
sudo install -d /usr/local/bin
sudo install -m 755 zepplens-darwin-arm64 /usr/local/bin/zepplens
zepplens version
```

`install -d` creates `/usr/local/bin` if it does not exist yet, which is common on a fresh Apple Silicon Mac. On Linux, substitute `zepplens-linux-x64` (`sha256sum --ignore-missing -c SHA256SUMS` works too). On Windows, compare the file hash with `certutil -hashfile zepplens-windows-x64.exe SHA256`, then place the executable in a directory on `PATH`. The macOS artifact is ad-hoc signed so its Mach-O signature is structurally valid, but it is not Developer ID signed or notarized. Linux and Windows artifacts are also not publisher-signed; operating-system trust prompts are expected until a release-signing pipeline is established.

On macOS, a file downloaded with a browser carries the `com.apple.quarantine` attribute, and Gatekeeper blocks the first launch of a non-notarized binary. After the checksum passes, either remove the attribute before installing with `xattr -d com.apple.quarantine zepplens-darwin-arm64` (or on the installed copy, `sudo xattr -d com.apple.quarantine /usr/local/bin/zepplens`), or run it once, then choose System Settings → Privacy & Security → Open Anyway and confirm. A file fetched without a browser, for example with `gh run download` or `curl`, usually has no quarantine attribute; `xattr -d` then prints `No such xattr: com.apple.quarantine` and exits 1, which is harmless and means there is nothing to remove.

Release users do not install Bun or Node.js. Contributors must use the pinned Bun version:

```bash
bun install --frozen-lockfile
bun run check
bun run build:release
bun run check:release:native
```

## Quickstart

```bash
zepplens setup --open
zepplens sync
zepplens status --json
zepplens export --from 2026-01-01 --to 2026-09-01 --format json
zepplens serve --open
zepplens mcp
```

`setup --open` checks your saved connection with Zepp. If valid, the guide skips sign-in and file import. Select a history range, sync and choose **Open dashboard**, or finish without syncing. Reloading the guide during sync restores progress. No password or new HAR is needed for a valid saved session.

Plain `setup` exits immediately after successful verification. Use `login` to reconnect explicitly, or `setup --check` to verify without prompting. Network errors leave the saved session alone. For encrypted storage, use `setup --check --encrypted-store` with the passphrase piped on standard input.

If the session is missing or rejected, setup opens a short-lived page bound to `127.0.0.1`. [Zepp partner OAuth](https://devopen.zepp.com/docs/getting-started/partner-onboarding) requires enterprise approval and public callbacks. Personal setup uses the existing local handoff. The page explains how to sign in on the official site, open the browser's Network panel with **Preserve log** enabled, reload the page, export a HAR and hand that file directly to the local process. Recording after you sign in usually keeps your email and password out of the file. A HAR recorded during sign-in can contain both. ZeppLens never asks for or handles your Zepp password. ZeppLens extracts only the eligible allow-listed request credential, verifies it with one bounded authenticated request, stores it, and does not copy or retain the HAR. The original HAR remains where the user saved it and should be treated like a password until the user deletes it. Zepp sessions eventually expire. When `sync` reports that the session was rejected, run `zepplens setup --open` again with a fresh HAR.

The browser guide runs for 15 minutes. Choose **Show me how** for desktop browser instructions. Use the browser selector if the suggested browser is wrong. If you already have a file, choose **I have a HAR file** or drop it anywhere on the welcome or guide screen. Select one file up to 32 MiB, review its name and size, then choose **Verify connection**. If Zepp is unreachable, choose **Retry verification** without reselecting your file. A rejected or unusable session clears the selection. Some exports omit session data and cannot connect. Once connected, delete the file and choose a sync range or **Finish for now**. Sync reports committed batches and can be retried after interruption. **Open dashboard** closes the setup listener and starts the local dashboard. Leave the terminal running until you finish, then press Ctrl+C. If the default port is busy, use `zepplens serve --port 43923 --open`.

For a headless machine, `zepplens login --har /path/to/export.har` performs the same verification. Native credential storage is the default. On macOS, the standalone executable uses the built-in Keychain tools because Bun Secrets hangs inside compiled Bun executables; the token is base64-encoded into prompt-safe chunks, committed through a versioned checksummed manifest, and never placed in a process argument, environment variable, or file. Windows and Linux use Bun Secrets and remain subject to their native CI evidence.

`--encrypted-store` is an explicit fallback that reads the passphrase from piped standard input and stores only AES-256-GCM ciphertext. The piped input must be valid UTF-8 and at most 1024 bytes, line terminator included. ZeppLens removes one trailing `\n` and then one trailing `\r`, so a single `\n`, `\r\n` or lone `\r` terminator is dropped; any other `\r` or `\n` is rejected because the input must be exactly one line. The remaining passphrase must be at least 16 UTF-8 bytes. Interactive terminal input is rejected so the passphrase is never echoed; ZeppLens never silently falls back to plaintext. Use the same explicit option for later syncs, for example `printf '%s\n' "$ZEPPLENS_PASSPHRASE" | zepplens sync --encrypted-store`; avoid shell history and unset the temporary variable afterward.

To sync from the dashboard with encrypted credentials, pipe the passphrase to `zepplens serve --encrypted-store --open`. The process holds the passphrase in memory until you stop it and reopens the encrypted store on each sync. This option is loopback-only and cannot share standard input with `--api-token-stdin`. The dashboard and terminal report a failure category without raw exceptions.

## Preview a workout export

Open `zepplens login` and choose **Preview workouts**. Select the unzipped `SPORT.csv` from your own [Zepp personal data export](https://www.zepp.com/privacy-support). The preview supports UTF-8 comma-separated files up to 8 MiB and 50,000 workouts with the columns `type`, `startTime`, `sportTime(s)` and `distance(m)`. The timestamp must include a UTC offset or Z. Empty distances stay missing. The preview treats sport 1 as running and uses the date recorded in the file.

The browser reads your selection locally. **Back**, a reload or the 15-minute setup timeout clears the results. The preview does not create an account connection, populate the database or enable MCP. To stop the listener, press Ctrl+C in the terminal.

## Connect with an existing Zepp credential

For a first connection without HAR or OAuth, pipe a credential you already control from a trusted secret manager to `zepplens setup --credential-stdin --open`. ZeppLens verifies it and opens the local sync screen. Sync starts only when you choose **Sync recent data**. Omit `--open` for terminal-only verification and storage.

If you already have the guide open, choose **Terminal sign-in**. In a separate terminal, pipe the credential to `zepplens login --credential-stdin`. Then choose **Check connection** in the guide. The local process asks Zepp to verify the saved connection again. The browser never receives the credential. [Callback experiment and alternatives](research/first-login.md)

The secret manager must emit a single UTF-8 JSON line of at most 4096 bytes including the line ending. Use exactly these three string fields.

| Field          | Value                                            |
| -------------- | ------------------------------------------------ |
| `accountId`    | Your Zepp account identifier                     |
| `accessToken`  | An existing Zepp app credential for that account |
| `regionOrigin` | The matching regional Zepp API HTTPS origin      |

This mode cannot issue a credential from an email and password or read your browser login. A partner OAuth token, dashboard API key or password will not work. Never paste secrets into a command line, log or issue. Use the native credential store for this mode. Interactive input and `--encrypted-store` are rejected.

## Command reference

```text
zepplens setup [--open | --credential-stdin [--open] | --har <path> | --check]
zepplens setup (--har <path> | --check) --encrypted-store
zepplens login [--credential-stdin | --har <path> | --check]
zepplens login (--har <path> | --check) --encrypted-store
zepplens sync [--json] [--encrypted-store] [--backfill-from <YYYY-MM-DD>] [--streams <all|daily|extended|workouts>]
zepplens status [--json]
zepplens export --from <YYYY-MM-DD> --to <YYYY-MM-DD> --format <json|csv> [--output <path>] [--include-workouts]
zepplens serve [--open] [--port <port>] [--host <127.0.0.1|0.0.0.0>] [--api-token-stdin | --encrypted-store]
zepplens mcp
zepplens backup [--json]
zepplens restore <snapshot> [--json]
zepplens diagnostics [--json]
zepplens version
zepplens help
```

Export dates are inclusive UTC calendar dates. The generated JSON records that exact half-open timestamp range; CSV carries normalized observations only. Pass `--include-workouts` with `--format json` to append normalized workout summaries (without precise routes) to the JSON export. Neither format includes raw source payloads or credentials.

To fetch historical data older than the initial 30-day incremental window, run `zepplens sync --backfill-from <YYYY-MM-DD>` (optionally scoped with `--streams all|daily|extended|workouts`). Backfill walks backward in resumable chunks (90-day chunks for workouts and extended streams, single calendar days for daily band/sleep/heart-rate data), stores separate backfill progress cursors so forward incremental sync is unaffected, records `fetched_present`, `fetched_empty`, `not_fetched` (for unsupported streams, which still advance backfill progress without storing raw data), or `failed` coverage for every historical interval, and resumes cleanly after an interruption or when extending further into the past.

ZeppLens paces every request to Zepp at one per 1.0–1.5 seconds and identifies itself with a `zepplens/<version>` user agent. It also sends the app identifier headers that Zepp's API expects. A daily sync takes about 20 seconds and a first sync about a minute. A full backfill from 2010 makes about 6,600 requests and takes two to three hours, plus about a second per workout detail. If Zepp asks ZeppLens to slow down with a `Retry-After` of a minute or less, it waits and retries up to twice. A longer delay stops the sync with the time to try again. Rejected sessions are never retried. In an interactive terminal, `sync` shows one progress line with the batches saved and the earliest date reached. Scheduled or piped runs and `--json` print only the result.

## Local dashboard

When opening a browser on loopback, setup and `serve --open` automatically choose a free port if another process owns the default port. An explicit `--port` and LAN mode always use the requested port or fail. Use the address printed by the current process.

`zepplens serve` listens on `127.0.0.1:43921` by default. `--port` selects another port and `--open` launches the system browser. To make the dashboard available to trusted devices on the same network, explicitly run `zepplens serve --host 0.0.0.0`; ZeppLens prints each usable local IPv4 URL and a security warning. By default, LAN mode has no application login, so every device that can reach the port can read the archived health data. Pass `--api-token-stdin` and pipe a single-line UTF-8 bearer token (at least 32 bytes, at most 1024 bytes) on standard input to require `Authorization: Bearer <token>` on `/api/v1/*` routes (`401 Unauthorized` with `WWW-Authenticate: Bearer` when absent or wrong; the browser dashboard prompts for the token and holds it in memory only, never in web storage). Even with a bearer token, HTTP traffic on the LAN is unencrypted: use it only on a trusted network, keep the operating-system firewall enabled, and stop the process when finished.

Use **Sync** to refresh recent data. In setup or the dashboard sync menu, choose the last 30 or 365 days, all history from January 2010, or a custom date. A longer sync refreshes recent records first and resumes earlier batches separately. Stopping keeps completed batches. The available history depends on Zepp and the device.

**Workouts** can search all years. Metrics, Sleep and Data health support historical windows of up to 366 days. **Insights** compares daily averages for the last seven complete local days with the preceding 28. It shows a change only with at least four and fourteen observed days respectively. Missing days stay separate from zeroes.

**Imports** accepts up to 100 files and 50,000 workouts per import. Choose an unencrypted Zepp export ZIP with one UTF-8 `SPORT.csv` up to 8 MiB, the CSV itself, TCX with lap summaries, GPX with timestamps, or an extracted Apple Health `export.xml` up to 1 GiB. GPX distances are estimates. Review the preview before saving. Use the same browser profile and port to reopen the library. You can remove one source or clear the library in Imports. Browser summaries are separate from SQLite, CLI exports, backups and MCP.

**Local AI** uses Ollama on `127.0.0.1:11434`. Install a local GGUF model separately. Review the summary in Insights before submitting. It can include imported workout totals. Model discovery sends no archive data. Check generated answers against the displayed figures.

Only a loopback dashboard exposes Imports, sync controls and local AI. The server requires matching Host and Origin plus JSON for POST requests to `/api/v1/sync` and `/api/v1/ollama`. LAN mode is read-only. Responses use no-store API caching. Open the printed IP address. Host aliases such as `localhost` are refused and forwarded headers are ignored.

## MCP configuration

`zepplens mcp` speaks MCP over stdin/stdout and opens no port. Stdout is reserved for protocol traffic; operational failures go to stderr without credential values. Configure an MCP host to spawn the installed executable:

```json
{
  "mcpServers": {
    "zepplens": {
      "command": "/absolute/path/to/zepplens",
      "args": ["mcp"]
    }
  }
}
```

`zepplens mcp` also starts before the first sync. Until an archive exists, each tool returns an error result asking the user to run `zepplens setup --open` and `zepplens sync`. The tools start answering after the first sync without a restart.

The read-only tools are `health_status`, `metric_series`, `daily_summary`, `sleep_sessions`, `sleep_detail`, `workout_list`, `workout_detail`, `recovery_metrics`, and `data_coverage`. Tool schemas bound date ranges and result counts, state units and time interpretation, preserve missing reasons and coverage states, and never expose credentials, raw cookies, raw payloads, or precise workout routes.

## Backups, restore, and data retention

`zepplens backup --json` creates an owner-only SQLite snapshot plus a checksum/schema/count manifest. `restore` validates the source before replacement and saves the current database as a rollback snapshot. Migrations back up existing data before upgrading and fail closed on unknown future versions, user-version/history mismatches, or checksum drift. Each archive is bound to a fingerprint of one Zepp account: a scrypt hash (N=2^17, r=8, p=1, 128 MiB, about 140 ms per guess) under a fixed ZeppLens context, stored as `zl2:…`, so the same account matches across archives and backups. Zepp account ids are short numbers, so the fingerprint raises the cost of recovering an id from a database or backup but does not make it impossible; treat the database and backups as identifying. Archives fingerprinted by older versions (unsalted SHA-256) are still recognised and upgraded the next time a logged-in command opens the archive for writing (`sync`, `backup` or `serve`); this rewrite has no schema version change, and it makes the archive unusable by older builds (see [Going back to an older build](#going-back-to-an-older-build)).

Account binding keeps one account's sync from writing into another account's archive: a logged-in `sync`, `backup` or `serve` refuses an archive bound to a different account with `The local archive belongs to a different Zepp account`. `restore` refuses a snapshot bound to a different account than the logged-in one (or, when logged out, than the current archive), and refuses while `serve` or `mcp` has the archive open. An unbound snapshot makes no account claim and is always restorable: this covers `pre_migration` snapshots taken before an archive gained account binding and backups of an archive that no logged-in command had opened yet. Restoring one replaces the current archive, whichever account it belongs to (the replaced database is kept as the rollback snapshot), and the restored records are adopted by whichever account next runs `sync`, `backup` or `serve`, even if they were synced from a different account. Restore unbound snapshots only when you know whose data they hold. An archive with no account yet, such as one upgraded from before account binding while logged out, is adopted the same way.

Writable data stays outside the executable:

| Platform | Data directory                                         |
| -------- | ------------------------------------------------------ |
| macOS    | `~/Library/Application Support/ZeppLens`               |
| Linux    | `$XDG_DATA_HOME/zepplens` or `~/.local/share/zepplens` |
| Windows  | `%LOCALAPPDATA%\ZeppLens`                              |

Uninstalling the binary does not delete this directory or native credential-store entries. To retain history, make a backup first. To remove everything, delete the data directory and remove the `dev.zepplens.ZeppLens` entries using the platform credential manager. On macOS, `zepp-access-token` is a manifest and its generation-scoped companion items contain the prompt-safe chunks. Review the exact target before deletion; ZeppLens deliberately has no automatic destructive uninstall command.

### Going back to an older build

Builds from before 2026-10-19 understand only the SHA-256 fingerprint. Once a newer build has rewritten it to `zl2:…`, every logged-in command of an older build (`sync`, `backup`, `serve`, `login`) fails with `The local archive belongs to a different Zepp account` (its read-only `status`, `export` and `mcp` still work). An older build's `restore` does not check accounts, so restoring a `zl2:` snapshot with it succeeds but leaves an archive with the same problem. ZeppLens cannot convert the fingerprint back. A downgrade therefore needs a backup made before the upgrade:

1. Before installing the new build, run `zepplens backup --json` with the old one and note the `path` it prints: a `zepplens-<id>.sqlite3` file in the `backups` folder of the data directory, next to its `.manifest.json`. Keep both files. A backup made by the new build while logged in already carries the `zl2:` fingerprint and cannot serve this purpose.
2. To go back, stop any running `zepplens serve` or `zepplens mcp`, reinstall the old binary, and run `zepplens restore <path> --json` with it. The replaced database is kept as a rollback snapshot, whose path the command prints as `rollbackPath`.
3. Records synced after that backup are not in it. The old build's next `sync` resumes from the backup's cursors and fetches them again from Zepp as far as Zepp still provides them.

Without such a backup, going back to an older build is not supported.

## Background sync without a resident app

ZeppLens does not install a daemon, tray process, or auto-updater. Use the operating-system scheduler and an absolute executable path.

Cron example (every six hours):

```cron
0 */6 * * * /usr/local/bin/zepplens sync
```

For macOS, create a user LaunchAgent whose `ProgramArguments` are `/usr/local/bin/zepplens` and `sync`, with a `StartInterval`. On Windows, create a Task Scheduler task that runs `C:\path\to\zepplens.exe sync` as the same user who owns the credential. Capture only exit status or redacted stderr; do not redirect environment variables, HAR files, or credential-store output into logs.

Updates are explicit: obtain a new binary, verify its checksum, run `zepplens version`, back up with the old binary, then replace it. Keep that backup until you are sure you will not go back: see [Going back to an older build](#going-back-to-an-older-build). This process transmits no health data.

## Architecture and privacy

The Bun workspace follows one-way dependency rules:

```text
domain <- application <- infrastructure/composition
                    <- HTTP, CLI, MCP adapters
contracts <- application and delivery adapters
```

- `packages/domain` models observed and missing values without framework or Bun imports.
- `packages/application` owns use cases and ports.
- `packages/infrastructure` implements Zepp network access, native secrets, SQLite, snapshots, and exports.
- `packages/http`, `packages/mcp`, and `apps/zepplens` translate delivery protocols and reuse the same read model.
- `apps/web` is the embedded React/TanStack Query client.

The repository introduces no telemetry, hosted backend, remote user account, Tauri, Electron, WebView, Rust/Cargo, Vite, Webpack, or alternative JavaScript lockfile/toolchain. See [docs/adr](adr) for decisions and [docs/security.md](security.md) for the threat model.

## Limitations and import policy

- Zepp cloud endpoints and response formats are undocumented and can change without notice.
- Daily-summary sync requests one calendar day at a time. A returned record must match that exact day, while an empty successful response is recorded as fetched-empty; duplicate or out-of-range dates fail closed before the cursor advances.
- The daily source currently covers conservative movement and sleep fields. It does not prove workout, route, training-load, recovery, or body-composition coverage.
- Fixed-offset daily MCP reads do not model daylight-saving transitions within a requested day; callers must provide the offset applicable to that date.
- The local database is not application-level encrypted. Use FileVault, BitLocker, LUKS, or equivalent full-disk encryption.
- No ZeppBridge import is implemented or claimed. ZeppBridge storage compatibility was intentionally omitted until a safe, fixture-backed importer can be justified; use normalized ZeppLens JSON/CSV export for this project's data.
- Publisher signing, notarization and live verification with mainland-China accounts remain pending.
- The standalone artifacts embed Bun. They include its runtime notices, an application bundle for a separately built Bun, and links to the corresponding runtime source. See [runtime sources](runtime.md).

## Verification

The minimum contributor gate is:

```bash
bun install --frozen-lockfile
bun run check
bun run build
bun run build:release
bun run check:release:native
```

The native release smoke starts the compiled artifact with an isolated application-data directory and a minimal runtime `PATH`. It checks that `version` prints the version from `@zepplens/contracts`, that `help` lists the commands, database initialization through `backup` and `status`, and the embedded dashboard API and SPA. Over MCP it checks that exactly the nine tools are listed, then calls each one with minimal valid arguments and checks its structured result against the empty archive. Finally it starts `zepplens mcp` again, completes an `initialize` exchange, ends its standard input the way an MCP host does on shutdown, and requires the process to exit 0 by itself within 1.5 seconds with no stderr output; the SDK client's own close would otherwise hide a server that ignores end-of-file by killing it after a grace period. It does not check `SHA256SUMS`, the notices file, or code signatures. CI builds and smokes the native artifact on macOS ARM64, Linux x64, and Windows x64 runners. The `Release artifacts` workflow smokes the macOS binary in its build job and the uploaded Linux and Windows binaries on their own runners.

Release builds should use the Bun version in `.bun-version`, which CI installs through `bun-version-file`. A compiled executable embeds the runtime of the Bun that built it, and the generated notices name that version. `bun run build:release` and `bun run build:release:native` therefore print a prominent warning, before and after the build, when the running Bun differs from `.bun-version`. They do not fail, so a local build on another Bun remains possible, but such artifacts are not the CI release build and their notices state that Bun's licensing statement documents the pinned release rather than the embedded one.

Live account tests are opt-in and must never place personal HARs, tokens, cookies, account identifiers, raw responses, or health values in commits or CI logs. Follow the [testing guide](testing.md).
