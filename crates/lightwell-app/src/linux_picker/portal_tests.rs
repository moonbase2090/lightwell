use super::{portal_folder_on, PortalError};
use dbus::blocking::Connection;
use dbus::channel::{MatchingReceiver, Sender};
use dbus::message::MatchRule;
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

const REQUEST_PATH: &str = "/org/freedesktop/portal/desktop/request/test";

struct Bus {
    daemon: Child,
    address: String,
}

impl Bus {
    fn start() -> Self {
        let mut daemon = Command::new("dbus-daemon")
            .args(["--session", "--nofork", "--print-address=1"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("the Linux portal tests require dbus-daemon");
        let mut address = String::new();
        BufReader::new(daemon.stdout.take().unwrap())
            .read_line(&mut address)
            .unwrap();
        assert!(!address.trim().is_empty());
        Self {
            daemon,
            address: address.trim().to_string(),
        }
    }

    fn stop(&mut self) {
        let _ = self.daemon.kill();
        self.daemon.wait().unwrap();
    }
}

impl Drop for Bus {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Clone, Copy)]
enum ServiceEnd {
    ReleaseName,
    Disconnect,
    BusDisconnect,
    Respond(u32),
}

fn portal_case(end: ServiceEnd) {
    let mut bus = Bus::start();
    let address = bus.address.clone();
    let (ready, service_ready) = mpsc::channel();
    let (seen, request_seen) = mpsc::channel();
    let (finish, finished) = mpsc::channel::<()>();
    let service = thread::spawn(move || {
        let connection = Connection::new_address(&address).unwrap();
        connection
            .request_name("org.freedesktop.portal.Desktop", false, true, false)
            .unwrap();
        let (handled, received) = mpsc::channel();
        connection.start_receive(
            MatchRule::new_method_call()
                .with_interface("org.freedesktop.portal.FileChooser")
                .with_member("OpenFile"),
            Box::new(move |message, connection| {
                let request = dbus::Path::new(REQUEST_PATH).unwrap();
                connection
                    .send(message.method_return().append1(request))
                    .unwrap();
                handled.send(()).unwrap();
                false
            }),
        );
        ready.send(()).unwrap();
        while received.try_recv().is_err() {
            connection.process(Duration::from_millis(100)).unwrap();
        }
        connection.channel().flush();
        match end {
            ServiceEnd::ReleaseName => {
                connection
                    .release_name("org.freedesktop.portal.Desktop")
                    .unwrap();
                seen.send(()).unwrap();
                let _ = finished.recv_timeout(Duration::from_secs(10));
            }
            ServiceEnd::Disconnect => {
                drop(connection);
                seen.send(()).unwrap();
            }
            ServiceEnd::BusDisconnect => {
                seen.send(()).unwrap();
                let _ = finished.recv_timeout(Duration::from_secs(10));
            }
            ServiceEnd::Respond(code) => {
                let mut values = dbus::arg::PropMap::new();
                values.insert(
                    "uris".into(),
                    dbus::arg::Variant(Box::new(Vec::<String>::new())),
                );
                connection
                    .send(
                        dbus::Message::new_signal(
                            REQUEST_PATH,
                            "org.freedesktop.portal.Request",
                            "Response",
                        )
                        .unwrap()
                        .append2(code, values),
                    )
                    .unwrap();
                connection.channel().flush();
                seen.send(()).unwrap();
                let _ = finished.recv_timeout(Duration::from_secs(10));
            }
        }
    });
    service_ready.recv_timeout(Duration::from_secs(5)).unwrap();
    let address = bus.address.clone();
    let (completed, result) = mpsc::channel();
    let client = thread::spawn(move || {
        let connection = Connection::new_address(&address).unwrap();
        completed.send(portal_folder_on(connection)).unwrap();
    });
    request_seen.recv_timeout(Duration::from_secs(5)).unwrap();
    if matches!(end, ServiceEnd::BusDisconnect) {
        bus.stop();
    }
    let outcome = result.recv_timeout(Duration::from_secs(3));
    drop(finish);
    bus.stop();
    service.join().unwrap();
    client.join().unwrap();
    let outcome = outcome.expect("the picker kept waiting after its portal finished");
    if matches!(end, ServiceEnd::Respond(_)) {
        assert_eq!(outcome.unwrap(), None);
        return;
    }
    let error = outcome.unwrap_err();
    match (end, error) {
        (ServiceEnd::BusDisconnect, PortalError::Unavailable(detail))
        | (ServiceEnd::BusDisconnect, PortalError::Interrupted(detail)) => {
            assert!(detail.contains("disconnected"), "{detail}");
        }
        (_, PortalError::Interrupted(detail)) => {
            assert!(detail.contains("portal disappeared"), "{detail}");
        }
        (_, error) => panic!("the active picker returned the wrong failure: {error:?}"),
    }
}

#[test]
fn releasing_the_portal_name_interrupts_the_pending_picker() {
    portal_case(ServiceEnd::ReleaseName);
}

#[test]
fn exiting_the_portal_process_interrupts_the_pending_picker() {
    portal_case(ServiceEnd::Disconnect);
}

#[test]
fn disconnecting_the_session_bus_interrupts_the_pending_picker() {
    portal_case(ServiceEnd::BusDisconnect);
}

#[test]
fn cancellation_responses_are_quiet_while_the_portal_stays_connected() {
    for code in [1, 2] {
        portal_case(ServiceEnd::Respond(code));
    }
}
