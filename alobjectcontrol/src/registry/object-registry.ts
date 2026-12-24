import { AlObject } from '../al/al-parser';
import { DevOpsClient, FileChange } from '../devops/devops-client';

/** What is stored in the registry for each object ID. */
export interface ObjectEntry {
    name: string;
    app: string;
    extends?: string;
    /** E-mail of who reserved the ID. */
    createdBy?: string;
}

/** Content of a registry file, e.g. objects/table.json. The key is the object ID. */
export type ObjectEntries = Record<string, ObjectEntry>;

/** An object whose ID is already reserved by another object. */
export interface Conflict {
    object: AlObject;
    reservedBy: ObjectEntry;
}

export interface SaveRequest {
    app: string;
    /** E-mail of the signed-in developer. */
    user: string;
    /** Objects in the file before it was saved. Used to detect renames. */
    previous: AlObject[];
    current: AlObject[];
    /** Objects that no longer exist and whose ID can be used again. */
    toRelease: AlObject[];
}

const MAX_ATTEMPTS = 8;

/**
 * Registry of the object IDs of a client, stored as JSON files in a DevOps repository.
 * There is one file for each object type, because IDs must be unique within the type.
 */
export class ObjectRegistry {
    private lastUpdate: Promise<unknown> = Promise.resolve();

    constructor(private readonly client: DevOpsClient) { }

    async getEntries(type: string): Promise<ObjectEntries> {
        const commit = await this.client.getLastCommit();
        return (await this.readFiles([type], commit)).get(type)!.entries;
    }

    async getNextId(type: string, from: number, to: number): Promise<number> {
        const entries = await this.getEntries(type);
        for (let id = from; id <= to; id++) {
            if (!entries[id]) {
                return id;
            }
        }
        throw new Error(`There are no more available IDs for '${type}' between ${from} and ${to}.`);
    }

    /** Reserves and releases IDs in a single commit. Returns the objects that could not be reserved. */
    async save({ app, user, previous, current, toRelease }: SaveRequest): Promise<Conflict[]> {
        const comment = [
            ...current.map((object) => `Reserve ${object.type} ${object.id}`),
            ...toRelease.map((object) => `Release ${object.type} ${object.id}`)
        ];

        return this.update([...current, ...toRelease], summarize(comment, app), (getEntries) => {
            for (const object of toRelease) {
                const entries = getEntries(object.type);
                if (entries[object.id] && isSameObject(entries[object.id], object, app)) {
                    delete entries[object.id];
                }
            }

            const conflicts: Conflict[] = [];
            for (const object of current) {
                const entries = getEntries(object.type);
                const reserved = entries[object.id];
                const beforeSave = previous.find((old) => old.type === object.type && old.id === object.id);
                const wasRenamed = reserved && beforeSave && isSameObject(reserved, beforeSave, app);

                if (reserved && !wasRenamed && !isSameObject(reserved, object, app)) {
                    conflicts.push({ object, reservedBy: reserved });
                } else {
                    // Saving or renaming an object doesn't change who created it.
                    entries[object.id] = toEntry(object, app, reserved ? reserved.createdBy : user);
                }
            }
            return conflicts;
        });
    }

    /** Updates run one at a time, so that "Save All" doesn't conflict with itself. */
    private update<T>(objects: AlObject[], comment: string, change: ChangeEntries<T>): Promise<T> {
        const run = () => this.updateWithRetry(objects, comment, change);
        const result = this.lastUpdate.then(run, run);
        this.lastUpdate = result;
        return result;
    }

    /**
     * Reads the files, changes them in memory and saves them.
     * If someone else saved in the meantime DevOps refuses the push. Everything is then done again
     * from the new content, so the other person's IDs are never overwritten.
     */
    private async updateWithRetry<T>(objects: AlObject[], comment: string, change: ChangeEntries<T>): Promise<T> {
        const types = [...new Set(objects.map((object) => object.type))];

        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            // The push must use this same commit. Never get a newer one before pushing.
            const commit = await this.client.getLastCommit();
            const files = await this.readFiles(types, commit);
            const contentBefore = new Map(types.map((type) => [type, serialize(files.get(type)!.entries)]));

            const result = change((type) => files.get(type)!.entries);

            const changes: FileChange[] = types
                .map((type) => ({
                    type,
                    path: filePath(type),
                    content: serialize(files.get(type)!.entries),
                    isNew: files.get(type)!.isNew
                }))
                .filter((file) => file.content !== contentBefore.get(file.type))
                .map(({ path, content, isNew }) => ({ path, content, isNew }));

            if (changes.length === 0 || await this.client.push(commit, changes, comment)) {
                return result;
            }
            await waitRandomTime(attempt);
        }
        throw new Error('The ID registry is being changed by someone else. Save the file again to retry.');
    }

    private async readFiles(types: string[], commit: string | undefined): Promise<Map<string, RegistryFile>> {
        const files = await Promise.all(types.map(async (type): Promise<[string, RegistryFile]> => {
            const content = commit && await this.client.readFile(filePath(type), commit);
            return [type, { entries: parseEntries(content, filePath(type)), isNew: content === undefined }];
        }));
        return new Map(files);
    }
}

type ChangeEntries<T> = (getEntries: (type: string) => ObjectEntries) => T;

interface RegistryFile {
    entries: ObjectEntries;
    isNew: boolean;
}

/** Checks if the ID is reserved by this same object, and not by another one. */
export function isSameObject(entry: ObjectEntry, object: AlObject, app: string): boolean {
    return entry.app === app && entry.name.toLowerCase() === object.name.toLowerCase();
}

function toEntry(object: AlObject, app: string, createdBy: string | undefined): ObjectEntry {
    return {
        name: object.name,
        app,
        ...(object.extends && { extends: object.extends }),
        ...(createdBy && { createdBy })
    };
}

function filePath(type: string): string {
    return `/objects/${type}.json`;
}

function parseEntries(content: string | undefined, path: string): ObjectEntries {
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
function serialize(entries: ObjectEntries): string {
    return JSON.stringify(entries, null, 2) + '\n';
}

function summarize(actions: string[], app: string): string {
    const summary = actions.length > 3 ? `Update ${actions.length} objects` : actions.join(', ');
    return `${summary} (${app})`;
}

function waitRandomTime(attempt: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, Math.random() * 100 * attempt));
}
