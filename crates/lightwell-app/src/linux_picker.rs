use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(all(test, target_os = "linux"))]
#[path = "linux_picker/portal_tests.rs"]
mod portal_tests;

#[derive(Clone, Copy)]
enum Backend {
    Zenity,
    Kdialog,
}

impl Backend {
    fn name(self) -> &'static str {
        match self {
            Self::Zenity => "zenity",
            Self::Kdialog => "kdialog",
        }
    }

    fn command(self, executable: &Path) -> Command {
        let mut command = Command::new(executable);
        match self {
            Self::Zenity => {
                // GTK startup errors also exit 1. Reserve separate dismissal codes.
                command
                    .env("ZENITY_OK", "0")
                    .env("ZENITY_CANCEL", "10")
                    .env("ZENITY_ESC", "11")
                    .env("ZENITY_ERROR", "12")
                    .env("ZENITY_TIMEOUT", "13")
                    .env("ZENITY_EXTRA", "14");
                command.args([
                    "--file-selection",
                    "--directory",
                    "--title=Open a project folder",
                ]);
            }
            Self::Kdialog => {
                command.args([
                    "--getexistingdirectory",
                    ".",
                    "--title",
                    "Open a project folder",
                ]);
            }
        }
        command
    }

    fn cancelled(self, code: Option<i32>) -> bool {
        match self {
            Self::Zenity => matches!(code, Some(10 | 11)),
            Self::Kdialog => code == Some(1),
        }
    }
}

#[cfg(target_os = "linux")]
#[derive(Debug)]
enum PortalError {
    Unavailable(String),
    Interrupted(String),
}

#[cfg(target_os = "linux")]
pub fn pick_folder() -> Result<Option<PathBuf>, String> {
    match portal_folder() {
        Ok(selection) => Ok(selection),
        Err(PortalError::Unavailable(portal_error)) => fallback_folder([
            (Backend::Zenity, Path::new("zenity")),
            (Backend::Kdialog, Path::new("kdialog")),
        ])
        .map_err(|error| format!("{error} Desktop portal: {portal_error}")),
        Err(PortalError::Interrupted(error)) => Err(format!(
            "Could not finish choosing a folder. Try opening the folder picker again. {error}"
        )),
    }
}

fn fallback_folder(programs: [(Backend, &Path); 2]) -> Result<Option<PathBuf>, String> {
    let mut failures = Vec::new();
    for (backend, executable) in programs {
        let failure = match backend.command(executable).output() {
            Err(error) => format!("could not start ({error})"),
            Ok(output) if backend.cancelled(output.status.code()) => return Ok(None),
            Ok(output) if output.status.success() => match String::from_utf8(output.stdout) {
                Ok(path) => {
                    let path = path.strip_suffix('\n').unwrap_or(&path);
                    if !path.is_empty() {
                        return Ok(Some(PathBuf::from(path)));
                    }
                    "returned no folder".to_string()
                }
                Err(_) => "returned a folder path that is not valid UTF-8".to_string(),
            },
            Ok(output) => {
                let detail = String::from_utf8_lossy(&output.stderr);
                let detail: String = detail.trim().chars().take(240).collect();
                format!("failed ({status}): {detail}", status = output.status)
            }
        };
        failures.push(format!("{} {failure}", backend.name()));
    }
    Err(format!(
        "Could not open a folder picker. Install zenity or kdialog with your package manager, \
         or enable xdg-desktop-portal with the backend for your desktop. {}.",
        failures.join("; ")
    ))
}

#[cfg(target_os = "linux")]
fn portal_folder() -> Result<Option<PathBuf>, PortalError> {
    let connection = dbus::blocking::Connection::new_session()
        .map_err(|error| PortalError::Unavailable(error.to_string()))?;
    portal_folder_on(connection)
}

