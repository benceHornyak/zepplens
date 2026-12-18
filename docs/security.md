# Security and privacy model

## Assets and boundaries

Zepp credentials, raw source payloads, normalized health observations, exports, and backups are sensitive local assets. The trust boundary is one operating-system user account. ZeppLens does not make a local multi-user or compromised-host security claim.

The only intentional remote connection is from explicit login verification or `sync` to the credential's validated regional Zepp HTTPS origin. The dashboard binds to `127.0.0.1` by default; the user can explicitly bind it to all IPv4 interfaces for trusted-LAN access. MCP uses stdio and opens no listener. There is no telemetry, hosted relay, analytics endpoint, CDN, or auto-update request.

## Authentication

- Login accepts credentials only from successful requests to exact allow-listed HTTPS Zepp/Huami API origins.
- Browser handoff uses randomized, expiring, one-use state; exact Host and same-origin browser metadata; bounded request bodies; cancellation; and replay rejection.
- Guided setup can retry a rejected verification using a fresh state within the original time limit. After verification, a separate local action URL allows explicit sync, progress checks and completion. Starting a sync rotates that URL. The dashboard can open only after sync succeeds and the setup listener stops.
- `setup --open` verifies an existing connection before opening the guide. On success the local server disables file submission and binds sync to the verified account. Reloading the private setup URL resumes the current step. Keep that URL private until the listener closes.
- ZeppLens never asks for, receives or handles a Zepp password. A HAR file is the only sign-in method, and HAR files are not copied or retained. A HAR recorded while signing in can contain the email and password, so the guide recommends recording after sign-in and deleting the file afterwards.
- **Check connection** accepts a same-origin POST on a one-use localhost path and verifies the local store. A browser redirect cannot authorize sync. No secret is accepted in the URL. The offline workout preview parses the selected CSV in the browser without posting its contents.
- `--credential-stdin` accepts a single bounded JSON line from a trusted credential provider. ZeppLens checks the regional origin and archive account, verifies the credential with Zepp, and uses the native store. Protect the upstream command and its output. Never put credential values in arguments or shell history.
- Credentials are verified before saving and rolled back if replacement persistence fails or cancellation wins.
- Native OS secret storage is the default. The macOS standalone path uses the built-in Keychain tools with stdin-only, no-echo prompting. Because the system prompt accepts at most 128 bytes, the credential is base64-encoded into sub-limit generation-scoped items and committed last through a versioned SHA-256 manifest. Partial or altered generations fail closed. Windows and Linux use Bun Secrets. Keychain items are created through `/usr/bin/security`, which can then read them without a prompt, so any process running as the same macOS user can read the token. This matches the one-user trust boundary above. The Keychain protects against other users and offline disk access, not against malware running in your session. The encrypted-file fallback is explicit, uses PBKDF2-HMAC-SHA-256 with 600,000 iterations and AES-256-GCM, and never becomes plaintext automatically. Its passphrase is read only from piped standard input: at most 1024 bytes including the trailing newline, valid UTF-8, exactly one line, and at least 16 UTF-8 bytes after the trailing newline is removed.
- Logs and normal output exclude credentials, cookies, account identifiers, raw responses, precise locations, and native-store values.

## Local HTTP

The server binds to loopback unless `--host 0.0.0.0` is explicitly supplied. It accepts only exact Host authorities derived from the machine's current local IPv4 interfaces, requires a matching Origin when one is present, restricts LAN access to GET/HEAD, and applies CSP, `nosniff`, no-store API caching, and no-cache HTML. Forwarded headers such as `X-Forwarded-Host` and `Forwarded` are ignored, not honoured: the Host check always uses the request's own Host header, so a forwarded value can neither widen nor replace the allowed authorities. Hostname aliases are not accepted either, so `http://localhost:<port>` receives `403 Forbidden`; use the printed `http://127.0.0.1:<port>` address.

On loopback, sync and Ollama POST requests require a matching Origin, JSON content type and any configured API token. Sync writes to the archive and contacts Zepp. Ollama requests use a fixed loopback address without redirects. Use a trusted local service. Asking sends the displayed aggregate summary and question to that service.

The import library uses IndexedDB. Anyone using the same browser profile and origin can see saved summaries, including after a change of Zepp account. Clear imports before sharing the profile or switching accounts. Raw files and GPX routes are not saved by the importer. Downloaded cards and original exports remain on disk until you delete them.

LAN mode does not add transport encryption. Without `--api-token-stdin`, anyone who can reach the selected port can read the dashboard and normalized health APIs; passing `--api-token-stdin` reads a single-line UTF-8 bearer token (>= 32 bytes, <= 1024 bytes) from piped stdin and requires `Authorization: Bearer <token>` on `/api/v1/*` (`401 Unauthorized` with `WWW-Authenticate: Bearer` otherwise), with the embedded SPA holding any entered token in page memory only (never `localStorage`, `sessionStorage`, or cookies). Even with a bearer token, HTTP traffic can be observed by an attacker controlling the local network. Use LAN mode only on a trusted network behind the operating-system firewall, do not expose or forward the port to the internet, and stop the process after use.

## Storage and recovery

SQLite foreign keys and integrity checks run around migration and restore. Existing databases receive a checksummed pre-migration snapshot. Restore validates checksum, schema, integrity, and table counts before replacement, creates a rollback snapshot, and restores the previous database if post-swap validation fails. Query adapters apply SQLite `query_only` immediately and tests prove writes are rejected.

The database contains raw provenance so normalization can be audited. UI, export, and MCP return normalized records only. Files are owner-only where the operating system provides POSIX permissions. Full-disk encryption remains the user's responsibility.

## Known limits

- A malicious or already compromised user session can read that user's health data and invoke their credential store.
- HAR export is intrinsically sensitive; the user must control and delete the original file.
- Zepp endpoints are undocumented, so strict parsers can stop working as upstream behavior changes.
- Bun Secrets is experimental. CI tests saving, reading and deleting a synthetic secret on each platform. The compiled macOS Keychain path has also been tested with a live account.
- The macOS artifact is ad-hoc signed to repair Bun's malformed compiled signature, but it is not Developer ID signed or notarized. Windows/Linux artifacts are not publisher-signed.

Report vulnerabilities as described in [SECURITY.md](../SECURITY.md). Do not attach a real HAR, token, cookie, account identifier, database, backup, export, or health screenshot to a public issue.
