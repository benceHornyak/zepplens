# Launch checklist

Keep both repositories private during staging. A private GitHub Pages source can still produce a public site. The Pages workflow only runs for a public repository on main.

## Before changing visibility

1. Turn on **Keep my email addresses private** and **Block command line pushes that expose my email** in GitHub's email settings. Merges made in the GitHub web UI otherwise use the account's primary email.
2. Merge the launch changes to main and wait for CI on all three platforms.
3. Delete any old `v0.1.0` draft release, including the draft built before the launch changes. Its tag target is not on main.
4. Create the tag on the main commit: `gh api repos/benceHornyak/zepplens/git/refs -f ref=refs/tags/v0.1.0 -f sha=<main sha>`. The Release artifacts workflow builds all three binaries, runs the native smoke checks and creates a new draft. If a release for the tag already exists, the workflow leaves it alone.
5. Download the draft assets and run `shasum -a 256 -c SHA256SUMS`. Smoke-test the macOS binary. Paste the curated release notes.
6. Copy `Formula/zepplens.rb` from that run's `homebrew-tap` artifact into the private tap. A local rebuild can have different hashes.
7. Review all branches, release drafts, Actions logs and artifacts for private data. Delete merged feature branches.
8. Repository settings: allow squash merges only, turn on automatic branch deletion, turn off Projects, set the homepage to `https://bencehornyak.github.io/zepplens/`, and upload [social.png](../site/social.png) under Settings → General → Social preview.

## Source and demo launch

After the owner approves public visibility:

1. Make the source repository public.
2. Immediately enable private vulnerability reporting (`gh api -X PUT repos/benceHornyak/zepplens/private-vulnerability-reporting`), Dependabot alerts and secret scanning push protection. Test the [private form](https://github.com/benceHornyak/zepplens/security/advisories/new).
3. Add a ruleset for main that requires a pull request and the three CI checks and blocks force pushes and deletion. Add a tag ruleset that protects `v*`.
4. Select GitHub Actions under Settings → Pages. Run the Landing page workflow on main with `gh workflow run pages.yml`. Verify the [landing page](https://bencehornyak.github.io/zepplens/) and [demo](https://bencehornyak.github.io/zepplens/demo.html) while signed out.

## Binary and tap launch

1. Publish the draft release. The tag already exists, so publishing does not start another build.
2. Make the tap repository public.
3. While signed out, download the public assets, verify checksums and compare both Homebrew archives with the formula.
4. Run `brew install bencehornyak/tap/zepplens` and `brew test bencehornyak/tap/zepplens` against the published URLs.
5. Releases built after the repository is public carry build provenance. From v0.1.1 onward, check `gh attestation verify` on one asset.
6. Do a final signed-out pass over the README images, links and release page.

The runtime source for each binary release is mirrored and tagged in the maintainer's account. See [runtime sources](runtime.md). When Bun is upgraded, fork or update the mirrors and tag the new revisions before releasing.
