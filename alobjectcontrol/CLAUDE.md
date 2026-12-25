# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

AL Object Control is a VS Code extension for managing AL object IDs in Dynamics 365 Business Central development. It suggests the next available object and field ID and keeps a registry of reserved IDs, shared by the whole team, as JSON files in an Azure DevOps Git repository.

Each client has its own DevOps project, with one registry repository (`al-object-control` by default) shared by all of that client's apps. SharePoint, MSAL and the App Registration were removed in commit 0cc3bb3; don't reintroduce them.

## Build & Development Commands

```bash
npm run compile      # Compile TypeScript to ./out
npm run watch        # Recompile on file changes
npm run lint         # ESLint on src/
npm test             # Compile + lint (pretest), then run the unit tests with mocha

# Single test, after compiling
npx mocha "out/test/**/*.test.js" --grep "accepts the rename"
```

The tests run in plain Node, not in a VS Code instance, so tested modules must not import `vscode`, even indirectly.

## Project Structure

```
src/
├── extension.ts               # Activation, commands, completion provider, save/delete listeners, error reporting
├── object-control.ts          # Use cases: next ID, reserve, release, reserve workspace, diagnostics
├── config.ts                  # Reads and creates .object-control.json
├── al/
│   ├── al-parser.ts           # Finds objects and table fields in AL code; OBJECT_TYPES (no vscode)
│   └── al-app.ts              # Finds the closest app.json (no vscode)
├── devops/
│   ├── auth.ts                # Token from the Microsoft account signed in to VS Code
│   ├── devops-client.ts       # Azure DevOps Git REST API: last commit, read file, push (no vscode)
│   └── git-remote.ts          # Reads organization/project from a remote URL (no vscode)
├── registry/
│   ├── registry-item.ts       # RegistryItem: common shape of objects and fields; registry file names (no vscode)
│   ├── file-changes.ts        # Compares a file before and after saving: removed items, renamed tables (no vscode)
│   ├── id-registry.ts         # Reserve/release/retire rules, conflicts and push retries (no vscode)
│   └── registry-provider.ts   # Creates and caches one IdRegistry per location and tenant
└── test/                      # Unit tests; fake-devops.ts simulates the DevOps API in memory
```

## Architecture

### ID lifecycle
- **Suggest:** the completion provider matches an incomplete declaration (`table`, `table 50100` or `field(`) and returns the first free ID in the configured range. Fields of new tables start at 1. Field IDs already in the editor are skipped, because they may not be saved yet.
- **Reserve:** on save, the file's objects and fields are reserved. The objects from before the save are read from disk in `onWillSaveTextDocument`, to detect renames and changed IDs or types. New and released IDs go in a single commit.
- **Release (objects):** on delete in VS Code, or when an ID or type changes. Files deleted outside VS Code don't release their IDs.
- **Retire (fields):** a deleted field keeps its ID with `status: "retired"`, because it may be in a customer's database. Adding the same field again activates it. Only the `Release Deleted Field IDs` command frees the ID.
- **Fill the registry:** `Reserve Workspace Objects` reserves every object and field of every app in the workspace.
- **Diagnostics:** warning when an ID isn't reserved, error when another object owns it. Refreshed when the active editor changes, and conflicts are also shown on save.

### Registry format
One file per object type, because IDs must be unique within the type, e.g. `/objects/tableextension.json`:

```json
{ "50100": { "name": "Customer Sales Ext", "app": "Sales App", "extends": "Customer", "createdBy": "ana@contoso.com" } }
```

One file per table for fields, e.g. `/fields/customer.json` (lowercase, see `fieldsFile`). The key is the extended table, not the table extension, because all the extensions of a table share its field IDs:

```json
{ "50100": { "name": "Loyalty Level", "app": "Sales App", "object": "tableextension 50100", "createdBy": "ana@contoso.com" } }
```

### Rules to preserve
- **Concurrency:** `IdRegistry.updateWithRetry` must read and push using the same base commit. DevOps answers 409 to an outdated push, and everything is redone from the new content. Never fetch a newer commit between reading and pushing.
- Updates in one registry run one at a time, so "Save All" doesn't conflict with itself.
- **Ownership:** an ID belongs to an object or field if app and name match (`isSameItem`; the name ignores case). Never release or overwrite another one's ID.
- An ID isn't released while another file in the same app still uses it (`getFileChanges`), e.g. after copying a file.
- When a table is renamed, all its fields move to the new file, including the ones of other apps.
- `createdBy` is set when an ID is first reserved and kept on later saves and renames. Entries without it stay without it.
- **Fail instead of guessing:** if the registry can't be read or has invalid JSON, throw. Treating it as empty would make used IDs look available.
- Background checks must not prompt for sign-in: check `isSignedIn` first. User-triggered failures go through `runAndReport`.

### Authentication
Uses `vscode.authentication` with the `microsoft` provider and the Azure DevOps scope. VS Code stores and renews the token; the extension stores no secrets.

### Configuration
`.vscode/.object-control.json`, validated by `.schema.json`:
- `range` (`from`, `to`): required.
- `repository`: defaults to `al-object-control`.
- `organization`, `project`: only needed if they can't be read from the git remote `origin`. Must be set together.
- `tenantId`: only needed if DevOps isn't in the account's default tenant.

## Common Development Tasks

- **Add a command:** register it in `activate()` in `extension.ts`, wrapped in `runAndReport`, and add it to `contributes.commands` in `package.json`.
- **Add an object type:** add it to `OBJECT_TYPES` in `al-parser.ts`. The parser, the completion provider and the registry file name all derive from it.
- **Change the config:** update `Config` in `config.ts`, `.schema.json` and `README.md`.
- **Debug:** use the "Run Extension" launch config. It opens a hardcoded local AL project; change the path in `.vscode/launch.json` if needed.
- **Test manually:** needs an AL app with `app.json`, a config file and access to a DevOps project with the registry repository. Saving AL files there pushes real commits.