#[cfg(target_os = "linux")]
fn portal_folder_on(
    connection: dbus::blocking::Connection,
) -> Result<Option<PathBuf>, PortalError> {
    use dbus::arg::{PropMap, Variant};
    use dbus::blocking::BlockingSender;
    use dbus::message::MatchRule;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;

    static NEXT_REQUEST: AtomicU64 = AtomicU64::new(0);
    let (sender, responses) = mpsc::channel();
    let rule = MatchRule::new_signal("org.freedesktop.portal.Request", "Response")
        .with_sender("org.freedesktop.portal.Desktop");
    // Subscribe before OpenFile so a response arriving with its reply is not lost.
    connection
        .add_match(rule, move |response: (u32, PropMap), _, message| {
            if let (Some(path), Some(owner)) = (message.path(), message.sender()) {
                let _ = sender.send((owner.to_string(), path.to_string(), response));
            }
            true
        })
        .map_err(|error| PortalError::Unavailable(error.to_string()))?;
    let (owner_sender, owner_changes) = mpsc::channel();
    connection
        .add_match(
            MatchRule::new_signal("org.freedesktop.DBus", "NameOwnerChanged")
                .with_sender("org.freedesktop.DBus"),
            move |(name, previous, _next): (String, String, String), _, _| {
                if name == "org.freedesktop.portal.Desktop" && !previous.is_empty() {
                    let _ = owner_sender.send(previous);
                }
                true
            },
        )
        .map_err(|error| PortalError::Unavailable(error.to_string()))?;

    let mut options = PropMap::new();
    options.insert("directory".into(), Variant(Box::new(true)));
    options.insert("multiple".into(), Variant(Box::new(false)));
    options.insert(
        "handle_token".into(),
        Variant(Box::new(format!(
            "lightwell_{}",
            NEXT_REQUEST.fetch_add(1, Ordering::Relaxed)
        ))),
    );
    let message = dbus::Message::new_method_call(
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.FileChooser",
        "OpenFile",
    )
    .map_err(PortalError::Unavailable)?
    .append3("", "Open a project folder", options);
    let reply = connection
        .send_with_reply_and_block(message, Duration::from_secs(10))
        .map_err(|error| PortalError::Unavailable(error.to_string()))?;
    let owner = reply
        .sender()
        .ok_or_else(|| PortalError::Interrupted("The desktop portal returned no sender.".into()))?
        .to_string();
    let request: dbus::Path<'static> = reply
        .read1()
        .map_err(|error| PortalError::Interrupted(error.to_string()))?;

    loop {
        while let Ok((sender, path, (code, values))) = responses.try_recv() {
            if sender == owner && path == request.to_string() {
                if code == 2 {
                    glib::g_debug!(
                        "lightwell",
                        "Desktop portal response 2 has no distinct reason; keeping it quiet for legacy GTK dismissal compatibility."
                    );
                }
                return portal_selection(code, values).map_err(PortalError::Interrupted);
            }
        }
        if owner_changes.try_iter().any(|previous| previous == owner) {
            return Err(PortalError::Interrupted(
                "The desktop portal disappeared while choosing a folder.".into(),
            ));
        }
        connection
            .process(Duration::from_secs(60))
            .map_err(|error| PortalError::Interrupted(error.to_string()))?;
    }
}

