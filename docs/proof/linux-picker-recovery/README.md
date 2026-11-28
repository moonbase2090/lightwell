# Linux picker recovery proof

Source head: `896af6eacdeb024f0dd9864d877ee7aa838c5038`

Source tree: `b8a5c8b0b1e9cb624f0f3c031ea90c395a4b7a23`

A fresh Ubuntu 24.04 arm64 VM built this unmodified source with Rust 1.92.0 and Node.js 22 and exercised the portal and Zenity paths. The same GUI binary was checked by SHA-256 and exercised in fresh Ubuntu runtime VMs for the complete UI drive. The app selected a real Cargo workspace and displayed the literal `folder selection worked` from its source. All VMs were terminated after evidence retrieval.

| Case | Observed behavior | Captures |
| --- | --- | --- |
| Portal | Selected the fixture; Cancel and Escape preserved the workspace/source. | [Selection](portal/02-selection.png), [source](portal/03-source.png), [after Escape](portal/10-escape-final.png) |
| Zenity | With the portal unavailable, selected the fixture; Cancel and Escape stayed quiet. Inherited custom Zenity exit values were normalized by the app. | [Selection](zenity/02-selection.png), [source](zenity/03-source.png), [after Escape](zenity/10-escape-final.png) |
| KDialog | With the portal and Zenity unavailable, selected the fixture; Cancel and Escape stayed quiet. | [Source](kdialog/03-source.png), [after Escape](kdialog/10-escape-final.png) |
| Real display failure | Only the helper's display was unavailable. The empty and loaded app displayed the real Zenity error. Restoring the helper allowed retry and cleared the error. | [Empty error](display-failure/01-empty-display-error.png), [loaded error](display-failure/04-display-error.png), [after retry](display-failure/07-retry-final.png) |
| Portal disappearance | Killed the proof-owned portal frontend while its dialog was open. The app showed a retry error within five seconds and preserved its workspace/source. No automatic fallback opened. Retry selected the fixture and cleared the error. | [Error](portal-loss/05-portal-error.png), [after retry](portal-loss/07-retry-final.png), [after Escape](portal-loss/10-escape-final.png) |

The legacy desktop backend retained 1 old dialog(s) after the frontend crash. The drive recorded this and dismissed only those dialogs from this run before retry. No fallback picker opened automatically.

## Reproduce

Install the Linux desktop build prerequisites, D-Bus development package, Zenity, KDialog, GTK portal backend, Xvfb, xdotool, ImageMagick, Tesseract and Python 3. From the exact source checkout:

```sh
npm ci
npm run build
npm test
cargo test --release --locked -p lightwell-app --bin lightwell --features tauri/custom-protocol
G_MESSAGES_DEBUG=lightwell scripts/verify/linux-picker-backends.sh --release --features tauri/custom-protocol
npm run tauri:build -- --bundles deb,rpm
cargo tree --locked -i glib
cargo build --release --locked -p lightwell-cli
```

The GUI binary was copied before the CLI build because both use the same output filename. Its [SHA-256](gui-sha256.txt), [package hashes](package-sha256.txt), and [glib dependency tree](glib-tree.txt) are retained.

Create `$HOME/dialog-proof/Cargo.toml` with package name `dialog-proof`, version `0.0.0`, edition `2021`, and this `src/lib.rs`:

```rust
pub fn dialog_marker() -> &'static str {
    "folder selection worked"
}
```

Commit the fixture, then drive the copied GUI binary under a fresh display and bus for each case with the retained [interaction script](drive-picker-recovery.py):

```sh
for picker_case in portal zenity kdialog display-failure portal-loss; do
  GSETTINGS_BACKEND=memory GDK_BACKEND=x11 XDG_CURRENT_DESKTOP=GNOME LIBGL_ALWAYS_SOFTWARE=1 \
    xvfb-run -a --server-args='-screen 0 1440x900x24' dbus-run-session -- \
    python3 drive-picker-recovery.py "$picker_case" "$GUI_BINARY" "$PROOF_OUTPUT/$picker_case"
done
```

The drive checks the actual picker executable and visible source. It restricts only the app process's PATH and bus address for fallback cases. For the real display error, a launcher executes the installed Zenity binary with its display variables unset. The portal crash targets only the frontend PID resolved on the fresh proof session bus. It does not replace native app commands.

The portal-loss timing records when the first image containing the visible error was captured. OCR processing time is excluded. This is an observed upper bound in the functional drive, not a general performance guarantee.

## Cancellation compatibility

`xdg-desktop-portal-gtk` 1.15.1 uses response 2 for Escape/window close and generic failures with no distinct reason payload. Lightwell keeps responses 1 and 2 quiet to preserve dismissal. An ambiguous response 2 alone cannot identify a failure. The debug diagnostic is enabled with `G_MESSAGES_DEBUG=lightwell`; service disappearance and observable helper failures still return visible errors.

The [portal trace](portal-bus.txt), [portal debug output](portal-debug.txt), [crash trace](portal-loss-bus.txt), and [crash-case debug output](portal-loss-debug.txt) retain actual values. Fixture home paths are redacted in text logs. Screenshots are original window captures; separate OCR images are omitted.

## Regression and test evidence

- [Before](regressions-before.txt): four regressions failed on the prior implementation. Real headless Zenity and startup exit 1 returned quiet cancellation; portal name loss and process exit left requests waiting.
- [After](regressions-after-final.txt): all 15 focused Linux checks passed, including real Zenity, private real D-Bus service/name loss, bus disconnect and quiet response 1/2 controls.
- [Native tests](native-tests.txt) and [explicit backend checks](backend-tests.txt) retain the Ubuntu results. The explicit command runs the real Zenity test omitted from default runs and records its actual status and diagnostic.
- [Host workspace tests](workspace-tests-final.txt), [frontend tests](frontend-tests-final.txt), [doctor](doctor-final.txt), and [CLI smoke](cli-proof-final.txt) passed.
- [Required analysis](analysis.json) passed at the clean source head. One nonblocking coverage warning reports eight functions without matching coverage records.
- [Dependency policy](dependency-policy.txt) passed. No dependency packages or versions were added; the app directly references its existing GLib package for debug logging.

[Build environment](environment.txt), [runtime environment](runtime-environment.txt), [metadata](metadata.json), [Debian dependencies](deb-inspection.txt), and [RPM dependencies](rpm-inspection.txt) are retained. Text excerpts use stable package filenames and test-binary labels.
