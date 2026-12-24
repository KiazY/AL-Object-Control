import * as fs from 'fs/promises';
import { Diagnostic, DiagnosticCollection, DiagnosticSeverity, Range, RelativePattern, TextDocument, Uri, workspace } from 'vscode';
import { findAlApp } from './al/al-app';
import { AlObject, parseAlObjects } from './al/al-parser';
import { readConfig } from './config';
import { getUserEmail, isSignedIn } from './devops/auth';
import { Conflict, isSameObject, ObjectEntry } from './registry/object-registry';
import { getRegistry } from './registry/registry-provider';

export async function getNextId(document: TextDocument, objectType: string): Promise<number> {
    const config = await readConfig(document.uri);
    const registry = await getRegistry(document.uri, config);
    return registry.getNextId(objectType, config.range.from, config.range.to);
}

/** Reserves the IDs of the saved file and releases the ones that are no longer used. */
export async function reserveSavedObjects(document: TextDocument, previous: AlObject[]): Promise<Conflict[]> {
    const current = parseAlObjects(document.getText());
    const removed = previous.filter((old) => !current.some((object) => hasSameId(old, object)));
    if (current.length === 0 && removed.length === 0) {
        return [];
    }

    const app = await findAlApp(document.uri.fsPath);
    const config = await readConfig(document.uri);
    const registry = await getRegistry(document.uri, config);
    return registry.save({
        app: app.name,
        user: await getUserEmail(config.tenantId),
        previous,
        current,
        toRelease: await excludeObjectsStillInUse(removed, app.directory)
    });
}

/** Releases the IDs of deleted files. */
export async function releaseDeletedObjects(file: Uri, objects: AlObject[]): Promise<void> {
    const app = await findAlApp(file.fsPath);
    const toRelease = await excludeObjectsStillInUse(objects, app.directory);
    if (toRelease.length > 0) {
        const config = await readConfig(file);
        const registry = await getRegistry(file, config);
        const user = await getUserEmail(config.tenantId);
        await registry.save({ app: app.name, user, previous: [], current: [], toRelease });
    }
}

export interface WorkspaceResult {
    objectCount: number;
    conflicts: Conflict[];
    errors: string[];
}

/** Reserves the IDs of every object in the workspace. Used to fill the registry for the first time. */
export async function reserveWorkspaceObjects(): Promise<WorkspaceResult> {
    const result: WorkspaceResult = { objectCount: 0, conflicts: [], errors: [] };

    for (const appJson of await workspace.findFiles('**/app.json', '**/node_modules/**')) {
        try {
            const app = await findAlApp(appJson.fsPath);
            const objects = await findObjectsInDirectory(app.directory);
            if (objects.length > 0) {
                const config = await readConfig(appJson);
                const registry = await getRegistry(appJson, config);
                const user = await getUserEmail(config.tenantId);
                const conflicts = await registry.save({ app: app.name, user, previous: [], current: objects, toRelease: [] });
                result.objectCount += objects.length - conflicts.length;
                result.conflicts.push(...conflicts);
            }
        } catch (error) {
            result.errors.push(`${appJson.fsPath}: ${error instanceof Error ? error.message : error}`);
        }
    }
    return result;
}

/** Shows in the editor which IDs are not reserved, or are reserved by another object. */
export async function updateDiagnostics(document: TextDocument, diagnostics: DiagnosticCollection): Promise<void> {
    const objects = parseAlObjects(document.getText());
    const config = await readConfig(document.uri);
    if (objects.length === 0 || !(await isSignedIn(config.tenantId))) {
        diagnostics.delete(document.uri);
        return;
    }

    const app = await findAlApp(document.uri.fsPath);
    const registry = await getRegistry(document.uri, config);
    const version = document.version;
    const found: Diagnostic[] = [];

    for (const object of objects) {
        const entry = (await registry.getEntries(object.type))[object.id];
        if (!entry) {
            found.push(createDiagnostic(document, object, DiagnosticSeverity.Warning,
                `Object ID ${object.id} (${object.type}) is not reserved. Save the file to reserve it.`));
        } else if (!isSameObject(entry, object, app.name)) {
            found.push(createDiagnostic(document, object, DiagnosticSeverity.Error, conflictMessage(object, entry)));
        }
    }

    // The file may have been changed while waiting for DevOps, and the positions would be wrong.
    if (document.version === version) {
        diagnostics.set(document.uri, found);
    }
}

export function showConflicts(document: TextDocument, conflicts: Conflict[], diagnostics: DiagnosticCollection): void {
    diagnostics.set(document.uri, conflicts.map(({ object, reservedBy }) =>
        createDiagnostic(document, object, DiagnosticSeverity.Error, conflictMessage(object, reservedBy))));
}

export function conflictMessage(object: AlObject, reservedBy: ObjectEntry): string {
    const creator = reservedBy.createdBy ? `, created by ${reservedBy.createdBy}` : '';
    return `Object ID ${object.id} (${object.type}) is already reserved by '${reservedBy.name}' in the app '${reservedBy.app}'${creator}.`;
}

function createDiagnostic(document: TextDocument, object: AlObject, severity: DiagnosticSeverity, message: string): Diagnostic {
    const start = document.positionAt(object.idOffset);
    const end = document.positionAt(object.idOffset + String(object.id).length);
    return new Diagnostic(new Range(start, end), message, severity);
}

/**
 * When a file is copied and then changed or deleted, the original still uses the ID.
 * In that case the ID can't be released.
 */
async function excludeObjectsStillInUse(objects: AlObject[], appDirectory: string): Promise<AlObject[]> {
    if (objects.length === 0) {
        return [];
    }
    const inUse = await findObjectsInDirectory(appDirectory);
    return objects.filter((object) => !inUse.some((other) => hasSameId(object, other)));
}

async function findObjectsInDirectory(directory: string): Promise<AlObject[]> {
    const files = await workspace.findFiles(new RelativePattern(Uri.file(directory), '**/*.al'), null);
    const contents = await Promise.all(files.map((file) => fs.readFile(file.fsPath, 'utf8')));
    return contents.flatMap(parseAlObjects);
}

function hasSameId(a: AlObject, b: AlObject): boolean {
    return a.type === b.type && a.id === b.id;
}
