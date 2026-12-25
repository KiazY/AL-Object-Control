import { AlObject } from '../al/al-parser';

/** Anything with an ID to reserve: an object or a table field. */
export interface RegistryItem {
    kind: 'object' | 'field';
    /** Registry file with the ID. An ID must be unique within its file. */
    file: string;
    id: number;
    name: string;
    /** Where the ID must be unique: the object type or the table name. Shown in messages. */
    scope: string;
    /** Position of the ID in the AL file. */
    idOffset: number;
    /** Only in objects: name of the extended object. */
    extends?: string;
    /** Only in fields: object that declares the field, e.g. "tableextension 50100". */
    object?: string;
}

/** Converts AL objects, and the fields inside them, to registry items. */
export function toItems(objects: AlObject[]): RegistryItem[] {
    return objects.flatMap((object) => {
        const tableName = getTableName(object);
        return [
            {
                kind: 'object' as const,
                file: objectsFile(object.type),
                id: object.id,
                name: object.name,
                scope: object.type,
                idOffset: object.idOffset,
                extends: object.extends
            },
            ...object.fields.map((field) => ({
                kind: 'field' as const,
                file: fieldsFile(tableName),
                id: field.id,
                name: field.name,
                scope: tableName,
                idOffset: field.idOffset,
                object: `${object.type} ${object.id}`
            }))
        ];
    });
}

/** The fields of an extension belong to the extended table, together with the ones of other extensions. */
export function getTableName(object: AlObject): string {
    return object.extends ?? object.name;
}

export function objectsFile(type: string): string {
    return `/objects/${type}.json`;
}

/** In lowercase, because AL ignores the case of names but Git doesn't. */
export function fieldsFile(tableName: string): string {
    // Characters that can't be used in file names, e.g. in the table "Sales/Purchase", become %2f.
    const fileName = tableName.toLowerCase().replace(/[\\/:*?"<>|%]/g,
        (character) => '%' + character.charCodeAt(0).toString(16));
    return `/fields/${fileName}.json`;
}

export function hasSameId(a: RegistryItem, b: RegistryItem): boolean {
    return a.file === b.file && a.id === b.id;
}
