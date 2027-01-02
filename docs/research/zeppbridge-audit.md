# ZeppBridge reference audit

Audit date: 2026-09-01  
Reference: <https://github.com/lingcang728/ZeppBridge>

## Scope and reuse decision

September 4 update: the new integrations additionally inspected endpoint contracts and the band heart-rate decoder. The minute-byte/timezone interpretation is adapted implementation detail, not conceptual-only reuse; its MIT notice is retained in `THIRD_PARTY_NOTICES.md` and release output. Other adapters are independently written. Earlier scope statements below describe the initial September 1 audit.

ZeppBridge is the root of the product idea and a behavioral research source. ZeppLens is an independent implementation. This audit reviewed public documentation and repository structure; it did not copy source, schema, tests, fixtures, assets, or decoding code.

The upstream repository is MIT-licensed, but some distributed assets and adapted algorithms have separate notice obligations. Because ZeppLens currently reuses concepts only, its README must credit ZeppBridge as inspiration and link to it, but it must not call itself a fork or copy upstream notices as if upstream code were bundled. If later work proposes copying anything, implementation must stop until the exact material and license/notice consequences are recorded here.

## Observed behavior

- Product: local-first desktop archive for Zepp-cloud health data, with trends, backfill, export, backup/restore, CLI, and read-only MCP concepts.
- Data: raw provenance plus normalized SQLite records; source scope is preserved; missing, zero, not fetched, and unavailable are distinct; gaps are not interpolated.
- Authentication: an embedded Zepp login window reads session cookies, derives user/token metadata, probes allow-listed regional API hosts, and saves the token to the OS credential store. Manual token/HAR fallbacks exist.
- Sync: first sync defaults to 30 days, longer backfill is chunked/resumable, incremental sync overlaps by seven days, and fetch/parse/write coverage is tracked separately.
- CLI: stable exit codes, strict argument rejection, JSON-clean stdout, scheduling examples, status/sync/export/contract commands.
- HTTP: documented as loopback-only and read-only, with no CORS, bounded requests, and token protection when enabled.
- MCP: documented as stdio-only, network-free, bounded/read-only queries with `PRAGMA query_only`, and contracts for units/time zones/missing values. One security translation still says MCP is not implemented, which is a documentation-drift warning rather than evidence to inherit.
- Storage safety: WAL/foreign keys/migrations, cross-process writer coordination, pre-migration backup, checksummed snapshots, integrity checks, restore preview, rollback point, and rejection of newer schemas.
- Privacy: no automatic telemetry; credentials excluded from files/status; precise routes and identifiers excluded from AI handoff by default. The health database/backups are plaintext locally.
- Platforms: Windows x64 is primary; macOS Apple Silicon has CI plus limited contributor smoke evidence; Linux is not supported. Installers are unsigned/notarization-limited.
- Architecture: Rust shared core with Vue/Tauri, plus separate CLI/MCP binaries. UI, CLI, REST, and MCP call shared rules rather than duplicating data semantics.

## Decision matrix

