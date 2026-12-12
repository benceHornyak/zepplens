# Launch checklist

Keep both repositories private during staging. A private GitHub Pages source can still produce a public site. The Pages workflow only runs for a public repository on main.

## Private staging

- Run the release workflow manually on the candidate commit. Verify the commit, all three native smoke checks and the SHA256SUMS ledger. Keep the two workflow artifacts together.
- Prepare one draft release for the version in the CLI. Attach the contents of the standalone artifact. Keep it in draft while reviewing distribution. Do not trigger another tag build over an existing draft.
- Stage the formula from the matching homebrew-tap artifact in the private tap. Its release URLs cannot work anonymously before publication.
- Review [runtime sources and notices](runtime.md). Reconcile reference versions and any transitive native code with the actual runtime, and verify availability of corresponding library sources, modifications and relinking materials for the selected distribution method. Running the application bundle with a separate Bun executable checks application portability only. It does not establish that the embedded runtime can be rebuilt or that distribution terms are satisfied.
- Before changing visibility, review all branches, release drafts, Actions logs and artifacts for private data. Remove expired candidates that should not become public.

## Source and demo launch

After the owner approves public visibility, make the source repository public. Enable private vulnerability reporting in Settings and test the [private form](https://github.com/benceHornyak/zepplens/security/advisories/new). Upload [social.png](../site/social.png) in Settings → General → Social preview.

Select GitHub Actions under Settings → Pages. Run the Landing page workflow on main. It tests and publishes only `dist/site`. Subsequent pushes to main repeat this process. Verify the [landing page](https://bencehornyak.github.io/zepplens/) and [sample dashboard](https://bencehornyak.github.io/zepplens/demo.html) signed out, then switch the repository homepage and README demo link to those URLs.

## Binary and tap launch

After the distribution review, verify the draft still targets the tested commit, then publish it. Download the public assets anonymously, verify checksums, and compare the two Homebrew archives with the staged formula. Follow the [tap instructions](reference.md#publishing-the-tap). Only advertise installation after a clean install and `brew test` succeed against the published URLs.
