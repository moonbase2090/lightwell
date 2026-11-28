# Capture control discovery

Script head: `c1070195dbd84c627b9527c4429914148735ec2a`.

The source-inspector, theme and live-refresh captures locate the Modules button through recognized labels. The live-refresh map crop follows the view-control row and Feature groups heading. An initial fixture commit keeps Show changes out of its Git error state.

The final scripts ran on a fresh Ubuntu arm64 VM. Their transferred SHA256 values match the committed source. This change affects capture scripts and their test command, so the Linux executable was reused from the clean native build at `896af6eacdeb024f0dd9864d877ee7aa838c5038`. Its application tree matches the base commit `db1d1a79fa1a0984f7d09dc11ad71886a709d80c`; its SHA256 is `e1753a5063317d909f83ad83bd9e753f37b17ab379471d4b243a7ec4405740bf`. This proof does not claim a new desktop build. See [metadata](metadata.json) for versions, script hashes and image hashes.

Commands run on the source checkout:

```sh
npm ci --ignore-scripts
npm test
npm run build
node --test scripts/ci/capture-map-controls.test.mjs
bash -n scripts/ci/capture-source-inspector.sh scripts/ci/capture-theme-picker.sh scripts/ci/capture-live-refresh.sh
scripts/verify/doctor.sh
sc analyze --pack node --diff origin/main --budget-seconds 300 --format json
```

Native runner commands, with the runner root removed from paths:

```sh
timeout 240 dbus-run-session -- bash scripts/capture-source-inspector.sh lightwell-app results/source-inspector
timeout 240 dbus-run-session -- bash scripts/capture-theme-picker.sh lightwell-app results/theme-picker
timeout 240 dbus-run-session -- bash scripts/capture-live-refresh.sh lightwell-app results/live-refresh
timeout 240 dbus-run-session -- bash scripts/capture-live-refresh-negative.sh lightwell-app results/live-refresh-negative
node scripts/ocr-proof.mjs
```

The runner transferred the capture scripts without changing their contents. Each capture creates its own Xvfb display. The negative-control copy omits only the two writes that add `after.rs` and its module declaration; exit 1 while waiting for `after` is required. The [recorded OCR driver](ocr-proof.mjs) uses the runner's `/proof` directory and the same exported recognition functions as the click helper.

[Results](results.txt) record the native success lines and 410 passing frontend tests, including six helper tests. Source inspection verifies the editor target `src/lib.rs|43|9`. Theme captures check visible graph blocks in all four themes. The unchanged-source [negative control](negative-control.txt) must fail waiting for `after`. Live refresh requires the literal module labels before and after a source edit.

The [OCR cases](ocr-layout-cases.json) recognize the original native control frame, then translated and translated/scaled copies. The new click stays inside the visible Modules button in all three cases. The old `(805, 180)` click misses both moved cases. `ocr-moved.png` and `ocr-scaled-moved.png` are altered OCR inputs. All other PNGs are original native app captures.

The full Node analysis reports existing complexity and coverage failures on both the clean base and this head. Compile, tests and secrets pass, and there are zero new finding fingerprints. The analysis returns full-tree scope despite `--diff` and `--paths`; no gates were suppressed. [Base report](base-report.json), [head report](head-report.json) and [comparison](analysis-comparison.json) retain the full results with repository-relative paths. Lint, dependency and accessibility advisories are also retained there.

The proof VM was terminated and temporary transfer objects removed after the run.
