import * as fs from 'fs/promises';
import { Diagnostic, DiagnosticCollection, DiagnosticSeverity, Range, RelativePattern, TextDocument, Uri, workspace } from 'vscode';
import { AlApp, findAlApp } from './al/al-app';
import { AlObject, findTableAt, parseAlObjects } from './al/al-parser';
import { readConfig } from './config';
import { getUserEmail, isSignedIn } from './devops/auth';
import { getFileChanges } from './registry/file-changes';
import { Conflict, Entry, isSameItem } from './registry/id-registry';
import { fieldsFile, getTableName, objectsFile, RegistryItem, toItems } from './registry/registry-item';
import { getRegistry } from './registry/registry-provider';

/** The fields of a new table don't have to be in the range of the app, so they start at 1. */
const TABLE_FIELD_RANGE = { from: 1, to: 49999 };

export async function getNextObjectId(document: TextDocument, objectType: string): Promise<number> {
    const config = await readConfig(document.uri);
    const registry = await getRegistry(document.uri, config);
    return registry.getNextId(objectsFile(objectType), config.range.from, config.range.to);
}

/** Returns undefined if the position isn't inside a table or table extension. */
export async function getNextFieldId(document: TextDocument, offset: number): Promise<number | undefined> {
    const table = findTableAt(document.getText(), offset);
    if (!table) {
        return undefined;
    }

    const config = await readConfig(document.uri);
    const registry = await getRegistry(document.uri, config);
    const { from, to } = table.type === 'table' ? TABLE_FIELD_RANGE : config.range;
    // Several fields can be added before saving, and those aren't in the registry yet.
    const unsavedIds = table.fields.map((field) => field.id);
    return registry.getNextId(fieldsFile(getTableName(table)), from, to, unsavedIds);
}

/**
 * Updates the registry after a file is saved or deleted (when there are no objects after).
 * Returns the items that could not be reserved.
 */
export async function updateRegistry(file: Uri, before: AlObject[], after: AlObject[]): Promise<Conflict[]> {
    if (before.length === 0 && after.length === 0) {
        return [];
    }

    const app = await findAlApp(file.fsPath);
    const config = await readConfig(file);
    const registry = await getRegistry(file, config);
    const changes = await getFileChanges(before, after, () => findObjectsInDirectory(app.directory));
    return registry.save({ ...changes, app: app.name, user: await getUserEmail(config.tenantId) });
}

export interface WorkspaceResult {
    reservedCount: number;
    conflicts: Conflict[];
    errors: string[];
}

/** Reserves the IDs of every object and field in the workspace. Used to fill the registry for the first time. */
export async function reserveWorkspace(): Promise<WorkspaceResult> {
    const result: WorkspaceResult = { reservedCount: 0, conflicts: [], errors: [] };

    for (const appJson of await workspace.findFiles('**/app.json', '**/node_modules/**')) {
        try {
            const app = await findAlApp(appJson.fsPath);
            const current = toItems(await findObjectsInDirectory(app.directory));
            if (current.length > 0) {
                const config = await readConfig(appJson);
                const registry = await getRegistry(appJson, config);
                const user = await getUserEmail(config.tenantId);
                const conflicts = await registry.save({
                    app: app.name, user, current, previous: [], removed: [], renamedTables: []
                });
                result.reservedCount += current.length - conflicts.length;
                result.conflicts.push(...conflicts);
            }
        } catch (error) {
            result.errors.push(`${appJson.fsPath}: ${error instanceof Error ? error.message : error}`);
        }
    }
    return result;
}

export interface RetiredField {
    file: string;
    tableName: string;
    id: string;
    entry: Entry;
}

