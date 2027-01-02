# First connection experiments

Tested on macOS ARM64 on 2026-12-11. The goal was to get a new user from an empty profile to useful data without a browser recording.

| Approach                                     | What the experiment established                                                                                                                                         | Remaining dependency                                                                               |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Browser redirect to localhost                | A synthetic issuer on a separate port redirected a browser to a temporary loopback receiver. The receiver matched the pending state and accepted the test response.     | A real issuer needs to authorize the application.                                                  |
| Zepp login page with a localhost destination | The public authorization page displayed the account login form for an unregistered test client. No credentials were submitted.                                          | The form alone proves neither app registration nor acceptance of the redirect.                     |
| Email sign-in (removed December 13)          | An unofficial client pinned to US2 passed offline tests. It was removed before public release because it imitated the official Zepp app and handled passwords.          | Not offered. HAR sign-in and existing app credentials remain.                                      |
| Existing app credential                      | A clean profile reached guided sync after a simulated Zepp verification, then reopened the saved connection. A real existing macOS connection passed the browser check. | A compatible user-managed credential is needed up front.                                           |
| Zepp personal data export                    | The local guide displayed synthetic workout rows, found the latest qualifying run and issued zero network requests while processing the file.                           | This is an offline preview. Export formats can vary and a real user export has yet to be verified. |

## Decision

The [Zepp authorization request](https://devopen.zepp.com/docs/authentication/authorization-flow) requires a registered client ID. Its documented parameters do not include a per-request redirect override. [Partner onboarding](https://devopen.zepp.com/docs/getting-started/partner-onboarding) calls for enterprise verification and a public HTTPS callback. No production handler accepts a browser login as evidence of account authorization.

For ongoing sync, the existing handoff now accepts a same-origin request to check a locally saved connection. It consumes the pending state before checking with Zepp, rotates the path on failure and requires separate sync consent. For users with no credential, the offline preview uses the [documented community SPORT.csv layout](https://github.com/gesaracino/amazfit2garmin) and [Zepp’s personal data export](https://www.zepp.com/privacy-support). It never writes to the authenticated archive.

## Regression checks

Run `bun test apps/zepplens/src/login-command.test.ts packages/http/src/auth/login-handoff-server.test.ts packages/contracts/src/sport-csv.test.ts`. These tests use synthetic data. They cover clean setup, restart, failed replacement, untrusted origins, replay, retry, sync consent and CSV validation.
