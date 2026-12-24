import { DevOpsClient, FileChange } from '../devops/devops-client';
import { FileChanges, TableRename } from './file-changes';
import { fieldsFile, RegistryItem } from './registry-item';

/** What is stored in the registry for each ID. */
export interface Entry {
    name: string;
    app: string;
    /** Only in objects: name of the extended object. */
    extends?: string;
    /** Only in fields: object that declares the field, e.g. "tableextension 50100". */
    object?: string;
    /** E-mail of who reserved the ID. */
    createdBy?: string;
    /** Only in deleted fields. Their IDs may be in a customer's database, so they stay reserved. */
    status?: 'retired';
}

/** Content of a registry file, e.g. objects/table.json. The key is the ID. */
export type Entries = Record<string, Entry>;

/** An item whose ID is already reserved by another one. */
export interface Conflict {
    item: RegistryItem;
    reservedBy: Entry;
}

export interface SaveRequest extends FileChanges {
    app: string;
    /** E-mail of the signed-in developer. */
    user: string;
}

type GetEntries = (file: string) => Entries;

interface RegistryFile {
    entries: Entries;
    isNew: boolean;
}

const MAX_ATTEMPTS = 8;
const MAX_PARALLEL_READS = 20;

/**
 * Registry of the IDs of a client, stored as JSON files in a DevOps repository.
 * There is one file for each group of IDs that must be unique: an object type, or the fields of a table.
 */
export class IdRegistry {
    private lastUpdate: Promise<unknown> = Promise.resolve();

    constructor(private readonly client: DevOpsClient) { }

    /** Returns the entries of each file. */
    async getEntries(files: string[]): Promise<Map<string, Entries>> {
        const content = await this.readFiles(files, await this.client.getLastCommit());
        return new Map([...content].map(([file, { entries }]) => [file, entries]));
    }

    /** `unsavedIds` are IDs already used in the editor, but not reserved yet. */
    async getNextId(file: string, from: number, to: number, unsavedIds: number[] = []): Promise<number> {
        const entries = (await this.getEntries([file])).get(file)!;
        for (let id = from; id <= to; id++) {
            if (!entries[id] && !unsavedIds.includes(id)) {
                return id;
            }
        }
        throw new Error(`There are no more available IDs in '${file}' between ${from} and ${to}.`);
    }

    /** Reserves and releases IDs in a single commit. Returns the items that could not be reserved. */
    async save({ app, user, previous, current, removed, renamedTables }: SaveRequest): Promise<Conflict[]> {
        const files = [
            ...[...current, ...removed].map((item) => item.file),
            ...renamedTables.flatMap(({ from, to }) => [from.file, fieldsFile(from.name), fieldsFile(to.name)])
        ];

        return this.update(files, app, (getEntries, actions) => {
            renamedTables.forEach((rename) => moveFields(rename, app, getEntries, actions));
            removed.forEach((item) => release(item, app, getEntries, actions));

            const conflicts: Conflict[] = [];
            for (const item of current) {
                const entries = getEntries(item.file);
                const reserved = entries[item.id];
                const beforeSave = previous.find((old) => old.file === item.file && old.id === item.id);
                const wasRenamed = reserved && beforeSave && isSameItem(reserved, beforeSave, app);

                if (reserved && !wasRenamed && !isSameItem(reserved, item, app)) {
                    conflicts.push({ item, reservedBy: reserved });
                    continue;
                }
                // Saving or renaming an item doesn't change who created it.
                const entry = toEntry(item, app, reserved ? reserved.createdBy : user);
                if (JSON.stringify(entry) !== JSON.stringify(reserved)) {
                    entries[item.id] = entry;
                    actions.push(`${reserved ? 'Update' : 'Reserve'} ${describe(item)}`);
                }
            }
            return conflicts;
        });
    }

    /** Makes the IDs of deleted fields available again. */
    async releaseRetired(file: string, ids: string[], app: string): Promise<void> {
        await this.update([file], app, (getEntries, actions) => {
            const entries = getEntries(file);
            for (const id of ids) {
                // Someone may have used the field again since the list was shown.
                if (entries[id]?.status === 'retired' && entries[id].app === app) {
                    delete entries[id];
                    actions.push(`Release retired field ${id} in ${file}`);
                }
            }
        });
    }

    /** Updates run one at a time, so that "Save All" doesn't conflict with itself. */
    private update<T>(files: string[], app: string, change: ChangeEntries<T>): Promise<T> {
        const run = () => this.updateWithRetry([...new Set(files)], app, change);
        const result = this.lastUpdate.then(run, run);
        this.lastUpdate = result;
        return result;
    }