/** Finds the deleted fields of the tables in the document that belong to the same app. */
export async function getRetiredFields(document: TextDocument): Promise<RetiredField[]> {
    const tables = parseAlObjects(document.getText()).filter(({ type }) => type === 'table' || type === 'tableextension');
    if (tables.length === 0) {
        throw new Error('Open the file of a table or table extension first.');
    }

    const { app, registry } = await getContext(document.uri);
    // By file, because several objects can extend the same table.
    const tableNames = new Map(tables.map((table) => [fieldsFile(getTableName(table)), getTableName(table)]));
    const entriesByFile = await registry.getEntries([...tableNames.keys()]);

    return [...tableNames].flatMap(([file, tableName]) =>
        Object.entries(entriesByFile.get(file)!)
            .filter(([, entry]) => entry.status === 'retired' && entry.app === app.name)
            .map(([id, entry]) => ({ file, tableName, id, entry })));
}

export async function releaseRetiredFields(document: TextDocument, fields: RetiredField[]): Promise<void> {
    const { app, registry } = await getContext(document.uri);
    for (const file of new Set(fields.map((field) => field.file))) {
        const ids = fields.filter((field) => field.file === file).map((field) => field.id);
        await registry.releaseRetired(file, ids, app.name);
    }
}

/** Shows in the editor which IDs are not reserved, or are reserved by another object or field. */
export async function updateDiagnostics(document: TextDocument, diagnostics: DiagnosticCollection): Promise<void> {
    const version = document.version;
    const items = toItems(parseAlObjects(document.getText()));
    const config = await readConfig(document.uri);
    if (items.length === 0 || !(await isSignedIn(config.tenantId))) {
        diagnostics.delete(document.uri);
        return;
    }

    const { app, registry } = await getContext(document.uri);
    const entriesByFile = await registry.getEntries([...new Set(items.map((item) => item.file))]);
    const found: Diagnostic[] = [];

    for (const item of items) {
        const entry = entriesByFile.get(item.file)![item.id];
        if (entry && !isSameItem(entry, item, app.name)) {
            found.push(createDiagnostic(document, item, DiagnosticSeverity.Error, conflictMessage({ item, reservedBy: entry })));
        } else if (!entry || entry.status === 'retired') {
            found.push(createDiagnostic(document, item, DiagnosticSeverity.Warning,
                `${describeId(item)} is not reserved. Save the file to reserve it.`));
        }
    }

    // The file may have been changed while waiting for DevOps, and the positions would be wrong.
    if (document.version === version) {
        diagnostics.set(document.uri, found);
    }
}

export function showConflicts(document: TextDocument, conflicts: Conflict[], diagnostics: DiagnosticCollection): void {
    diagnostics.set(document.uri, conflicts.map((conflict) =>
        createDiagnostic(document, conflict.item, DiagnosticSeverity.Error, conflictMessage(conflict))));
}

export function conflictMessage({ item, reservedBy }: Conflict): string {
    const creator = reservedBy.createdBy ? `, created by ${reservedBy.createdBy}` : '';
    const owner = `'${reservedBy.name}' in the app '${reservedBy.app}'${creator}`;
    return reservedBy.status === 'retired'
        ? `${describeId(item)} belonged to the deleted field ${owner}. Use another ID, or run 'Release Deleted Field IDs'.`
        : `${describeId(item)} is already reserved by ${owner}.`;
}

function describeId(item: RegistryItem): string {
    return item.kind === 'field' ? `Field ID ${item.id} (${item.scope})` : `Object ID ${item.id} (${item.scope})`;
}

async function getContext(file: Uri): Promise<{ app: AlApp, registry: Awaited<ReturnType<typeof getRegistry>> }> {
    return { app: await findAlApp(file.fsPath), registry: await getRegistry(file, await readConfig(file)) };
}

function createDiagnostic(document: TextDocument, item: RegistryItem, severity: DiagnosticSeverity, message: string): Diagnostic {
    const start = document.positionAt(item.idOffset);
    const end = document.positionAt(item.idOffset + String(item.id).length);
    return new Diagnostic(new Range(start, end), message, severity);
}

async function findObjectsInDirectory(directory: string): Promise<AlObject[]> {
    const files = await workspace.findFiles(new RelativePattern(Uri.file(directory), '**/*.al'), null);
    const contents = await Promise.all(files.map((file) => fs.readFile(file.fsPath, 'utf8')));
    return contents.flatMap(parseAlObjects);
}
