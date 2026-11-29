# Release 0.1.36 preparation

Head `66ea9467839f5c3b2cb1267d5bcbc761f58811d1` updates the same eight release files as the preceding release preparation. The changelog covers the seven merged changes since v0.1.35. [Version invariants](version-invariants.json) verify that third-party lockfile data, the private-package flag and non-version metadata are preserved.

Commands run from the repository root:

```sh
npm ci --ignore-scripts
node_modules/.bin/tsx --test src/release-links.test.ts src/check-release-text.test.ts
npm run build
cargo test --workspace --locked
bash scripts/ci/test-release-checks.sh
cargo deny --log-level warn --all-features check
cargo metadata --locked --offline --no-deps --format-version 1
cargo build -p lightwell-cli --locked
target/debug/lightwell --version
scripts/ci/check-macos-minimum.sh target/debug/lightwell
scripts/verify/cli-extract-proof.sh <proof-directory>/extract.json
scripts/check-release-text.sh --root . --extra <proof-directory>/tag-notes.md
PATH="$PWD/node_modules/.bin:$PATH" sc analyze --pack node --diff origin/main --budget-seconds 300 --format json
```

macOS builds used SDK 26.5 and `MACOSX_DEPLOYMENT_TARGET=11.0`. The built CLI reports `lightwell 0.1.36` and has a macOS11.0 minimum. [Results](results.txt), [packaging checks](packaging-checks.txt), [checks](checks.json) and [metadata](metadata.json) retain the outputs and scope.

[Clean-base report](base-report.json), [head report](head-report.json) and [comparison](analysis-comparison.json) retain both full analysis results with repository-relative paths. Compile, tests and secrets pass. Existing complexity/coverage debt remains unchanged; there are zero new finding fingerprints. Diff selection still returns full-tree scope, and no gate was suppressed.

[Draft tag notes](tag-notes.md) are scanned release text for owner review. Windows native launch/folder-open/update validation is pending, and the owner must confirm dependency-alert status because the repository integration could not read it. No tag or release was created.
