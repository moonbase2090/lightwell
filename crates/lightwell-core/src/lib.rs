mod config_infra_source;
mod cpp_source;
mod definitions;
mod diff;
mod dotnet_source;
mod editor;
mod extract;
mod facts;
mod go_source;
mod groups;
mod jvm_source;
pub mod language_pack;
mod manifest;
mod metadata;
mod notes;
mod path_confinement;
mod php_source;
mod python_source;
mod ruby_source;
mod rust_source;
mod swift_source;
mod typescript_source;
mod watch;
mod workspace_ignore;

pub use definitions::{definitions_for_map, SourceDefinition};
pub use diff::{
    block_diff, block_diff_for, commit_changes, commit_changes_for,
    filter_commits_that_are_ancestors, path_diff_for, recent_commits, resolve_commit_range,
    BlockChange, BlockChangeState, BlockDiffDocument, CommitChanges, CommitRangePreset,
    CommitSummary, ConnectionChange, DiffError, FileChange, ResolvedCommitRange,
};
pub use editor::{
    open_block, open_target, resolve_block_target, resolve_block_target_in_map, EditorError,
    EditorSettings, EditorTarget, EditorTemplatePreset, SourcePosition, EDITOR_TEMPLATE_PRESETS,
};
pub use extract::{
    discover_project_workspace, extract_cargo_map, extract_project_map, project_manifest,
    MapExtractionError,
};
pub use facts::{
    AppBlock, BlockBase, CargoFeatureBlock, Connection, CrateBlock, DependencyScope, FactBlock,
    FactGroup, FactMap, MapStats, ModuleBlock, Project, WorkspaceBlock, MAP_SCHEMA_VERSION,
};
pub use groups::{
    create_group, delete_feature, delete_group, load_feature_groups, rename_group, save_feature,
    FeatureEntry, FeatureGroupEntry, FeatureGroups, FeatureInput, GroupsError,
};
pub use language_pack::{
    builtin_language_pack_manifests, default_user_language_packs_directory, load_language_packs,
    load_language_packs_with_builtins, read_language_pack_manifest,
    validate_language_pack_conflicts, validate_language_pack_manifest, LanguagePackCatalog,
    LanguagePackCatalogEntry, LanguagePackErrorCode, LanguagePackExtractorManifest,
    LanguagePackLoaderError, LanguagePackManifest, LanguagePackMonacoManifest, LanguagePackOrigin,
    LoadedLanguagePacks, LANGUAGE_PACK_SCHEMA_VERSION, RUST_WORKSPACE_PACK_ID,
};
pub use metadata::{
    discover_cargo_workspace, discover_cargo_workspace_manifest_only, CargoDependency,
    CargoDependencyKind, CargoDiscoveryError, CargoPackage, CargoTarget, CargoWorkspace,
    RustModule,
};
pub use notes::{
    commit_project_note, configure_project_notes_merge_driver, list_project_notes,
    mark_project_note_reviewed, merge_project_notes_files, note_revision, project_note_git_status,
    project_notes_for_map, remove_project_note, remove_project_note_expecting,
    remove_stale_project_notes, set_project_note, set_project_note_for_map,
    set_project_note_for_map_expecting, set_project_note_if_absent,
    set_project_note_if_absent_for_map, update_project_note_text,
    update_project_note_text_expecting, NoteCommitResult, NoteConflictCurrent,
    NoteWriteExpectation, NotesError, NotesGitFileState, NotesGitStatus, ProjectNoteView,
};

pub use watch::{MapWatchError, MapWatcher, WatchUpdate};
