# AL Object Control
 **Are you tired of manually controlling your Object IDs in AL Development? Then this extension is for you!**

With AL Object Control, you can easily manage your Object and Field IDs. The reserved IDs are shared by the whole team in an Azure DevOps repository.

## Features

- **Suggests the next Object ID:** when creating a new AL Object just hit `Ctrl+Space`.
- **Suggests the next Field ID:** write `field(` in a table or table extension and hit `Ctrl+Space`.
- **Reserves the ID** when the file is saved, and updates it if the ID, the type or the name changes.
- **Releases the Object ID** when the file is deleted in VS Code. Field IDs are [kept](#field-ids).
- **Warns you in the editor** if an ID isn't reserved, or is already reserved by another object or field.

![alt text](Suggest_GIF.gif)

## Requirements

- Each client has its own Azure DevOps project.
- That project has a repository named `al-object-control`. It can be empty.
- Developers have the `Contribute` permission in that repository, and its default branch **doesn't require Pull Requests**.
- The Azure DevOps organization is connected to Microsoft Entra ID.

No App Registration is needed: the extension uses the Microsoft account signed in to VS Code.

## Getting started

1. Run `AL Object Control: Create Config File` and set the ID range of the client.
2. Run `AL Object Control: Reserve Workspace Objects` **once in each repository of the client**, before asking for new IDs. Until then, the IDs of existing objects and fields look available.

## Configuration

`.vscode/.object-control.json`:

```json
{
    "repository": "al-object-control",
    "range": {
        "from": 50000,
        "to": 59999
    }
}
```

The DevOps organization and project are read from the git remote `origin`. If that isn't possible, set `organization` and `project`. `tenantId` is only needed if DevOps isn't in the default tenant of your account.

## How the IDs are stored

There is one file for each object type, e.g. `objects/tableextension.json`:

```json
{
  "50100": {
    "name": "Customer Sales Ext",
    "app": "Sales App",
    "extends": "Customer",
    "createdBy": "ana@contoso.com"
  }
}
```

`createdBy` is the e-mail of the Microsoft account that reserved the ID. It doesn't change when someone else edits or renames the object. `Reserve Workspace Objects` records whoever runs it.

### Field IDs

There is one file for each table, e.g. `fields/customer.json`. It has the fields of every app that extends the table, because their IDs can't be repeated:

```json
{
  "50100": {
    "name": "Loyalty Level",
    "app": "Sales App",
    "object": "tableextension 50100",
    "createdBy": "ana@contoso.com"
  }
}
```

- In a table extension, the suggested IDs are in the configured `range`. In a new table they start at 1.
- The ID of a deleted field stays reserved, with `"status": "retired"`, because the field may already be in a customer's database. If it was never installed, open the table's file and run `AL Object Control: Release Deleted Field IDs`.
- If a table is renamed, its fields move to the file with the new name.
- Two tables with the same name in different namespaces share the same file.

### History

Every change is a commit, so the repository history shows who reserved each ID and when. If two developers save at the same time, DevOps refuses the second push and the extension retries it from the updated file. No ID is lost.

## Development

- `npm test`: compiles, runs the linter and the unit tests.
