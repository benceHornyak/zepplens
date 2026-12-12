# ZeppLens

**A local archive of your Amazfit workouts, sleep and heart rate.**

Sync from Zepp, explore your history offline, and ask questions with an AI assistant you choose. One executable includes a local dashboard, a command line and a read-only [MCP server](#ask-your-archive). No ZeppLens account or background service required.

[Get started](#get-started) · [Homebrew](#homebrew) · [Import older workouts](#find-your-last-10k) · [Privacy](#what-stays-on-your-computer) · [Full reference](docs/reference.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/dashboard.png">
  <img src="site/dashboard-light.png" alt="ZeppLens weekly dashboard showing activity, sleep and heart rate from a sample archive">
</picture>

*Dashboard preview with synthetic data.* To explore a sample archive, run `bun run build:site` after installing dependencies and open `dist/site/demo.html`. The built demo runs offline without installation or credentials.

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

**Source preview.** ZeppLens is an unofficial integration. Changes to Zepp can interrupt sync. Tested with a real international Zepp account on Apple Silicon. Linux x64 and Windows x64 are build targets. Live sign-in on those platforms and mainland China accounts remains unverified.

[Build from source](#build-from-source) to try it today. Once you have the app, you can preview a workout export without signing in.

### Homebrew

**Coming soon.** The community tap is pending publication. Once it’s live, users on Apple Silicon Macs and x86-64 Linux will be able to install the standalone app without Bun or Node.js.

```sh
brew install bencehornyak/tap/zepplens
zepplens setup --open
```

To update, run `brew update` followed by `brew upgrade zepplens`. Check the installed version with `zepplens version`. Uninstalling with `brew uninstall zepplens` keeps your local archive and saved session. See [Homebrew troubleshooting](docs/reference.md#homebrew-distribution) and [removing local data](docs/reference.md#backups-restore-and-data-retention).

### Build from source

Download the source from [GitHub](https://github.com/benceHornyak/zepplens) and open a terminal in the project folder. Use [Bun](https://bun.sh/) at the version in [`.bun-version`](.bun-version). On an Apple Silicon Mac, run

```sh
bun install --frozen-lockfile
bun run build:release:native
./dist/release/zepplens-darwin-arm64 setup --open
```

For other platforms, checksums and installation on your `PATH`, see [installation instructions](docs/reference.md#install-a-standalone-binary). The other examples assume the executable is on your `PATH` as `zepplens`. The built executable runs without Bun or Node.js.

### Connect and sync

**First sign-in.** If you already manage a compatible Zepp app credential, you can [connect without HAR or OAuth](docs/reference.md#connect-with-an-existing-zepp-credential). Otherwise the browser guide uses a HAR file. It can contain credentials. Keep it private, never attach it to an issue, and delete it after verification.

**US2 email sign-in is experimental.** See [terminal sign-in](docs/reference.md#experimental-us2-email-login) if you know your account uses US2. This option has only been tested offline and does not support EU accounts or MFA.

**Try it without signing in.** In the first-run guide, choose **Preview workouts** and select an unzipped Zepp `SPORT.csv`. See your latest 10K and browse the file in your browser. This temporary preview leaves your archive untouched. [Supported export format](docs/reference.md#preview-a-workout-export)

1. Run `zepplens setup --open` if you haven't already. Choose **Show me how** for browser instructions or **I have a HAR file** to skip ahead. You can also drop the file onto the welcome screen. Review the filename, choose **Verify connection**, then delete the original after verification. A valid saved session skips this step.
2. Choose 30 days, 365 days, all available history back to 2010, or a start date. Start the sync and choose **Open dashboard**. Longer imports save progress in batches.
3. Keep the terminal open while you browse. Press Ctrl+C to stop the dashboard. Your archive stays on disk.

Click **Sync** to refresh your local dashboard. Use the arrow beside it to import older history. Run `zepplens serve --open` to browse again. [Schedule updates](docs/reference.md#background-sync-without-a-resident-app) with your operating system if you prefer.

## Import without signing in

Run `zepplens serve --open` and choose **Imports**. Drop in a Zepp export ZIP containing one `SPORT.csv`, a TCX activity, a timed GPX track or an Apple Health `export.xml`. For an encrypted ZIP, extract `SPORT.csv` locally first. Review the workouts and choose **Save to this browser**.

Workouts and Insights combine these summaries with synced activities. Imports stay in the current browser profile at the same address and port. Clearing site data removes them. Keep the original exports because SQLite backups, CLI exports and MCP tools only cover the synced archive. [Formats and limits](docs/reference.md#local-dashboard)

## Ask your archive

For a local answer, start Ollama with an installed GGUF model. In **Insights**, review the summary, choose **Find local models**, select a model and click **Ask locally**. ZeppLens sends your question and the displayed summary to Ollama on this computer.

Connect a local MCP client to the same archive the dashboard reads. Try asking

> When did I last run at least 10 km? Check each year back to 2024, starting with the most recent. Give me the date, distance and pace. Flag any gaps that could hide a more recent run.

> Compare my sleep duration on nights after a run with other nights over the past four weeks. How many nights did you find in each group?

For clients that use `mcpServers`, replace the path with the absolute path to your executable.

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

The [nine read-only tools](docs/reference.md#mcp-configuration) can query synced data and check coverage. They cannot start a sync or change your archive. You can use the dashboard and exports without an AI assistant.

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

## Contributing

Run `bun run check` before submitting changes. Use synthetic data for examples and bug reports. Keep HAR files, account identifiers, health records and credentials out of issues, logs and commits.

[Contributor checks](docs/reference.md#verification) · [Architecture](docs/reference.md#architecture-and-privacy) · [Testing](docs/testing.md) · [Report a security issue](SECURITY.md) · [Landing page source](site/)

## Credits and license

ZeppLens is an independent community project inspired by [ZeppBridge](https://github.com/lingcang728/ZeppBridge). Its endpoint behavior informed the ZeppLens adapters, and ZeppLens adapted the band heart-rate wire-format interpretation from its MIT-licensed implementation. See the [MIT license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).

ZeppLens is unaffiliated with Zepp Health. Device readings and synced records can be incomplete or inaccurate. ZeppLens is not a medical device.
