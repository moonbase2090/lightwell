Lightwell 0.1.36

### Fixed

- Linux folder selection reports startup and display failures, recovers when the desktop portal disappears, and preserves the current workspace for retry. Cancel and Escape remain quiet (#289, #290).
- Updated the Linux desktop bindings to GLib 0.22.11 with the `VariantStrIter` fix (#287).

### Changed

- Map view controls sit alongside Show changes, workspace-root hover no longer dims child blocks, and blocks without descriptions no longer show empty-description tooltips (#288).
- Linux desktop capture checks find controls by label, wait for startup readiness, and cover control-selection and map-boundary guards (#291, #292).
- Removed the obsolete dependency-source allowance and documented the Windows installer update check (#286).
- Building from source now requires Rust 1.92 (#287).
