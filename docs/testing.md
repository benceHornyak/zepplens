# Testing ZeppLens

Use the Bun version in [the version file](../.bun-version). Run these commands from a fresh source directory.

```sh
bun install --frozen-lockfile
bun audit
bun run check
bun run build:release:native
bun run check:release:native
bun run build:site
```

After building the site, run `bun run check:site` with Node.js 22+ and Google Chrome installed. Linux CI runs the same headless checks against the built site and demo using synthetic data.

The native smoke test uses an isolated archive. It exercises the compiled CLI, dashboard and read-only MCP tools. A passing build alone cannot establish that a real account connects on another platform.

## First connection

1. On a clean test profile, run `zepplens setup --open`. Check the browser selector, file picker, keyboard navigation and drag-and-drop. Use synthetic files for UI tests.
2. Check that empty files, malformed JSON and recordings with no requests fail locally. Removing a selected file must prevent verification. A failed verification must leave any previously saved account intact.
3. For an opt-in live test, follow the guide using your own account. Keep the HAR private and delete it after verification. Stop if your browser export lacks a usable session.
4. Choose **Sync recent data**, check the dashboard and close the process. Reopen setup and confirm a valid saved session skips import. Repeat sync and check for duplicates.
5. Check backup and restore with an isolated synthetic archive before relying on them. Never use your only copy for testing.

Record only the platform, build version, outcome and failing step. Report security issues through the [private reporting guide](../SECURITY.md).


## Offline dashboard checks

1. Open `dist/site/demo.html` offline. Check all years, a custom date range, a heatmap day, both card previews and a PNG download. Publish the entire `dist/site` directory together if hosting the demo.
2. With an isolated application directory, run `zepplens serve --open` without signing in. Import a synthetic ZIP with one SPORT.csv. Check that the summary appears after saving and reloading, that importing twice skips duplicates and that removal clears the library.
3. On loopback, check Ollama discovery and submission with a synthetic summary. Verify that a missing service gives a recoverable error. In LAN mode confirm that sync, Imports and local AI controls are absent.
