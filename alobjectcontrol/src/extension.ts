import * as vscode from 'vscode';
import { readIfExists } from './al/al-app';
import { AlObject, OBJECT_TYPES, parseAlObjects } from './al/al-parser';
import { createConfigFile } from './config';
import {
    conflictMessage, getNextId, releaseDeletedObjects, reserveSavedObjects,
    reserveWorkspaceObjects, showConflicts, updateDiagnostics
} from './object-control';

// Matches a line that is still being written, e.g. "table" or "table 50100"
const INCOMPLETE_DECLARATION = new RegExp(String.raw`^\s*(${OBJECT_TYPES.join('|')})(?:\s+\d+)?\s*$`, 'i');

let output: vscode.LogOutputChannel;
let diagnostics: vscode.DiagnosticCollection;

export function activate(context: vscode.ExtensionContext) {
    output = vscode.window.createOutputChannel('AL Object Control', { log: true });
    diagnostics = vscode.languages.createDiagnosticCollection('al-object-control');

    context.subscriptions.push(
        output,
        diagnostics,
        vscode.languages.registerCompletionItemProvider({ language: 'al' }, { provideCompletionItems: suggestNextId }),
        vscode.commands.registerCommand('alobjectcontrol.createConfigFile', () =>
            runAndReport('Could not create the config file', createConfigFile)),
        vscode.commands.registerCommand('alobjectcontrol.reserveWorkspaceObjects', () =>
            runAndReport('Could not reserve the workspace objects', reserveWorkspace)),
        reserveOnSave(),
        releaseOnDelete(),
        vscode.window.onDidChangeActiveTextEditor((editor) => editor && refreshDiagnostics(editor.document)),
        vscode.workspace.onDidCloseTextDocument((document) => diagnostics.delete(document.uri))
    );

    if (vscode.window.activeTextEditor) {
        void refreshDiagnostics(vscode.window.activeTextEditor.document);
    }
}

async function suggestNextId(document: vscode.TextDocument, position: vscode.Position) {
    const textBeforeCursor = document.lineAt(position.line).text.substring(0, position.character);
    const declaration = textBeforeCursor.match(INCOMPLETE_DECLARATION);
    if (!declaration) {
        return undefined;
    }

    const nextId = await runAndReport('Could not get the next ID', () => getNextId(document, declaration[1].toLowerCase()));
    if (nextId === undefined) {
        return undefined;
    }
    const item = new vscode.CompletionItem(String(nextId), vscode.CompletionItemKind.Value);
    item.detail = 'Next available AL object ID';
    return [item];
}

function reserveOnSave(): vscode.Disposable {
    // Objects that were in each file before saving. They must be read before the file is overwritten.
    const objectsBeforeSave = new Map<string, AlObject[]>();

    return vscode.Disposable.from(
        vscode.workspace.onWillSaveTextDocument((event) => {
            const { document } = event;
            if (isAlFile(document)) {
                event.waitUntil(readObjects(document.uri).then((objects) => {
                    objectsBeforeSave.set(document.uri.toString(), objects);
                }));
            }
        }),
        vscode.workspace.onDidSaveTextDocument(async (document) => {
            if (!isAlFile(document)) {
                return;
            }
            const previous = objectsBeforeSave.get(document.uri.toString()) ?? [];
            objectsBeforeSave.delete(document.uri.toString());

            const conflicts = await runAndReport('The object ID was NOT reserved', () => reserveSavedObjects(document, previous));
            if (conflicts) {
                showConflicts(document, conflicts, diagnostics);
                for (const { object, reservedBy } of conflicts) {
                    void vscode.window.showErrorMessage(conflictMessage(object, reservedBy));
                }
            }
        })
    );
}

function releaseOnDelete(): vscode.Disposable {
    // Objects in the files about to be deleted. They can't be read after the files are gone.
    const objectsToDelete = new Map<string, AlObject[]>();

    return vscode.Disposable.from(
        vscode.workspace.onWillDeleteFiles((event) => {
            const alFiles = event.files.filter((file) => file.fsPath.toLowerCase().endsWith('.al'));
            event.waitUntil(Promise.all(alFiles.map(async (file) => {
                objectsToDelete.set(file.toString(), await readObjects(file));
            })));
        }),
        vscode.workspace.onDidDeleteFiles(async (event) => {
            for (const file of event.files) {
                const objects = objectsToDelete.get(file.toString()) ?? [];
                objectsToDelete.delete(file.toString());
                if (objects.length > 0) {
                    await runAndReport('The object ID was NOT released', () => releaseDeletedObjects(file, objects));
                }
            }
        })
    );
}

async function reserveWorkspace(): Promise<void> {
    const { objectCount, conflicts, errors } = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Reserving the workspace object IDs...' },
        reserveWorkspaceObjects
    );

    if (conflicts.length === 0 && errors.length === 0) {
        void vscode.window.showInformationMessage(`${objectCount} object IDs are reserved.`);
        return;
    }
    conflicts.forEach(({ object, reservedBy }) => output.error(`'${object.name}': ${conflictMessage(object, reservedBy)}`));
    errors.forEach((error) => output.error(error));
    output.show();
    void vscode.window.showWarningMessage(
        `${objectCount} object IDs are reserved, with ${conflicts.length} conflicts and ${errors.length} errors. See the output for details.`);
}

/** Runs in the background, so errors only go to the output and don't interrupt the user. */
async function refreshDiagnostics(document: vscode.TextDocument): Promise<void> {
    if (!isAlFile(document)) {
        return;
    }
    try {
        await updateDiagnostics(document, diagnostics);
    } catch (error) {
        output.warn(`Could not check the IDs of '${document.uri.fsPath}': ${getMessage(error)}`);
    }
}

/** Runs an action and, if it fails, shows the error to the user and returns undefined. */
async function runAndReport<T>(failureMessage: string, action: () => Promise<T>): Promise<T | undefined> {
    try {
        return await action();
    } catch (error) {
        output.error(`${failureMessage}: ${getMessage(error)}`);
        void vscode.window.showErrorMessage(`${failureMessage}. ${getMessage(error)}`);
        return undefined;
    }
}

function isAlFile(document: vscode.TextDocument): boolean {
    return document.languageId === 'al' && document.uri.scheme === 'file';
}

async function readObjects(file: vscode.Uri): Promise<AlObject[]> {
    return parseAlObjects(await readIfExists(file.fsPath) ?? '');
}

function getMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
