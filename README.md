# ZeppLens

[![CI](https://github.com/benceHornyak/zepplens/actions/workflows/ci.yml/badge.svg)](https://github.com/benceHornyak/zepplens/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/benceHornyak/zepplens?include_prereleases&sort=semver)](https://github.com/benceHornyak/zepplens/releases) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**A local archive of your Amazfit workouts, sleep and heart rate.**

Sync from Zepp, explore your history offline, and ask questions with an AI assistant you choose. One executable includes a local dashboard, a command line and a read-only [MCP server](#ask-your-archive). No ZeppLens account or background service required.

> **Unofficial project.** ZeppLens is independent and is not affiliated with, endorsed by or supported by Zepp Health. It uses undocumented Zepp interfaces, which may be against Zepp’s terms of service and could put your Zepp account at risk. Use it only with your own account. [Details](#unofficial-project)

[Try the demo](https://bencehornyak.github.io/zepplens/demo.html) · [Get started](#get-started) · [Import older workouts](#find-your-last-10k) · [Privacy](#what-stays-on-your-computer) · [Full reference](docs/reference.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/dashboard.png">
  <img src="site/dashboard-light.png" alt="ZeppLens weekly dashboard showing activity, sleep and heart rate from a sample archive">
</picture>

*Dashboard preview with synthetic data.* The [interactive demo](https://bencehornyak.github.io/zepplens/demo.html) runs in your browser with a sample archive. No installation or account needed.

## Find your last 10K

You remember running 10 km. Your recent workouts only go back a month. Was the run earlier, or is part of your history missing?

ZeppLens can fetch older workouts from Zepp and record which dates it checked. You can tell whether a period had no workouts, failed to sync, or has yet to be fetched. If a long import stops, run the same command again to resume it.

After [setup](#get-started), fetch workouts back to a date you choose. This example starts on January 1, 2024 and exports that year's workouts alongside any measurements already in your archive.

```sh
zepplens sync --backfill-from 2024-01-01 --streams workouts
zepplens export --from 2024-01-01 --to 2024-12-31 --format json --include-workouts --output 2024.json
```

In **Workouts**, select **All years**, search for running and set **Min km** to 10. Check the coverage warning before drawing conclusions about missing runs. Records reflect the current selection. The fastest 5K and 10K use complete runs up to 2% over the target distance.

In **Insights**, choose a year and select a day on the heatmap to see its workouts. Compare your last seven complete days with the previous four weeks. Save a workout or yearly recap as a PNG after reviewing it. The cards omit routes, heart rate and account identifiers.

## Get started

**Public beta.** Changes to Zepp can interrupt sync. Tested with a real international Zepp account on Apple Silicon. Linux x64 and Windows x64 builds pass automated checks, but live sign-in on those platforms and mainland China accounts remain unverified. Intel Macs and ARM Linux are not supported yet.

### Homebrew

On Apple Silicon Macs and x86-64 Linux:

```sh
brew install bencehornyak/tap/zepplens
zepplens setup --open
```

To update, run `brew update` followed by `brew upgrade zepplens`. Check the installed version with `zepplens version`. Uninstalling with `brew uninstall zepplens` keeps your local archive and saved session. See [Homebrew troubleshooting](docs/reference.md#homebrew-distribution) and [removing local data](docs/reference.md#backups-restore-and-data-retention).

### Download a release

Download your platform’s executable and `SHA256SUMS` from the [latest release](https://github.com/benceHornyak/zepplens/releases/latest). Verify the checksum and put the executable on your `PATH` as `zepplens`. See [installation instructions](docs/reference.md#install-a-standalone-binary) for macOS, Linux and Windows. The executables run without Bun or Node.js.

### Build from source

Use [Bun](https://bun.sh/) at the version in [`.bun-version`](.bun-version). On an Apple Silicon Mac, run

```sh
git clone https://github.com/benceHornyak/zepplens.git
cd zepplens
bun install --frozen-lockfile
bun run build:release:native
sudo install -d /usr/local/bin
sudo install -m 755 dist/release/zepplens-darwin-arm64 /usr/local/bin/zepplens
zepplens setup --open
```

On x86-64 Linux, install `dist/release/zepplens-linux-x64` instead. On Windows, run the first four commands in PowerShell, then copy `dist\release\zepplens-windows-x64.exe` to a folder on your `PATH` as `zepplens.exe`.

### Connect and sync

ZeppLens signs in with a HAR file, a recording of your browser’s traffic with the Zepp website. ZeppLens never asks for your Zepp password. It reads only the session token from the file and doesn’t keep a copy.

**A HAR file can contain your email, password and session token.** Treat it like a password. Never attach it to an issue, and delete it once setup is complete. The guide shows how to record it after you sign in, which usually keeps your password out of the file.

**Try it without signing in.** In the first-run guide, choose **Preview workouts** and select an unzipped `SPORT.csv` from Zepp’s official [personal data export](https://www.zepp.com/privacy-support). See your latest 10K and browse the file in your browser. This temporary preview leaves your archive untouched. [Supported export format](docs/reference.md#preview-a-workout-export)

1. Run `zepplens setup --open`. Choose **Show me how** for browser instructions or **I have a HAR file** to skip ahead. You can also drop the file onto the welcome screen. Review the filename, choose **Verify connection**, then delete the HAR. A valid saved session skips this step. If you already manage a Zepp app credential, you can [connect without a HAR](docs/reference.md#connect-with-an-existing-zepp-credential).
2. Choose 30 days, 365 days, all available history back to 2010, or a start date. Start the sync and choose **Open dashboard**. Longer imports save progress in batches.
3. Keep the terminal open while you browse. Press Ctrl+C to stop the dashboard. Your archive stays on disk.

Click **Sync** to refresh your local dashboard. Use the arrow beside it to import older history. Run `zepplens serve --open` to browse again. [Schedule updates](docs/reference.md#background-sync-without-a-resident-app) with your operating system if you prefer.

ZeppLens paces its requests to Zepp at about one per second. A daily sync takes under a minute. Fetching everything back to 2010 takes about two to three hours and resumes where it stopped. Zepp sessions eventually expire. When sync says your session was rejected, run `zepplens setup --open` again with a fresh HAR.

On Linux, the native credential store needs a Secret Service provider such as GNOME Keyring, with a D-Bus session. On a headless server, use [`--encrypted-store`](docs/reference.md#quickstart) instead.

## Import without signing in

Run `zepplens serve --open` and choose **Imports**. Drop in a Zepp export ZIP containing one `SPORT.csv`, a TCX activity, a timed GPX track or an Apple Health `export.xml`. For an encrypted ZIP, extract `SPORT.csv` locally first. Review the workouts and choose **Save to this browser**.

Workouts and Insights combine these summaries with synced activities. Imports stay in the current browser profile at the same address and port. Clearing site data removes them. Keep the original exports because SQLite backups, CLI exports and MCP tools only cover the synced archive. [Formats and limits](docs/reference.md#local-dashboard)

## Ask your archive

For a local answer, start Ollama with an installed GGUF model. In **Insights**, review the summary, choose **Find local models**, select a model and click **Ask locally**. ZeppLens sends your question and the displayed summary to Ollama on this computer.

Connect a local MCP client to the same archive the dashboard reads. Try asking

> When did I last run at least 10 km? Check each year back to 2024, starting with the most recent. Give me the date, distance and pace. Flag any gaps that could hide a more recent run.

> Compare my sleep duration on nights after a run with other nights over the past four weeks. How many nights did you find in each group?

With Claude Code, run `claude mcp add zepplens -- /absolute/path/to/zepplens mcp`. For clients that use `mcpServers`, replace the path with the absolute path to your executable. On Windows, escape backslashes in JSON, for example `C:\\Tools\\zepplens.exe`.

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

The [nine read-only tools](docs/reference.md#mcp-configuration) can query synced data and check coverage. They cannot start a sync or change your archive. Before your first sync, the tools reply with a setup hint instead of failing. You can use the dashboard and exports without an AI assistant.

## What stays on your computer

- **Sync** contacts Zepp. ZeppLens stores the archive locally in SQLite and uses your operating system’s credential store by default. It has no telemetry or hosted backend.
- **Browsing** works offline after sync. The dashboard listens on this computer only by default.
- **AI** is optional. Your MCP client may send health data to its model provider. Review the client’s settings before connecting it.
- **Backups and exports** contain sensitive health data. The database has no application-level encryption. Use disk encryption and protect any copies.

[Security model](docs/security.md) · [Backup and restore](docs/reference.md#backups-restore-and-data-retention) · [Known limitations](docs/reference.md#limitations-and-import-policy)

## Take your data with you

Export measurements as CSV for a spreadsheet or include workout summaries in JSON. Export dates are inclusive and use UTC. Neither format includes precise workout routes or credentials.

```sh
zepplens export --from 2026-01-01 --to 2026-01-31 --format csv --output january.csv
zepplens export --from 2026-01-01 --to 2026-01-31 --format json --include-workouts --output january.json
```

## Unofficial project

ZeppLens is an independent, unofficial project. It is not affiliated with, endorsed by or supported by Zepp Health Corporation. Zepp and Amazfit are trademarks of their respective owners and are used here only to describe compatibility.

ZeppLens reads your own data through undocumented Zepp interfaces. Using it may violate Zepp’s terms of service and could result in suspension of your Zepp account. Use it at your own risk and only with your own account. Zepp also offers official ways to get your data: the in-app [personal data export](https://www.zepp.com/privacy-support), data access requests to Zepp’s privacy team, and a [partner API](https://devopen.zepp.com/docs/getting-started/partner-onboarding) for approved developers.

If you represent Zepp Health and have a concern about this project, please [open an issue](https://github.com/benceHornyak/zepplens/issues/new/choose). We will respond promptly.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Run `bun run check` before submitting changes. Use synthetic data for examples and bug reports. Keep HAR files, account identifiers, health records and credentials out of issues, logs and commits.

[Architecture](docs/reference.md#architecture-and-privacy) · [Testing](docs/testing.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Report a security issue](SECURITY.md) · [Landing page source](site/)

## Credits and license

ZeppLens is an independent community project inspired by [ZeppBridge](https://github.com/lingcang728/ZeppBridge). Its endpoint behavior informed the ZeppLens adapters, and ZeppLens adapted the band heart-rate wire-format interpretation from its MIT-licensed implementation. See the [MIT license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).

Device readings and synced records can be incomplete or inaccurate. ZeppLens is not a medical device.
