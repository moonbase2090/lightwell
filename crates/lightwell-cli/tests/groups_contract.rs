use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};

const EXTRA_BLOCK: &str = "module:groups-fixture:crate root::extra";
static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);

struct Project(PathBuf);

impl Project {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "lightwell-cli-groups-{}-{}",
            std::process::id(),
            NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("src")).unwrap();
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"groups-fixture\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        )
        .unwrap();
        fs::write(root.join("src/lib.rs"), "pub mod extra;\n").unwrap();
        fs::write(root.join("src/extra.rs"), "pub fn extra() {}\n").unwrap();
        Self(root)
    }

    fn run(&self, arguments: &[&str], exit: i32) -> Output {
        let output = Command::new(env!("CARGO_BIN_EXE_lightwell"))
            .current_dir(&self.0)
            .args(arguments)
            .output()
            .unwrap();
        assert_eq!(
            output.status.code(),
            Some(exit),
            "arguments: {arguments:?}\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        output
    }

    fn json(&self, arguments: &[&str]) -> Value {
        serde_json::from_slice(&self.run(arguments, 0).stdout).unwrap()
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn groups_commands_create_edit_and_remove_what_the_desktop_app_shows() {
    let project = Project::new();
    assert_eq!(
        project.json(&["groups", "list"]),
        json!({ "schemaVersion": 1, "features": [], "groups": [] })
    );
    assert!(
        !project.0.join(".lightwell").exists(),
        "listing writes nothing"
    );

    let added = project.json(&["groups", "add", "Core", "engine"]);
    assert_eq!(added["groups"][0]["id"], "group:core-engine");

    let saved = project.json(&[
        "groups",
        "set-feature",
        "--group",
        "group:core-engine",
        "--name",
        "Extra module",
        "--block",
        EXTRA_BLOCK,
        "--description",
        "The extra module.",
        "--status",
        "ready",
    ]);
    assert_eq!(saved["features"][0]["id"], "feature:extra-module");
    assert_eq!(saved["features"][0]["memberIds"], json!([EXTRA_BLOCK]));
    assert_eq!(
        saved["groups"][0]["featureIds"],
        json!(["feature:extra-module"])
    );
    assert_eq!(project.json(&["groups", "list"]), saved);

    let renamed = project.json(&["groups", "rename", "group:core-engine", "Engine"]);
    assert_eq!(renamed["groups"][0]["label"], "Engine");

    let removed = project.json(&["groups", "rm-feature", "feature:extra-module"]);
    assert_eq!(removed["features"], json!([]));
    assert_eq!(removed["groups"][0]["featureIds"], json!([]));

    let gone = project.json(&["groups", "rm", "group:core-engine"]);
    assert_eq!(gone["groups"], json!([]));
}

#[test]
fn groups_commands_reject_bad_input_without_writing() {
    let project = Project::new();
    project.run(&["groups", "add", ""], 1);
    project.run(&["groups", "rm", "group:missing"], 1);
    project.run(&["groups", "set-feature", "--name", "X"], 2);
    project.run(&["groups", "wat"], 2);
    project.json(&["groups", "add", "One"]);
    let before = fs::read_to_string(project.0.join(".lightwell/groups.json")).unwrap();
    project.run(
        &[
            "groups",
            "set-feature",
            "--group",
            "group:one",
            "--name",
            "Ghost",
            "--block",
            "crate:not-there",
        ],
        1,
    );
    assert_eq!(
        fs::read_to_string(project.0.join(".lightwell/groups.json")).unwrap(),
        before
    );
}
