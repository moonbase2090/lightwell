//! Feature groups for a workspace, stored in `.lightwell/groups.json`.
//!
//! The file holds the `features` and `groups` halves of the annotation overlay (see
//! `docs/schema.md`). The desktop app and the CLI both read and write it, so a group made in
//! either place shows in the other. Facts and project notes stay in their own files.

use fs2::FileExt;
use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::fs::OpenOptions;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::extract::block_base;
use crate::facts::{FactBlock, FactMap};

const GROUPS_SCHEMA_VERSION: u32 = 1;
const MAX_LABEL_CHARS: usize = 80;
const MAX_DESCRIPTION_CHARS: usize = 400;

/// A feature box: a named set of fact blocks with a description and a status.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureEntry {
    pub id: String,
    pub label: String,
    pub description: String,
    pub kind: String,
    pub status: String,
    pub member_ids: Vec<String>,
    pub path_label: String,
    pub source_fingerprints: BTreeMap<String, String>,
}

/// A strip of features shown as one tab in the map footer.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureGroupEntry {
    pub id: String,
    pub label: String,
    pub feature_ids: Vec<String>,
}

/// The contents of `.lightwell/groups.json`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureGroups {
    pub schema_version: u32,
    pub features: Vec<FeatureEntry>,
    pub groups: Vec<FeatureGroupEntry>,
}

impl Default for FeatureGroups {
    fn default() -> Self {
        Self {
            schema_version: GROUPS_SCHEMA_VERSION,
            features: Vec::new(),
            groups: Vec::new(),
        }
    }
}

/// What a caller supplies to create or change a feature.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FeatureInput {
    /// `None` creates a feature. `Some` edits the feature with this ID.
    pub id: Option<String>,
    pub group_id: String,
    pub label: String,
    pub description: String,
    pub status: String,
    pub member_ids: Vec<String>,
}

#[derive(Debug)]
pub enum GroupsError {
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    Invalid {
        path: PathBuf,
        message: String,
    },
    GroupNotFound(String),
    FeatureNotFound(String),
    UnknownBlock(String),
    Rejected(String),
}

impl fmt::Display for GroupsError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io { path, source } => {
                write!(formatter, "Could not use {}: {source}", path.display())
            }
            Self::Invalid { path, message } => write!(
                formatter,
                "Feature groups at {} are not valid: {message}. Lightwell left the file unchanged; fix or remove it.",
                path.display()
            ),
            Self::GroupNotFound(id) => write!(formatter, "No feature group has the ID {id}."),
            Self::FeatureNotFound(id) => write!(formatter, "No feature has the ID {id}."),
            Self::UnknownBlock(id) => {
                write!(formatter, "The workspace map has no block with the ID {id}.")
            }
            Self::Rejected(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for GroupsError {}

fn groups_path(root: &Path) -> PathBuf {
    root.join(".lightwell").join("groups.json")
}

fn lock_groups(root: &Path) -> Result<std::fs::File, GroupsError> {
    let directory = root.join(".lightwell");
    fs::create_dir_all(&directory).map_err(|source| GroupsError::Io {
        path: directory.clone(),
        source,
    })?;
    let path = directory.join("groups.lock");
    let lock = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&path)
        .map_err(|source| GroupsError::Io {
            path: path.clone(),
            source,
        })?;
    lock.lock_exclusive()
        .map_err(|source| GroupsError::Io { path, source })?;
    Ok(lock)
}

/// Reads the feature groups of the workspace at `root`. A workspace with no file has none.
///
/// # Errors
///
/// Returns an error when the file exists but cannot be read or is not schema v1. The file is
/// never rewritten in that case.
pub fn load_feature_groups(root: &Path) -> Result<FeatureGroups, GroupsError> {
    let path = groups_path(root);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => {
            return Ok(FeatureGroups::default());
        }
        Err(source) => return Err(GroupsError::Io { path, source }),
    };
    let parsed: FeatureGroups =
        serde_json::from_str(&text).map_err(|error| GroupsError::Invalid {
            path: path.clone(),
            message: error.to_string(),
        })?;
    if parsed.schema_version != GROUPS_SCHEMA_VERSION {
        return Err(GroupsError::Invalid {
            path,
            message: format!("schemaVersion must be {GROUPS_SCHEMA_VERSION}"),
        });
    }
    Ok(parsed)
}

