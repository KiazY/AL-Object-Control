import { AlObject } from '../al/al-parser';
import { fieldsFile, hasSameId, RegistryItem, toItems } from './registry-item';

/** A table that has a new name, and whose fields must move to another registry file. */
export interface TableRename {
    from: RegistryItem;
    to: RegistryItem;
}

export interface FileChanges {
    previous: RegistryItem[];
    current: RegistryItem[];
    /** Items that no longer exist in the app. */
    removed: RegistryItem[];
    renamedTables: TableRename[];
}

/**
 * Compares the objects of an AL file before and after it was saved or deleted.
 * `readAppObjects` returns all the objects of the app. It's slow, so it's only used when needed.
 */
export async function getFileChanges(
    before: AlObject[], after: AlObject[], readAppObjects: () => Promise<AlObject[]>
): Promise<FileChanges> {
    const current = toItems(after);
    const isInFile = (item: RegistryItem) => current.some((other) => hasSameId(item, other));

    let previous = toItems(before);
    let renamedTables = findRenamedTables(previous, current);
    if (renamedTables.length === 0 && previous.every(isInFile)) {
        return { previous, current, removed: [], renamedTables };
    }

    // When a file is copied and then changed or deleted, the original still uses the names and IDs.
    const inUse = toItems(await readAppObjects());
    renamedTables = renamedTables.filter(({ from }) =>
        !inUse.some((item) => item.kind === 'object' && item.file === from.file && sameName(item, from)));

    // From here on, the fields of a renamed table are compared using its new name.
    previous = previous.map((item) => {
        const rename = renamedTables.find(({ from }) => item.file === fieldsFile(from.name));
        return rename ? { ...item, file: fieldsFile(rename.to.name), scope: rename.to.name } : item;
    });
    const removed = previous.filter((item) => !isInFile(item) && !inUse.some((other) => hasSameId(item, other)));
    return { previous, current, removed, renamedTables };
}

function findRenamedTables(previous: RegistryItem[], current: RegistryItem[]): TableRename[] {
    return previous
        .filter((item) => item.kind === 'object' && item.scope === 'table')
        .flatMap((from) => {
            const to = current.find((item) => hasSameId(item, from));
            return to && !sameName(from, to) ? [{ from, to }] : [];
        });
}

function sameName(a: RegistryItem, b: RegistryItem): boolean {
    return a.name.toLowerCase() === b.name.toLowerCase();
}
