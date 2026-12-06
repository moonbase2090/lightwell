use lightwell_core::{commit_project_note, project_note_git_status, NotesGitStatus};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::atomic::{AtomicUsize, Ordering},
};
static NEXT: AtomicUsize = AtomicUsize::new(0);
struct F(PathBuf);
impl F {
    fn new() -> Self {
        let f = Self(std::env::temp_dir().join(format!(
            "notes-peer-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        )));
        fs::create_dir_all(&f.0).unwrap();
        f.git(&["init", "-q"]);
        for (k, v) in [
            ("user.name", "Note Test"),
            ("user.email", "notes@example.invalid"),
            ("commit.gpgsign", "false"),
            ("core.hooksPath", "/dev/null"),
        ] {
            f.git(&["config", k, v]);
        }
        f.save("base");
        fs::write(f.0.join("unrelated.txt"), "base\n").unwrap();
        f.git(&["add", "."]);
        f.git(&["commit", "-qm", "Base"]);
        f
    }
    fn git(&self, args: &[&str]) -> String {
        let o = Command::new("git")
            .arg("-C")
            .arg(&self.0)
            .args(args)
            .output()
            .unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8(o.stdout).unwrap()
    }
    fn save(&self, text: &str) {
        fs::create_dir_all(self.0.join(".lightwell")).unwrap();
        fs::write(self.0.join(".lightwell/notes.json"),serde_json::to_vec_pretty(&serde_json::json!({"schemaVersion":1,"notes":{"first":{"text":text,"sourceFingerprint":"fp"}}})).unwrap()).unwrap();
    }
    fn commit(&self) -> Result<lightwell_core::NoteCommitResult, String> {
        let NotesGitStatus::Ready { revision, .. } = project_note_git_status(&self.0, "first")
        else {
            panic!("not ready")
        };
        commit_project_note(&self.0, "first", &revision, "selected", "fp")
    }
}
impl Drop for F {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn unfinished_merge_is_not_completed_by_note_action() {
    let f = F::new();
    f.git(&["checkout", "-qb", "other"]);
    fs::write(f.0.join("other.txt"), "branch content\n").unwrap();
    f.git(&["add", "other.txt"]);
    f.git(&["commit", "-qm", "Other"]);
    f.git(&["checkout", "-q", "-"]);
    fs::write(f.0.join("ours.txt"), "ours\n").unwrap();
    f.git(&["add", "ours.txt"]);
    f.git(&["commit", "-qm", "Ours"]);
    f.git(&["merge", "--no-commit", "other"]);
    f.save("selected");
    let before = f.git(&["rev-parse", "HEAD"]);
    let result = f.commit();
    println!(
        "merge action result: {result:?}; parents={} committed-other={}",
        f.git(&["log", "-1", "--format=%P"]),
        f.git(&["ls-tree", "--name-only", "HEAD", "other.txt"])
    );
    assert!(
        result.is_err(),
        "note action completed pending merge and omitted incoming other.txt"
    );
    assert_eq!(f.git(&["rev-parse", "HEAD"]), before);
}
#[test]
#[cfg(unix)]
fn hook_cannot_silently_add_unrelated_content_to_note_commit() {
    use std::os::unix::fs::PermissionsExt;
    let f = F::new();
    fs::create_dir(f.0.join("hooks")).unwrap();
    let p = f.0.join("hooks/pre-commit");
    fs::write(
        &p,
        "#!/bin/sh\nprintf 'hook staged\\n' > unrelated.txt\ngit add unrelated.txt\n",
    )
    .unwrap();
    fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
    f.git(&["config", "core.hooksPath", "hooks"]);
    f.save("selected");
    let result = f.commit();
    println!(
        "hook action result: {result:?}; committed unrelated={}",
        f.git(&["show", "HEAD:unrelated.txt"])
    );
    if result.is_ok() {
        assert_eq!(
            f.git(&["show", "HEAD:unrelated.txt"]),
            "base\n",
            "unrelated hook changes included despite only-this-note promise"
        );
    }
}
#[test]
fn selected_commit_preserves_unrelated_conflict() {
    let f = F::new();
    f.git(&["checkout", "-qb", "other"]);
    fs::write(f.0.join("unrelated.txt"), "other\n").unwrap();
    f.git(&["commit", "-qam", "Other"]);
    f.git(&["checkout", "-q", "-"]);
    fs::write(f.0.join("unrelated.txt"), "ours\n").unwrap();
    f.git(&["commit", "-qam", "Ours"]);
    let o = Command::new("git")
        .arg("-C")
        .arg(&f.0)
        .args(["merge", "other"])
        .output()
        .unwrap();
    assert!(!o.status.success());
    let before = f.git(&["rev-parse", "HEAD"]);
    f.save("selected");
    let result = f.commit();
    println!("unrelated conflict result: {result:?}");
    assert!(
        result.is_err(),
        "note action completed a merge with unresolved unrelated conflict"
    );
    assert_eq!(f.git(&["rev-parse", "HEAD"]), before);
}

fn tree(root: &std::path::Path) -> std::collections::BTreeMap<PathBuf, Option<Vec<u8>>> {
    fn walk(
        root: &std::path::Path,
        p: &std::path::Path,
        out: &mut std::collections::BTreeMap<PathBuf, Option<Vec<u8>>>,
    ) {
        for e in fs::read_dir(p).unwrap() {
            let p = e.unwrap().path();
            let key = p.strip_prefix(root).unwrap().to_owned();
            if p.is_dir() {
                out.insert(key, None);
                walk(root, &p, out);
            } else {
                out.insert(key, Some(fs::read(p).unwrap()));
            }
        }
    }
    let mut out = std::collections::BTreeMap::new();
    walk(root, root, &mut out);
    out
}
#[test]
fn marker_free_unmerged_index_rejects_with_entire_tree_unchanged() {
    let f = F::new();
    f.git(&["checkout", "-qb", "other"]);
    fs::write(f.0.join("unrelated.txt"), "other\n").unwrap();
    f.git(&["commit", "-qam", "Other"]);
    f.git(&["checkout", "-q", "-"]);
    fs::write(f.0.join("unrelated.txt"), "ours\n").unwrap();
    f.git(&["commit", "-qam", "Ours"]);
    let o = Command::new("git")
        .arg("-C")
        .arg(&f.0)
        .args(["merge", "other"])
        .output()
        .unwrap();
    assert!(!o.status.success());
    for name in ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE", "AUTO_MERGE"] {
        let _ = fs::remove_file(f.0.join(".git").join(name));
    }
    f.save("selected");
    let before = tree(&f.0);
    let error = f.commit().unwrap_err();
    assert!(error.contains("Resolve all Git merge conflicts"), "{error}");
    assert_eq!(tree(&f.0), before);
}
#[test]
#[cfg(unix)]
fn non_executable_hook_allows_supported_commit() {
    use std::os::unix::fs::PermissionsExt;
    let f = F::new();
    fs::create_dir(f.0.join("hooks with spaces")).unwrap();
    let hook = f.0.join("hooks with spaces/pre-commit");
    fs::write(&hook, "#!/bin/sh\nprintf 'changed' > unrelated.txt\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o644)).unwrap();
    f.git(&["config", "core.hooksPath", "hooks with spaces"]);
    f.save("selected");
    assert!(f.commit().unwrap().commit_id.is_some());
    assert_eq!(f.git(&["show", "HEAD:unrelated.txt"]), "base\n");
    let selected: serde_json::Value =
        serde_json::from_str(&f.git(&["show", "HEAD:.lightwell/notes.json"])).unwrap();
    assert_eq!(selected["notes"]["first"]["text"], "selected");
}