fn save(root: &Path, groups: &FeatureGroups) -> Result<(), GroupsError> {
    let path = groups_path(root);
    let directory = root.join(".lightwell");
    fs::create_dir_all(&directory).map_err(|source| GroupsError::Io {
        path: directory.clone(),
        source,
    })?;
    let mut text = serde_json::to_string_pretty(groups).map_err(|error| GroupsError::Invalid {
        path: path.clone(),
        message: error.to_string(),
    })?;
    text.push('\n');
    let io = |source| GroupsError::Io {
        path: path.clone(),
        source,
    };
    let mut temporary = tempfile::NamedTempFile::new_in(&directory).map_err(io)?;
    temporary.write_all(text.as_bytes()).map_err(io)?;
    temporary.as_file().sync_all().map_err(io)?;
    temporary.persist(&path).map_err(|error| GroupsError::Io {
        path: path.clone(),
        source: error.error,
    })?;
    Ok(())
}

fn clean_label(label: &str, what: &str) -> Result<String, GroupsError> {
    let label = label.split_whitespace().collect::<Vec<_>>().join(" ");
    if label.is_empty() {
        return Err(GroupsError::Rejected(format!("Give the {what} a name.")));
    }
    if label.chars().count() > MAX_LABEL_CHARS {
        return Err(GroupsError::Rejected(format!(
            "The {what} name can be at most {MAX_LABEL_CHARS} characters."
        )));
    }
    Ok(label)
}

fn clean_description(description: &str) -> Result<String, GroupsError> {
    let description = description.trim().to_owned();
    if description.chars().count() > MAX_DESCRIPTION_CHARS {
        return Err(GroupsError::Rejected(format!(
            "The description can be at most {MAX_DESCRIPTION_CHARS} characters."
        )));
    }
    Ok(description)
}

