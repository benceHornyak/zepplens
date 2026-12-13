# Contributing to ZeppLens

Thanks for helping improve ZeppLens. Bug reports, fixes, documentation and tests are all welcome. For larger changes, open an issue first so we can agree on the approach before you write the code.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Protect health data

ZeppLens handles personal health records, so every contribution must stay free of real data:

- Never attach or commit HAR files, setup links, tokens, cookies, credentials, account or device identifiers, databases, backups, exports, logs or screenshots that show personal data.
- Use synthetic fixtures for tests, examples and bug reports. Use fictional values that cannot be traced to a real person or account.
- Report suspected security or privacy issues privately, as described in the [security policy](SECURITY.md). Do not open a public issue for them.

## Set up

Install the Bun version pinned in [.bun-version](.bun-version), then run the following from the repository root:

```sh
bun install --frozen-lockfile
bun run check
```

`bun run check` runs formatting, type checks, `bun test`, the architecture and repository policy checks and the secret scan. To run only the tests, use `bun test`. Fix formatting with `bun run format`.

If you change the dashboard, landing page or release tooling, also follow the relevant steps in the [testing guide](docs/testing.md). For example, run `bun run build:site` followed by `bun run check:site` (requires Node.js 22+ and Google Chrome) for site changes, or `bun run build:release:native` followed by `bun run check:release:native` for release changes.

The [architecture overview](docs/reference.md#architecture-and-privacy) and the [decision records](docs/adr/) explain how the code is organized.

## Pull requests

- Keep each pull request focused on one change and explain why it is needed.
- Add or update tests for any change in behavior.
- Update the documentation when commands, options or user-visible behavior change.
- Make sure `bun run check` passes locally. CI runs it on Linux, macOS and Windows.
- Confirm the privacy checklist in the pull request template.

Contributions are accepted under the [MIT license](LICENSE).
