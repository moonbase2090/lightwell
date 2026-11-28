# Linux folder picker error proof

Source head: `0ddc8e94be23a62993d081c3473be292d992b820`
Source tree: `bc82b8ad2a1525b445be1d1b200f50f1e0023115`

A fresh Ubuntu 24.04 arm64 VM built the unmodified source with Rust 1.92.0 and Node.js 22. The native app selected a real Cargo workspace, opened its source inspector, and displayed the literal `folder selection worked` in each backend case. The VM was terminated after the evidence was retrieved.

| Case | Observed result | Evidence |
| --- | --- | --- |
| Desktop portal | Native GTK portal selected the workspace; Cancel preserved the workspace and source. | [Selection](portal/03-selection.png), [source](portal/04-source.png), [after Cancel](portal/11-final.png) |
| Zenity | With the app's session bus unavailable, Zenity selected the workspace; Cancel preserved it. | [Selection](zenity/03-selection.png), [source](zenity/04-source.png), [after Cancel](zenity/11-final.png) |
| KDialog | With the app's session bus unavailable and Zenity absent from its PATH, KDialog selected the workspace; Cancel preserved it. | [Source after selection](kdialog/04-source.png), [after Cancel](kdialog/11-final.png) |
| No helper | With the portal unavailable and both helpers absent, the empty app displayed installation instructions. Retrying after making Zenity available loaded the workspace. | [Empty error](failures/02-empty-error.png), [source after retry](failures/04-source.png) |
| Failure after opening | Removing both helpers displayed an error and preserved the open workspace and source. A non-executable Zenity displayed a permission error. Restoring Zenity allowed another successful selection and cleared the error. | [Loaded error](failures/05-loaded-error.png), [spawn error](failures/06-spawn-error.png), [source after recovery](failures/08-retry-source.png), [after Cancel](failures/11-final.png) |

Each case checked the picker process executable, and checked that no picker remained visible after Cancel. Only the app process received the restricted PATH and missing session-bus address. No installed helper was modified. Screenshots are original window captures; separate OCR images are omitted.

## Commands

From the exact source checkout:

```sh
npm ci
npm run build
npm test
cargo test --release --locked -p lightwell-app --bin lightwell --features tauri/custom-protocol
npm run tauri:build -- --bundles deb,rpm
cargo tree --locked -i glib
cargo build --release --locked -p lightwell-cli
```

The GUI binary was copied before the CLI build because both binaries use the same output filename. Its SHA-256 is in [gui-sha256.txt](gui-sha256.txt). Debian and RPM dependency inspection confirmed the packaged Zenity dependency. [Package hashes](package-sha256.txt) use stable filename labels rather than generated versioned filenames.

The fixture contains a `Cargo.toml` for `dialog-proof` and this `src/lib.rs`:

```rust
pub fn dialog_marker() -> &'static str {
    "folder selection worked"
}
```

Install GTK, WebKitGTK, a GTK portal backend, Zenity, KDialog, Xvfb, xdotool, ImageMagick, Tesseract and Python 3. Put the fixture at `$HOME/dialog-proof` and run the retained [interaction script](drive-picker-errors.py) under a fresh X11 display and session bus for each case:

```sh
for picker_case in portal zenity kdialog failures; do
  GSETTINGS_BACKEND=memory GDK_BACKEND=x11 XDG_CURRENT_DESKTOP=GNOME LIBGL_ALWAYS_SOFTWARE=1 \
    xvfb-run -a --server-args='-screen 0 1440x900x24' dbus-run-session -- \
    python3 drive-picker-errors.py "$picker_case" "$GUI_BINARY" "$PROOF_OUTPUT/$picker_case"
done
```

The script drives visible windows and checks visible text. It does not replace the app's native commands or picker processes.

## Other validation

- [UI regression before the fix](ui-regression-before.txt): the empty and loaded error assertions failed because no alert appeared.
- [UI regressions after the fix](ui-regression-final.txt): all 17 app-shell checks passed, including selection, quiet cancellation and visible errors. These browser checks simulate native IPC responses; the VM cases above exercise the actual native boundary.
- [Host workspace tests](workspace-tests.txt): 245 passed, one existing ignored test.
- [Linux protocol and process tests](linux-protocol-tests.txt): eight passed.
- [Native Linux tests and frontend tests](native-tests.txt): see the recorded test output.
- [Analysis result](analysis.json): required gates passed at the source head. One coverage warning remains because three analyzed functions had no matching coverage records.
- Formatting, frontend build, dependency policy, CLI extraction smoke, and release-text checks passed.

[Environment](environment.txt), [metadata](metadata.json), [glib dependency tree](glib-tree.txt), [Debian inspection](deb-inspection.txt), and [RPM inspection](rpm-inspection.txt) are retained alongside the screenshots. Full private working directories and infrastructure metadata are omitted.
