# Capture startup readiness

Script head: `cb7941177908c4c1d6d5364f6378c529afd78720`.

Live refresh now waits up to 60 seconds for recognized controls, stops if the app exits and retains the latest error in `controls.log`. Two additional tests distinguish the Modules word from its neighbors' midpoint and reject a Feature groups heading above the toolbar.

Commands on the source checkout:

```sh
npm ci --ignore-scripts
node --test scripts/ci/capture-map-controls.test.mjs
npm test
npm run build
scripts/verify/doctor.sh
sc analyze --pack node --diff origin/main --budget-seconds 300 --format json
```

The [results](results.txt) include 412 passing frontend/helper tests, build and doctor. The two [mutants](mutants.json) survive the original six-test suite and fail the new eight-test suite.

Native checks ran on a fresh Ubuntu arm64 VM with the exact transferred script hashes in [metadata](metadata.json). The Linux executable is reused from the clean build at `896af6eacdeb024f0dd9864d877ee7aa838c5038`; application sources and dependency lockfiles match that build. This PR changes capture code and tests.

Each drive runs `timeout 240 dbus-run-session -- bash scripts/capture-live-refresh.sh lightwell-app results/<case>` with its own Xvfb display. For the slow cases, the recorded [PATH wrapper](metadata-delay.sh) delays the first `cargo metadata` call and then executes the real Cargo command. The preceding script from `8b45296d` fails its one-shot lookup with a 20-second delay; the new script retries and reaches `before`, then `after`, with the same delay. With a 90-second delay, it fails at the 60-second control-readiness deadline and retains the last lookup diagnostic. These imposed delays test readiness and are not app performance measurements.

The normal capture also passes. A copy that omits only the two source writes adding `after` fails waiting for that label, as expected. All PNGs are original native captures. The proof VM is terminated and temporary transfer objects removed.

[Clean-base report](base-report.json), [head report](head-report.json) and [comparison](analysis-comparison.json) retain the analysis results with repository-relative paths. Compile, tests and secrets pass. The full Node gate retains existing complexity/coverage debt on both revisions, with no new finding fingerprints. Diff selection still returns full-tree scope; no gate was suppressed.