    /**
     * Reads the files, changes them in memory and saves them.
     * If someone else saved in the meantime DevOps refuses the push. Everything is then done again
     * from the new content, so the other person's IDs are never overwritten.
     */
    private async updateWithRetry<T>(paths: string[], app: string, change: ChangeEntries<T>): Promise<T> {
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            // The push must use this same commit. Never get a newer one before pushing.
            const commit = await this.client.getLastCommit();
            const files = await this.readFiles(paths, commit);
            const contentBefore = new Map(paths.map((path) => [path, serialize(files.get(path)!.entries)]));

            const actions: string[] = [];
            const result = change((path) => files.get(path)!.entries, actions);

            const changes: FileChange[] = paths
                .map((path) => ({
                    path,
                    content: serialize(files.get(path)!.entries),
                    isNew: files.get(path)!.isNew
                }))
                .filter(({ path, content }) => content !== contentBefore.get(path));

            if (changes.length === 0 || await this.client.push(commit, changes, summarize(actions, app))) {
                return result;
            }
            await waitRandomTime(attempt);
        }
        throw new Error('The ID registry is being changed by someone else. Try again.');
    }

    private async readFiles(paths: string[], commit: string | undefined): Promise<Map<string, RegistryFile>> {
        const files = new Map<string, RegistryFile>();
        for (let start = 0; start < paths.length; start += MAX_PARALLEL_READS) {
            await Promise.all(paths.slice(start, start + MAX_PARALLEL_READS).map(async (path) => {
                const content = commit && await this.client.readFile(path, commit);
                files.set(path, { entries: parseEntries(content, path), isNew: content === undefined });
            }));
        }
        return files;
    }
}

/** Changes the entries and adds a description of each change to `actions`, for the commit message. */
type ChangeEntries<T> = (getEntries: GetEntries, actions: string[]) => T;

/** Checks if the ID is reserved by this same item, and not by another one. */
export function isSameItem(entry: Entry, item: RegistryItem, app: string): boolean {
    return entry.app === app && entry.name.toLowerCase() === item.name.toLowerCase();
}

/** Moves all the fields of a renamed table, including the ones added by other apps, to its new file. */
function moveFields({ from, to }: TableRename, app: string, getEntries: GetEntries, actions: string[]): void {
    const table = getEntries(from.file)[from.id];
    if (!table || !isSameItem(table, from, app)) {
        return; // The table isn't ours, or someone has already registered the new name.
    }

    const oldFields = getEntries(fieldsFile(from.name));
    const newFields = getEntries(fieldsFile(to.name));
    for (const id of Object.keys(oldFields)) {
        if (!newFields[id]) {
            newFields[id] = oldFields[id];
            delete oldFields[id];
        }
    }
    actions.push(`Rename table ${from.name} to ${to.name}`);
}

/** The ID of a deleted object can be used again. The ID of a deleted field stays reserved, as retired. */
function release(item: RegistryItem, app: string, getEntries: GetEntries, actions: string[]): void {
    const entries = getEntries(item.file);
    const entry = entries[item.id];
    if (!entry || entry.status === 'retired' || !isSameItem(entry, item, app)) {
        return;
    }

    if (item.kind === 'field') {
        entries[item.id] = { ...entry, status: 'retired' };
        actions.push(`Retire ${describe(item)}`);
    } else {
        delete entries[item.id];
        actions.push(`Release ${describe(item)}`);
    }
}

function toEntry(item: RegistryItem, app: string, createdBy: string | undefined): Entry {
    return {
        name: item.name,
        app,
        ...(item.extends && { extends: item.extends }),
        ...(item.object && { object: item.object }),
        ...(createdBy && { createdBy })
    };
}

function describe(item: RegistryItem): string {
    return item.kind === 'field' ? `field ${item.id} in ${item.scope}` : `${item.scope} ${item.id}`;
}

function parseEntries(content: string | undefined, path: string): Entries {
    if (!content?.trim()) {
        return {};
    }
    try {
        return JSON.parse(content.replace(/^\uFEFF/, ''));
    } catch {
        // Never treat an invalid file as empty: every ID in it would look available.
        throw new Error(`The registry file '${path}' is not valid JSON. Fix it in DevOps before continuing.`);
    }
}

/** JavaScript sorts numeric keys, so the IDs are always in ascending order. */
function serialize(entries: Entries): string {
    return JSON.stringify(entries, null, 2) + '\n';
}

function summarize(actions: string[], app: string): string {
    const summary = actions.length > 3 ? `Update ${actions.length} IDs` : actions.join(', ');
    return `${summary} (${app})`;
}

function waitRandomTime(attempt: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, Math.random() * 100 * attempt));
}
