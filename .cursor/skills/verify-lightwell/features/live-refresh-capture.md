# Live map refresh capture

The built Linux desktop app displays a newly added Rust module without reopening the workspace.

## Preconditions

- Build the Tauri app for Linux.
- Install Node.js, Xvfb, xdotool, ImageMagick and `tesseract-ocr`.
- Run from the repository root. The helper creates its own display and isolated application data and configuration.

## Drive

```sh
scripts/ci/capture-live-refresh.sh <app-binary> /tmp/lightwell-verify-$RUN_ID/proof/live-refresh
```

The helper uses a 1280 by 850 window with the default pane layout. Each fixture has an initial Git commit to keep Show changes out of its error state. `capture-map-controls.mjs` recognizes the full window and finds the Atlas and Files labels on the same row. When borders prevent recognition, it locates Show changes and retries that row as a single OCR line with a lower brightness cutoff for the dim default controls. Long button borders are removed before recognition. It clicks the Modules label between Atlas and Files, or their midpoint when borders obscure Modules. Source-inspector and theme captures use the same discovery. Missing or ambiguous control rows fail instead of clicking a guessed coordinate.

Live refresh polls recognized view controls for up to 60 seconds before clicking Modules. It stops if the app exits and retains the latest lookup error in `controls.log`; a missing row fails with its attempt count and last diagnostic. It then waits for the fixture crate, searches for `before` to bring the Rust modules into scope, then adds `after.rs` and its module declaration. It waits for each label in a map crop bounded by the recognized view controls and Feature groups heading. A separate pass with a lower brightness cutoff finds the dim footer heading. Toolbar movement does not require updating a crop origin.

Text recognition excludes search results, summary counts and the source inspector. A changed counter or a repaint cannot satisfy the module-label assertion. Each phase has a bounded wait. Exit `0` requires both literal module labels and a screenshot of at least 800 by 500 pixels.

## Evidence

Retain `controls.log`, `controls.png`, `controls-ocr.png`, `controls.tsv`, focused `*-row-ocr.png` and `*-row.tsv` files when produced, `ready.png`, `before.png`, `after.png`, their recognized text, `*-bounds.tsv` and `*-footer.tsv` files, and `app.log`. Source-inspector and theme captures also retain their control-discovery images and TSV. Success prints `The built app showed module before, then module after following a Rust source edit.` CI uploads diagnostics on failure as well as success.

Run `node --test scripts/ci/capture-map-controls.test.mjs` for moved and resized control rows, obscured labels, rejected ambiguous rows, and map bounds that exclude source and footer text. Native capture proof must also exercise real OCR and clicks; word-box tests alone do not prove recognition.

A negative control that leaves the fixture source unchanged must time out waiting for `after`. This checks that a repaint alone cannot pass the capture.

For startup changes, delay the first real `cargo metadata` call until the window has been visible for more than eight seconds. The old one-shot capture must fail, while the polled capture must reach both module labels after multiple lookup attempts. A window that never supplies controls must fail at the readiness deadline with retained diagnostics.