fn slug(label: &str) -> String {
    let mut out = String::new();
    for character in label.chars() {
        if character.is_ascii_alphanumeric() {
            out.push(character.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_owned();
    if out.is_empty() {
        "item".to_owned()
    } else {
        out
    }
}

fn unique_id<'a>(prefix: &str, label: &str, existing: impl Iterator<Item = &'a String>) -> String {
    let existing: Vec<&String> = existing.collect();
    let base = format!("{prefix}:{}", slug(label));
    let mut candidate = base.clone();
    let mut counter = 2;
    while existing.iter().any(|id| **id == candidate) {
        candidate = format!("{base}-{counter}");
        counter += 1;
    }
    candidate
}

/// Adds an empty group named `label` and returns the groups afterwards.
///
/// # Errors
///
/// Returns an error for an empty or over-long name or when the file cannot be read or written.
pub fn create_group(root: &Path, label: &str) -> Result<FeatureGroups, GroupsError> {
    let label = clean_label(label, "group")?;
    let _lock = lock_groups(root)?;
    let mut groups = load_feature_groups(root)?;
    let id = unique_id("group", &label, groups.groups.iter().map(|group| &group.id));
    groups.groups.push(FeatureGroupEntry {
        id,
        label,
        feature_ids: Vec::new(),
    });
    save(root, &groups)?;
    Ok(groups)
}

/// Renames a group.
///
/// # Errors
///
/// Returns an error when the group does not exist, the name is not valid, or the file cannot be
/// read or written.
pub fn rename_group(
    root: &Path,
    group_id: &str,
    label: &str,
) -> Result<FeatureGroups, GroupsError> {
    let label = clean_label(label, "group")?;
    let _lock = lock_groups(root)?;
    let mut groups = load_feature_groups(root)?;
    let group = groups
        .groups
        .iter_mut()
        .find(|group| group.id == group_id)
        .ok_or_else(|| GroupsError::GroupNotFound(group_id.to_owned()))?;
    group.label = label;
    save(root, &groups)?;
    Ok(groups)
}

/// Removes a group and the features that no other group lists.
///
/// # Errors
///
/// Returns an error when the group does not exist or the file cannot be read or written.
pub fn delete_group(root: &Path, group_id: &str) -> Result<FeatureGroups, GroupsError> {
    let _lock = lock_groups(root)?;
    let mut groups = load_feature_groups(root)?;
    let position = groups
        .groups
        .iter()
        .position(|group| group.id == group_id)
        .ok_or_else(|| GroupsError::GroupNotFound(group_id.to_owned()))?;
    let removed = groups.groups.remove(position);
    for feature_id in removed.feature_ids {
        let still_listed = groups
            .groups
            .iter()
            .any(|group| group.feature_ids.contains(&feature_id));
        if !still_listed {
            groups.features.retain(|feature| feature.id != feature_id);
        }
    }
    save(root, &groups)?;
    Ok(groups)
}

fn path_label(map: &FactMap, member_ids: &[String]) -> String {
    member_ids
        .iter()
        .find_map(|id| {
            map.blocks
                .iter()
                .find(|block| block_id(block) == id)
                .and_then(|block| block_source_path(block))
        })
        .unwrap_or_default()
}

fn block_id(block: &FactBlock) -> &str {
    &block_base(block).id
}

fn block_source_path(block: &FactBlock) -> Option<String> {
    block_base(block).source_path.clone()
}

/// Creates or edits a feature and returns the groups afterwards.
///
/// A new feature joins the group named by `group_id`. Editing a feature with another `group_id`
/// moves it there. Member fingerprints are taken from `map`, so a feature starts out current.
///
/// # Errors
///
/// Returns an error for an invalid name, description, status or member list, an unknown group,
/// feature or block, or when the file cannot be read or written.
pub fn save_feature(
    root: &Path,
    map: &FactMap,
    input: &FeatureInput,
) -> Result<FeatureGroups, GroupsError> {
    let label = clean_label(&input.label, "feature")?;
    let description = clean_description(&input.description)?;
    let _lock = lock_groups(root)?;
    if !matches!(input.status.as_str(), "ready" | "wip" | "deprecated") {
        return Err(GroupsError::Rejected(
            "The status must be ready, wip or deprecated.".to_owned(),
        ));
    }
    let mut member_ids: Vec<String> = Vec::new();
    for id in &input.member_ids {
        if !member_ids.contains(id) {
            member_ids.push(id.clone());
        }
    }
    if member_ids.is_empty() {
        return Err(GroupsError::Rejected(
            "Pick at least one block for the feature.".to_owned(),
        ));
    }
    let mut source_fingerprints = BTreeMap::new();
    for id in &member_ids {
        let block = map
            .blocks
            .iter()
            .find(|block| block_id(block) == id)
            .ok_or_else(|| GroupsError::UnknownBlock(id.clone()))?;
        source_fingerprints.insert(id.clone(), block_base(block).fingerprint.clone());
    }
    let mut groups = load_feature_groups(root)?;
    if !groups.groups.iter().any(|group| group.id == input.group_id) {
        return Err(GroupsError::GroupNotFound(input.group_id.clone()));
    }
    let feature_id = match &input.id {
        Some(id) => {
            if !groups.features.iter().any(|feature| &feature.id == id) {
                return Err(GroupsError::FeatureNotFound(id.clone()));
            }
            id.clone()
        }
        None => unique_id(
            "feature",
            &label,
            groups.features.iter().map(|feature| &feature.id),
        ),
    };
    let entry = FeatureEntry {
        id: feature_id.clone(),
        label,
        description,
        kind: "FEATURE".to_owned(),
        status: input.status.clone(),
        path_label: path_label(map, &member_ids),
        member_ids,
        source_fingerprints,
    };
    match groups
        .features
        .iter_mut()
        .find(|feature| feature.id == feature_id)
    {
        Some(existing) => *existing = entry,
        None => groups.features.push(entry),
    }
    for group in &mut groups.groups {
        group.feature_ids.retain(|id| *id != feature_id);
    }
    if let Some(group) = groups
        .groups
        .iter_mut()
        .find(|group| group.id == input.group_id)
    {
        group.feature_ids.push(feature_id);
    }
    save(root, &groups)?;
    Ok(groups)
}

/// Removes a feature from every group and from the file.
///
/// # Errors
///
/// Returns an error when the feature does not exist or the file cannot be read or written.
pub fn delete_feature(root: &Path, feature_id: &str) -> Result<FeatureGroups, GroupsError> {
    let _lock = lock_groups(root)?;
    let mut groups = load_feature_groups(root)?;
    if !groups
        .features
        .iter()
        .any(|feature| feature.id == feature_id)
    {
        return Err(GroupsError::FeatureNotFound(feature_id.to_owned()));
    }
    groups.features.retain(|feature| feature.id != feature_id);
    for group in &mut groups.groups {
        group.feature_ids.retain(|id| id != feature_id);
    }
    save(root, &groups)?;
    Ok(groups)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facts::{BlockBase, CrateBlock, MapStats, Project};

    struct TempProject(PathBuf);

    impl TempProject {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "lightwell-groups-test-{}-{name}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempProject {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn crate_block(name: &str, fingerprint: &str) -> FactBlock {
        FactBlock::Crate(CrateBlock {
            base: BlockBase {
                id: format!("crate:{name}"),
                label: name.to_owned(),
                parent_id: None,
                children: Vec::new(),
                source_path: Some(format!("crates/{name}/Cargo.toml")),
                fingerprint: fingerprint.to_owned(),
            },
            package_name: name.to_owned(),
            version: "0.1.0".to_owned(),
            description: None,
        })
    }

    fn map(fingerprint: &str) -> FactMap {
        FactMap::schema_v1(
            Project {
                id: "workspace:test".to_owned(),
                name: "test".to_owned(),
                root_path: ".".to_owned(),
            },
            vec![
                crate_block("core", fingerprint),
                crate_block("cli", "cli-print"),
            ],
            Vec::new(),
            Vec::new(),
            MapStats::default(),
        )
    }

    fn input(group_id: &str, label: &str, members: &[&str]) -> FeatureInput {
        FeatureInput {
            id: None,
            group_id: group_id.to_owned(),
            label: label.to_owned(),
            description: "Reads and writes the map.".to_owned(),
            status: "ready".to_owned(),
            member_ids: members.iter().map(|id| (*id).to_owned()).collect(),
        }
    }

    #[test]
    fn a_workspace_with_no_file_has_no_groups_and_the_file_appears_on_first_write() {
        let project = TempProject::new("empty");
        assert_eq!(
            load_feature_groups(&project.0).unwrap(),
            FeatureGroups::default()
        );
        assert!(!project.0.join(".lightwell").exists());
        create_group(&project.0, "  Core   engine ").unwrap();
        let groups = load_feature_groups(&project.0).unwrap();
        assert_eq!(groups.groups.len(), 1);
        assert_eq!(groups.groups[0].id, "group:core-engine");
        assert_eq!(groups.groups[0].label, "Core engine");
    }

    #[test]
    fn concurrent_group_creates_keep_both_updates() {
        let project = TempProject::new("concurrent-create");
        let root = project.0.clone();
        let first = std::thread::spawn(move || create_group(&root, "First").unwrap());
        let root = project.0.clone();
        let second = std::thread::spawn(move || create_group(&root, "Second").unwrap());
        first.join().unwrap();
        second.join().unwrap();

        let groups = load_feature_groups(&project.0).unwrap();
        assert_eq!(groups.groups.len(), 2);
        assert!(groups.groups.iter().any(|group| group.label == "First"));
        assert!(groups.groups.iter().any(|group| group.label == "Second"));
    }

    #[test]
    fn groups_and_features_round_trip_and_record_member_fingerprints() {
        let project = TempProject::new("roundtrip");
        let facts = map("core-print");
        create_group(&project.0, "Engine").unwrap();
        let saved = save_feature(
            &project.0,
            &facts,
            &input("group:engine", "Map reading", &["crate:core", "crate:cli"]),
        )
        .unwrap();
        assert_eq!(saved.groups[0].feature_ids, ["feature:map-reading"]);
        let feature = &saved.features[0];
        assert_eq!(feature.kind, "FEATURE");
        assert_eq!(feature.source_fingerprints["crate:core"], "core-print");
        assert_eq!(feature.path_label, "crates/core/Cargo.toml");
        assert_eq!(load_feature_groups(&project.0).unwrap(), saved);
        let text = fs::read_to_string(project.0.join(".lightwell/groups.json")).unwrap();
        assert!(text.contains("\"schemaVersion\": 1"));
        assert!(text.contains("\"memberIds\""));
    }

    #[test]
    fn editing_a_feature_moves_it_and_refreshes_fingerprints() {
        let project = TempProject::new("edit");
        create_group(&project.0, "One").unwrap();
        create_group(&project.0, "Two").unwrap();
        save_feature(
            &project.0,
            &map("old"),
            &input("group:one", "Thing", &["crate:core"]),
        )
        .unwrap();
        let mut change = input("group:two", "Thing renamed", &["crate:core"]);
        change.id = Some("feature:thing".to_owned());
        change.status = "wip".to_owned();
        let saved = save_feature(&project.0, &map("new"), &change).unwrap();
        assert_eq!(saved.features.len(), 1);
        assert_eq!(saved.features[0].id, "feature:thing");
        assert_eq!(saved.features[0].label, "Thing renamed");
        assert_eq!(saved.features[0].source_fingerprints["crate:core"], "new");
        assert!(saved.groups[0].feature_ids.is_empty());
        assert_eq!(saved.groups[1].feature_ids, ["feature:thing"]);
    }

    #[test]
    fn rejected_input_leaves_the_file_unchanged() {
        let project = TempProject::new("rejected");
        let facts = map("print");
        create_group(&project.0, "Engine").unwrap();
        let before = fs::read_to_string(project.0.join(".lightwell/groups.json")).unwrap();
        let attempts = [
            input("group:engine", "  ", &["crate:core"]),
            input("group:engine", "Thing", &[]),
            input("group:engine", "Thing", &["crate:missing"]),
            input("group:missing", "Thing", &["crate:core"]),
            FeatureInput {
                status: "done".to_owned(),
                ..input("group:engine", "Thing", &["crate:core"])
            },
            FeatureInput {
                id: Some("feature:none".to_owned()),
                ..input("group:engine", "Thing", &["crate:core"])
            },
            FeatureInput {
                description: "x".repeat(401),
                ..input("group:engine", "Thing", &["crate:core"])
            },
        ];
        for attempt in attempts {
            assert!(
                save_feature(&project.0, &facts, &attempt).is_err(),
                "{attempt:?}"
            );
        }
        assert!(create_group(&project.0, "").is_err());
        assert!(rename_group(&project.0, "group:nope", "X").is_err());
        assert!(delete_group(&project.0, "group:nope").is_err());
        assert!(delete_feature(&project.0, "feature:nope").is_err());
        assert_eq!(
            fs::read_to_string(project.0.join(".lightwell/groups.json")).unwrap(),
            before
        );
    }

    #[test]
    fn deleting_a_group_keeps_features_another_group_lists_and_ids_stay_unique() {
        let project = TempProject::new("delete");
        let facts = map("print");
        create_group(&project.0, "Same").unwrap();
        let second = create_group(&project.0, "Same").unwrap();
        assert_eq!(second.groups[1].id, "group:same-2");
        save_feature(
            &project.0,
            &facts,
            &input("group:same", "Only here", &["crate:core"]),
        )
        .unwrap();
        let mut shared = load_feature_groups(&project.0).unwrap();
        shared.groups[1]
            .feature_ids
            .push("feature:only-here".to_owned());
        save(&project.0, &shared).unwrap();
        let after_first = delete_group(&project.0, "group:same").unwrap();
        assert_eq!(
            after_first.features.len(),
            1,
            "another group still lists it"
        );
        let after_second = delete_group(&project.0, "group:same-2").unwrap();
        assert!(after_second.features.is_empty());
        assert!(after_second.groups.is_empty());
    }

    #[test]
    fn a_damaged_file_is_reported_and_never_overwritten() {
        let project = TempProject::new("damaged");
        fs::create_dir_all(project.0.join(".lightwell")).unwrap();
        let path = project.0.join(".lightwell/groups.json");
        fs::write(&path, "<<<<<<< ours\n{}\n").unwrap();
        assert!(matches!(
            load_feature_groups(&project.0),
            Err(GroupsError::Invalid { .. })
        ));
        assert!(create_group(&project.0, "Engine").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "<<<<<<< ours\n{}\n");
        fs::write(&path, r#"{"schemaVersion":2,"features":[],"groups":[]}"#).unwrap();
        assert!(load_feature_groups(&project.0).is_err());
    }
}
