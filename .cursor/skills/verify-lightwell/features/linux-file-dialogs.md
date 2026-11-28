# Linux file dialogs

Run after changing the Linux desktop dependency stack or file-dialog backend. Build and exercise the exact revision in a clean Linux VM.

## Preconditions

- Rust 1.92 or newer, the Linux desktop build dependencies, and the D-Bus development package.
- A built desktop app with its production viewer embedded. Build the frontend, then run `cargo build --locked --release -p lightwell-app --features tauri/custom-protocol`.
- A desktop session with a working D-Bus session, an XDG desktop portal backend, and `zenity` for the fallback case. Xvfb drives also need a session bus whose activation environment includes the test display.
- The CLI doctor and baseline feature-map preconditions pass.

## Create a workspace

```sh
dialog_proof=$(mktemp -d)
mkdir -p "$dialog_proof/workspace/src" "$dialog_proof/config" "$dialog_proof/data" "$dialog_proof/cache"
printf '[package]\nname = "dialog-proof"\nversion = "0.0.0"\nedition = "2021"\n' > "$dialog_proof/workspace/Cargo.toml"
cat > "$dialog_proof/workspace/src/lib.rs" <<'RS'
pub fn dialog_marker() -> &'static str {
    "folder selection worked"
}
RS
```

Set `app_binary` to the absolute built desktop binary. Launch it from the desktop session:

```sh
env XDG_CONFIG_HOME="$dialog_proof/config" XDG_DATA_HOME="$dialog_proof/data" \
  XDG_CACHE_HOME="$dialog_proof/cache" "$app_binary"
```

## Portal drive

1. Choose **Choose project folder** in the empty app and capture the **Open a project folder** picker before accepting a folder. Select `$dialog_proof/workspace`.
2. Require the loaded workspace name `dialog-proof`. Inspect its source and require the literal `folder selection worked` marker.
3. Choose **Open project folder** in the loaded app and cancel the picker. Require the same workspace and source to remain visible, without a new error.
4. Retain the folder-picker and loaded-workspace screenshots. Confirm the portal handled the request using the session bus or portal service log; a fallback picker alone does not pass this case.

Record the actual response codes for both Cancel and Escape. Response 1 is cancellation. `xdg-desktop-portal-gtk` 1.15.1 also uses response 2 for Escape/window close, with the same payload as generic failures. Lightwell keeps that ambiguous result quiet to preserve dismissal behavior. Set `G_MESSAGES_DEBUG=lightwell` when launching the app to retain its debug diagnostic for response 2. Retain the trace and state this compatibility limit in the proof; loss of the portal service during a pending request must still report failure.

## Backend failure regressions

On Linux, run `scripts/verify/linux-picker-backends.sh --release --features tauri/custom-protocol`. It exercises the client over private real session buses and runs the real Zenity binary with its display unavailable. Require all checks to pass. The explicit invocation includes the native Zenity test that is ignored by the ordinary workspace test run.

### Portal disappearance

1. In a fresh session bus created for this proof, load the fixture through the portal and inspect its source. Open the picker again.
2. Query `org.freedesktop.DBus.GetConnectionUnixProcessID` for `org.freedesktop.portal.Desktop` on this session bus. Verify that the returned PID belongs to the portal frontend started for this proof, then kill only that process with `SIGKILL` to reproduce abrupt disappearance before it responds.
3. Require a visible retry error in the app within five seconds. Require the open-folder button to become usable, the same workspace and source marker to remain visible, and no fallback picker to open automatically.
4. If the desktop backend leaves its old dialog visible after the frontend dies, record it and dismiss only that proof-owned dialog. Retry through the portal, select the fixture, and require the error to clear. Cancel a subsequent picker and require quiet dismissal with the workspace and source preserved.

Retain the portal request, owner-loss signal, recovery timing and captures. A normal picker may remain open while the user chooses; disappearance of the service that handled its request must end the wait. The backend tests also cover release of the portal name while its process remains connected and loss of the session bus itself.

## Fallback drive

Close only the app started for this run. Use fresh config/data/cache directories for the next launch. Keep the display available and point this process at a missing session bus:

```sh
mkdir -p "$dialog_proof/fallback-config" "$dialog_proof/fallback-data" "$dialog_proof/fallback-cache"
env DBUS_SESSION_BUS_ADDRESS="unix:path=$dialog_proof/missing-bus" \
  XDG_CONFIG_HOME="$dialog_proof/fallback-config" XDG_DATA_HOME="$dialog_proof/fallback-data" \
  XDG_CACHE_HOME="$dialog_proof/fallback-cache" "$app_binary"
```

Repeat the open, source-marker and cancel checks. Require a visible fallback picker and a successfully loaded workspace despite the unavailable portal. Retain both screenshots and any error output.

When `kdialog` is installed, repeat with a per-process `PATH` that includes `kdialog` but excludes `zenity`. Keep other required commands, including Cargo, reachable. Require a visible directory picker, the same source marker and quiet cancellation.

## Picker startup failures

Use an isolated command directory for the app's `PATH`, with the required commands linked into it. Exclude both `zenity` and `kdialog` and point the app at a missing session bus. Do not change installed system programs.

1. From the empty app, choose **Choose project folder**. Require a visible error naming `zenity`, `kdialog` and the desktop portal, with instructions to install a picker or enable the portal backend. The button must remain usable.
2. Add a working picker link, select the fixture and open its source. Remove only the picker links from this isolated command directory. Choose **Open project folder** again. Require the actionable error while the current workspace and source marker remain visible.
3. Create a non-executable file named `zenity` in the isolated command directory. Retry and require a launch error rather than silent dismissal.
4. Restore the working picker link and retry. Require successful selection and no remaining error. Dismiss a subsequent picker and require no new error.

For a real display failure, keep the app's display available and replace only its isolated `zenity` link with a launcher that unsets `DISPLAY` and `WAYLAND_DISPLAY`, forces `GDK_BACKEND=x11`, and executes the installed Zenity binary. Exclude KDialog from this process's command directory and keep the portal unavailable. Require a visible display error, a usable retry button, and the same workspace and source. Restore the real helper and retry successfully. Exercise both Cancel and Escape; both must remain quiet even if Zenity writes unrelated warnings to stderr.

Retain the empty-app error, loaded-workspace error and successful-retry captures. A missing executable and a present executable that cannot start must both report failure; user dismissal must remain quiet.

The drive passes only when both picker paths load the expected workspace and cancellation preserves it. A compile-only result, a browser preview or a workspace loaded from preseeded recent history leaves this drive pending.

## Evidence and cleanup

Keep the revision, Rust version, commands and exit codes, selected glib/GTK versions, portal request evidence, picker/workspace screenshots and startup-failure captures. Scrub private paths before posting proof. Stop only the app, display, bus and VM created for this drive; retain the proof files.
