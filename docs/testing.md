# Testing ZeppLens

Use the Bun version in [the version file](../.bun-version). Run these commands from a fresh source directory.

```sh
bun install --frozen-lockfile
bun audit
bun run check
bun run build:release:native
bun run check:release:native
```

The native smoke test uses an isolated archive. It exercises the compiled CLI, dashboard and read-only MCP tools. A passing build alone cannot establish that a real account connects on another platform.

## First connection

1. On a clean test profile, run `zepplens setup --open`. Check the browser selector, file picker, keyboard navigation and drag-and-drop. Use synthetic files for UI tests.
2. Check that empty files, malformed JSON and recordings with no requests fail locally. Removing a selected file must prevent verification. A failed verification must leave any previously saved account intact.
3. For an opt-in live test, follow the guide using your own account. Keep the HAR private and delete it after verification. Stop if your browser export lacks a usable session.
4. Choose **Sync recent data**, check the dashboard and close the process. Reopen setup and confirm a valid saved session skips import. Repeat sync and check for duplicates.
5. Check backup and restore with an isolated synthetic archive before relying on them. Never use your only copy for testing.

Record only the platform, build version, outcome and failing step. Report security issues through the [private reporting guide](../SECURITY.md).