#[cfg(target_os = "linux")]
fn portal_selection(code: u32, values: dbus::arg::PropMap) -> Result<Option<PathBuf>, String> {
    // Legacy GTK reports Escape and failures with the same code and payload.
    // Keep dismissal quiet; service disappearance is detected by its owner.
    match code {
        1 | 2 => return Ok(None),
        0 => {}
        _ => return Err("The desktop portal returned an invalid response.".into()),
    }
    let uris = values
        .get("uris")
        .and_then(|value| value.0.as_iter())
        .ok_or("The desktop portal returned no folder list.")?;
    let mut paths = Vec::new();
    for uri in uris {
        let path = uri
            .as_str()
            .and_then(|uri| url::Url::parse(uri).ok())
            .and_then(|uri| uri.to_file_path().ok())
            .ok_or("The desktop portal returned an unsupported folder location.")?;
        paths.push(path);
    }
    match paths.as_slice() {
        [] => Ok(None),
        [path] => Ok(Some(path.clone())),
        _ => Err("The desktop portal returned multiple folders; choose one folder.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use tempfile::TempDir;

    fn executable(root: &Path, name: &str, script: &str) -> PathBuf {
        let path = root.join(name);
        fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        path
    }

    #[test]
    fn missing_both_pickers_reports_the_missing_programs_and_remedy() {
        let root = TempDir::new().unwrap();
        let error = fallback_folder([
            (Backend::Zenity, &root.path().join("zenity")),
            (Backend::Kdialog, &root.path().join("kdialog")),
        ])
        .unwrap_err();
        assert!(error.contains("Install zenity or kdialog"), "{error}");
        assert!(error.contains("xdg-desktop-portal"), "{error}");
        assert!(error.contains("zenity could not start"), "{error}");
        assert!(error.contains("kdialog could not start"), "{error}");
    }

    #[test]
    fn a_present_but_non_executable_picker_is_a_launch_error() {
        let root = TempDir::new().unwrap();
        let zenity = root.path().join("zenity");
        fs::write(&zenity, "not executable").unwrap();
        fs::set_permissions(&zenity, fs::Permissions::from_mode(0o600)).unwrap();
        let error = fallback_folder([
            (Backend::Zenity, &zenity),
            (Backend::Kdialog, &root.path().join("kdialog")),
        ])
        .unwrap_err();
        assert!(error.contains("zenity could not start"), "{error}");
        assert!(error.contains("os error 13"), "{error}");
        assert!(error.contains("Install zenity or kdialog"), "{error}");
    }

    #[test]
    fn cancellation_does_not_try_another_picker() {
        for (backend, script) in [
            (
                Backend::Zenity,
                "echo 'unrelated warning' >&2; exit \"${ZENITY_CANCEL:-1}\"",
            ),
            (
                Backend::Zenity,
                "echo 'unrelated warning' >&2; exit \"${ZENITY_ESC:-1}\"",
            ),
            (Backend::Kdialog, "exit 1"),
        ] {
            let root = TempDir::new().unwrap();
            let cancelled = executable(root.path(), backend.name(), script);
            let next = match backend {
                Backend::Zenity => Backend::Kdialog,
                Backend::Kdialog => Backend::Zenity,
            };
            let unexpected = executable(root.path(), next.name(), "printf '/unexpected\\n'");
            assert_eq!(
                fallback_folder([(backend, &cancelled), (next, &unexpected)]),
                Ok(None)
            );
        }
    }

    #[test]
    fn kdialog_can_select_when_zenity_is_missing() {
        let root = TempDir::new().unwrap();
        let selected = root.path().join("folder with spaces ");
        let kdialog = executable(
            root.path(),
            "kdialog",
            &format!("printf '%s\\n' '{}'", selected.display()),
        );
        assert_eq!(
            fallback_folder([
                (Backend::Zenity, &root.path().join("zenity")),
                (Backend::Kdialog, &kdialog),
            ]),
            Ok(Some(selected))
        );
    }

    #[test]
    fn abnormal_exit_is_not_a_cancellation() {
        let root = TempDir::new().unwrap();
        let zenity = executable(root.path(), "zenity", "echo 'Picker failed' >&2; exit 2");
        let error = fallback_folder([
            (Backend::Zenity, &zenity),
            (Backend::Kdialog, &root.path().join("kdialog")),
        ])
        .unwrap_err();
        assert!(error.contains("Picker failed"), "{error}");
        assert!(error.contains("Install zenity or kdialog"), "{error}");
    }

    #[test]
    fn startup_exit_one_is_not_a_cancellation() {
        let root = TempDir::new().unwrap();
        let zenity = executable(
            root.path(),
            "zenity",
            "echo 'Cannot open display' >&2; exit 1",
        );
        let error = fallback_folder([
            (Backend::Zenity, &zenity),
            (Backend::Kdialog, &root.path().join("kdialog")),
        ])
        .unwrap_err();
        assert!(error.contains("Cannot open display"), "{error}");
        assert!(error.contains("Install zenity or kdialog"), "{error}");
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires Zenity; run explicitly in the native Linux verification drive"]
    fn real_zenity_without_a_display_is_not_a_cancellation() {
        let root = TempDir::new().unwrap();
        let headless = executable(
            root.path(),
            "headless-zenity",
            "unset DISPLAY WAYLAND_DISPLAY; export GDK_BACKEND=x11 LC_ALL=C; exec zenity \"$@\"",
        );
        let error = fallback_folder([
            (Backend::Zenity, &headless),
            (Backend::Kdialog, &root.path().join("kdialog")),
        ])
        .unwrap_err();
        eprintln!("Headless Zenity: {error}");
        assert!(error.to_lowercase().contains("open display"), "{error}");
        assert!(error.contains("zenity failed"), "{error}");
        assert!(error.contains("Install zenity or kdialog"), "{error}");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn portal_selection_decodes_a_local_folder_uri() {
        let mut values = dbus::arg::PropMap::new();
        values.insert(
            "uris".into(),
            dbus::arg::Variant(Box::new(vec![
                "file:///tmp/folder%20with%20spaces".to_string()
            ])),
        );
        assert_eq!(
            portal_selection(0, values),
            Ok(Some(PathBuf::from("/tmp/folder with spaces")))
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn portal_cancel_is_an_empty_selection() {
        assert_eq!(portal_selection(1, dbus::arg::PropMap::new()), Ok(None));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn legacy_portal_close_stays_quiet() {
        let mut values = dbus::arg::PropMap::new();
        values.insert(
            "uris".into(),
            dbus::arg::Variant(Box::new(Vec::<String>::new())),
        );
        assert_eq!(portal_selection(2, values), Ok(None));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn malformed_portal_response_is_not_a_cancellation() {
        assert!(portal_selection(0, dbus::arg::PropMap::new()).is_err());
        assert!(portal_selection(3, dbus::arg::PropMap::new()).is_err());
    }
}