| ZeppBridge behavior                      | adopt                | redesign                                                                    | omit               | reason                                                                                                                            | verification                                                         |
| ---------------------------------------- | -------------------- | --------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Local SQLite archive with raw provenance | Yes                  | In Bun `bun:sqlite`, external app-data path                                 | No                 | Enables reprocessing and honest origin tracking                                                                                   | Migration, integrity, provenance, and record-count tests             |
| Missing/zero/not-fetched distinction     | Yes                  | Canonical discriminated states in shared contracts                          | No                 | Health data must never manufacture observations                                                                                   | Domain, API, MCP, and component tests                                |
| One shared core behind all adapters      | Yes                  | Clean domain/application ports in TypeScript                                | No                 | Prevents semantic drift across CLI/HTTP/MCP/UI                                                                                    | Automated import-boundary test                                       |
| Embedded WebView login/cookie polling    | No                   | System browser plus short-lived loopback/manual callback                    | Yes                | Required shell-free delivery and smaller attack surface                                                                           | State/replay/timeout tests plus real sign-in record                  |
| Manual token/HAR import fallback         | HAR only             | Explicit in-memory, allow-listed browser/CLI handoff; no manual token entry | Manual token entry | Zepp has no verified loopback redirect; a user-exported HAR avoids password collection while retaining strict origin/probe checks | State/origin/replay/size/redaction tests plus live-account checklist |
| Regional host allow-list and probe       | Yes                  | Typed Zepp gateway with HTTPS-origin validation                             | No                 | Prevents credential exfiltration to arbitrary hosts                                                                               | Unit tests and opt-in live request                                   |
| Chunked/resumable coverage ledger        | Yes                  | Application use case and explicit stream outcomes                           | No                 | Separates empty cloud data from unsynced ranges                                                                                   | Integration tests with gaps/partial failures                         |
| Seven-day incremental overlap            | Conditional          | Make endpoint-specific and evidence-driven                                  | No                 | Useful dedupe safety, but not assumed universal                                                                                   | Recorded fixture/live comparison                                     |
| Stable CLI exit codes and clean stdout   | Yes                  | One `zepplens` command tree                                                 | No                 | Reliable automation and MCP protocol cleanliness                                                                                  | CLI contract tests                                                   |
| Separate desktop, CLI, MCP executables   | No                   | One compiled `zepplens` executable/subcommands                              | Yes                | Product requires one primary artifact                                                                                             | Compile/smoke tests on three targets                                 |
| Loopback read-only REST                  | Yes                  | Hosts dashboard/API together; mutations remain narrowly scoped              | No                 | Browser UI needs a local API without LAN exposure                                                                                 | Bind/Host/CORS/CSRF/route tests                                      |
| Read-only stdio MCP                      | Yes                  | Broader required tool surface with bounded schemas                          | No                 | Local automation without a network listener                                                                                       | JSON-RPC and SQLite query-only tests                                 |
| Checksummed backup and guarded restore   | Yes                  | Platform app-data paths and restart-safe restore                            | No                 | Avoids silent data loss                                                                                                           | Corruption, rollback, schema, count tests                            |
| Cross-process writer lock                | Yes                  | Minimal portable lock adapter around write use cases                        | No                 | CLI/serve/MCP may run concurrently                                                                                                | Contention and crash-release tests per OS                            |
| Tauri/Vue/Rust desktop shell             | No                   | Bun/React/local browser                                                     | Yes                | Explicit product non-goal and toolchain constraint                                                                                | Repository scan and dependency checks                                |
| Tray/15-minute resident process          | No                   | Document OS schedulers                                                      | Yes                | Avoids hidden resident shell behavior                                                                                             | Documentation check                                                  |
| Built-in updater/installer shell         | No                   | Version check plus archives/checksums                                       | Yes                | Lean developer/self-hoster distribution                                                                                           | Release archive verification                                         |
| AI clipboard/browser handoff             | No for first release | MCP/export provide model-readable access                                    | Yes                | Not required and expands privacy surface                                                                                          | Non-goal documented                                                  |
| Automatic feedback endpoint              | No                   | Local diagnostics only                                                      | Yes                | ZeppLens forbids new telemetry/hosted services                                                                                    | Network destination and secret scans                                 |
| Bilingual UI/docs                        | No initial promise   | Locale-correct dates/numbers; English docs first                            | Yes initially      | Avoid stale translation claims                                                                                                    | README limitation                                                    |
| Device catalogue/images                  | No initially         | Generic source-aware device labels                                          | Yes initially      | Assets/licensing and maintenance cost are nonessential                                                                            | Missing-device UI test                                               |
| GPX export                               | Conditional          | Only when verified route samples exist                                      | No                 | Required export honesty; no reconstructed tracks                                                                                  | Fixture/live route evidence                                          |

## Known reference limitations that affect ZeppLens

- Zepp APIs are undocumented and regional/account behavior needs live evidence.
- Upstream documentation contains at least one MCP-status inconsistency.
- Several payload/metric semantics remain raw/unverified upstream; ZeppLens must not infer them.
- Upstream macOS credential/sign-in evidence is limited and Linux is unsupported.
- Local databases and backups are plaintext unless the user supplies disk/OS encryption.
- The reference relies on embedded WebView cookie access, which ZeppLens deliberately cannot reproduce.

## Primary sources reviewed

- <https://github.com/lingcang728/ZeppBridge>
- <https://github.com/lingcang728/ZeppBridge/blob/main/docs/reference/architecture.md>
- <https://github.com/lingcang728/ZeppBridge/blob/main/docs/development/development.md>
- <https://github.com/lingcang728/ZeppBridge/blob/main/docs/reference/cli-and-mcp.md>
- <https://github.com/lingcang728/ZeppBridge/blob/main/docs/reference/security-and-privacy.md>
- <https://github.com/lingcang728/ZeppBridge/blob/main/LICENSE>
