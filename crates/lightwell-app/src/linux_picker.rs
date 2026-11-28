use std::path::{Path, PathBuf};
use std::process::Command;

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
}

#[cfg(target_os = "linux")]
pub fn pick_folder() -> Result<Option<PathBuf>, String> {
    match portal_folder() {
        Ok(selection) => Ok(selection),
        Err(portal_error) => fallback_folder([
            (Backend::Zenity, Path::new("zenity")),
            (Backend::Kdialog, Path::new("kdialog")),
        ])
        .map_err(|error| format!("{error} Desktop portal: {portal_error}")),
    }
}

fn fallback_folder(programs: [(Backend, &Path); 2]) -> Result<Option<PathBuf>, String> {
    let mut failures = Vec::new();
    for (backend, executable) in programs {
        let failure = match backend.command(executable).output() {
            Err(error) => format!("could not start ({error})"),
            Ok(output) if output.status.code() == Some(1) => return Ok(None),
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
fn portal_folder() -> Result<Option<PathBuf>, String> {
    use dbus::arg::{PropMap, Variant};
    use dbus::blocking::Connection;
    use dbus::message::MatchRule;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;

    static NEXT_REQUEST: AtomicU64 = AtomicU64::new(0);
    let connection = Connection::new_session().map_err(|error| error.to_string())?;
    let (sender, responses) = mpsc::channel();
    let rule = MatchRule::new_signal("org.freedesktop.portal.Request", "Response")
        .with_sender("org.freedesktop.portal.Desktop");
    // Subscribe before OpenFile so a response arriving with its reply is not lost.
    connection
        .add_match(rule, move |response: (u32, PropMap), _, message| {
            if let Some(path) = message.path() {
                let _ = sender.send((path.to_string(), response));
            }
            true
        })
        .map_err(|error| error.to_string())?;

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
    let proxy = connection.with_proxy(
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        Duration::from_secs(10),
    );
    let (request,): (dbus::Path<'static>,) = proxy
        .method_call(
            "org.freedesktop.portal.FileChooser",
            "OpenFile",
            ("", "Open a project folder", options),
        )
        .map_err(|error| error.to_string())?;

    loop {
        while let Ok((path, (code, values))) = responses.try_recv() {
            if path == request.to_string() {
                return portal_selection(code, values);
            }
        }
        connection
            .process(Duration::from_secs(60))
            .map_err(|error| error.to_string())?;
    }
}

#[cfg(target_os = "linux")]
fn portal_selection(code: u32, values: dbus::arg::PropMap) -> Result<Option<PathBuf>, String> {
    // Some backends report Escape as "other" rather than "cancelled".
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
        let root = TempDir::new().unwrap();
        let zenity = executable(root.path(), "zenity", "exit 1");
        let kdialog = executable(root.path(), "kdialog", "printf '/unexpected\\n'");
        assert_eq!(
            fallback_folder([(Backend::Zenity, &zenity), (Backend::Kdialog, &kdialog)]),
            Ok(None)
        );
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
        let zenity = executable(
            root.path(),
            "zenity",
            "echo 'Cannot open display' >&2; exit 2",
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
    fn portal_dismissal_is_an_empty_selection() {
        for code in [1, 2] {
            assert_eq!(portal_selection(code, dbus::arg::PropMap::new()), Ok(None));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn malformed_portal_response_is_not_a_cancellation() {
        assert!(portal_selection(0, dbus::arg::PropMap::new()).is_err());
        assert!(portal_selection(3, dbus::arg::PropMap::new()).is_err());
    }
}
