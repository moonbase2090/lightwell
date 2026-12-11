//! `lightwell groups`: read and change the workspace's feature groups from a script or an agent.
//! Every command prints the resulting groups as one line of JSON, the same data the desktop app
//! shows, and the desktop app picks up a change while it is open.

use lightwell_core::{
    create_group, delete_feature, delete_group, extract_project_map, load_feature_groups,
    rename_group, save_feature, FeatureInput,
};
use std::error::Error;
use std::ffi::{OsStr, OsString};
use std::io::Write as _;
use std::path::PathBuf;

pub enum GroupsCommand {
    List,
    Add { name: String },
    Rename { id: String, name: String },
    Remove { id: String },
    SetFeature(FeatureInput),
    RemoveFeature { id: String },
}

pub struct GroupsOptions {
    pub command: GroupsCommand,
    pub repository_path: Option<PathBuf>,
}

fn utf8(value: OsString, what: &str) -> Result<String, String> {
    value
        .into_string()
        .map_err(|_| format!("{what} must use UTF-8"))
}

fn value_of(arguments: &mut impl Iterator<Item = OsString>, flag: &str) -> Result<String, String> {
    let value = arguments
        .next()
        .ok_or_else(|| format!("the {flag} option requires a value"))?;
    utf8(value, flag)
}

pub fn parse_groups_command(
    mut arguments: impl Iterator<Item = OsString>,
) -> Result<GroupsOptions, String> {
    let subcommand = arguments.next().ok_or_else(|| {
        "groups needs a command: list, add, rename, rm, set-feature or rm-feature".to_owned()
    })?;
    let mut repository_path: Option<PathBuf> = None;
    let mut words: Vec<String> = Vec::new();
    let mut group = None;
    let mut name = None;
    let mut id = None;
    let mut description = None;
    let mut status = None;
    let mut blocks: Vec<String> = Vec::new();
    while let Some(argument) = arguments.next() {
        if argument == OsStr::new("-C") || argument == OsStr::new("--repo") {
            if repository_path.is_some() {
                return Err("the -C/--repo option may appear only once".to_owned());
            }
            repository_path = Some(PathBuf::from(value_of(&mut arguments, "-C/--repo")?));
        } else if argument == OsStr::new("--group") {
            group = Some(value_of(&mut arguments, "--group")?);
        } else if argument == OsStr::new("--name") {
            name = Some(value_of(&mut arguments, "--name")?);
        } else if argument == OsStr::new("--id") {
            id = Some(value_of(&mut arguments, "--id")?);
        } else if argument == OsStr::new("--description") {
            description = Some(value_of(&mut arguments, "--description")?);
        } else if argument == OsStr::new("--status") {
            status = Some(value_of(&mut arguments, "--status")?);
        } else if argument == OsStr::new("--block") {
            blocks.push(value_of(&mut arguments, "--block")?);
        } else if argument.to_string_lossy().starts_with('-') {
            return Err(format!("unknown option `{}`", argument.to_string_lossy()));
        } else {
            words.push(utf8(argument, "arguments")?);
        }
    }
    let command = match subcommand.to_string_lossy().as_ref() {
        "list" => GroupsCommand::List,
        "add" => GroupsCommand::Add {
            name: words.join(" "),
        },
        "rename" => {
            if words.len() < 2 {
                return Err("rename needs a group ID and a new name".to_owned());
            }
            GroupsCommand::Rename {
                id: words.remove(0),
                name: words.join(" "),
            }
        }
        "rm" => GroupsCommand::Remove {
            id: words
                .pop()
                .ok_or_else(|| "rm needs a group ID".to_owned())?,
        },
        "rm-feature" => GroupsCommand::RemoveFeature {
            id: words
                .pop()
                .ok_or_else(|| "rm-feature needs a feature ID".to_owned())?,
        },
        "set-feature" => GroupsCommand::SetFeature(FeatureInput {
            id,
            group_id: group.ok_or_else(|| "set-feature needs --group".to_owned())?,
            label: name.ok_or_else(|| "set-feature needs --name".to_owned())?,
            description: description.unwrap_or_default(),
            status: status.unwrap_or_else(|| "wip".to_owned()),
            member_ids: blocks,
        }),
        other => return Err(format!("unknown groups command `{other}`")),
    };
    Ok(GroupsOptions {
        command,
        repository_path,
    })
}

pub fn run_groups_command(options: GroupsOptions) -> Result<(), Box<dyn Error>> {
    let repository = match options.repository_path {
        Some(path) => path,
        None => std::env::current_dir()?,
    };
    let result = match options.command {
        GroupsCommand::List => {
            let (root, _) = extract_project_map(&repository)?;
            load_feature_groups(&root)?
        }
        GroupsCommand::Add { name } => {
            let (root, _) = extract_project_map(&repository)?;
            create_group(&root, &name)?
        }
        GroupsCommand::Rename { id, name } => {
            let (root, _) = extract_project_map(&repository)?;
            rename_group(&root, &id, &name)?
        }
        GroupsCommand::Remove { id } => {
            let (root, _) = extract_project_map(&repository)?;
            delete_group(&root, &id)?
        }
        GroupsCommand::RemoveFeature { id } => {
            let (root, _) = extract_project_map(&repository)?;
            delete_feature(&root, &id)?
        }
        GroupsCommand::SetFeature(input) => {
            let (root, map) = extract_project_map(&repository)?;
            save_feature(&root, &map, &input)?
        }
    };
    let mut output = std::io::stdout().lock();
    serde_json::to_writer(&mut output, &result)?;
    output.write_all(b"\n")?;
    output.flush()?;
    Ok(())
}
