export interface AlField {
    id: number;
    name: string;
    /** Position of the ID in the file, used to show diagnostics. */
    idOffset: number;
}

export interface AlObject {
    /** Object type in lowercase, e.g. "tableextension". */
    type: string;
    id: number;
    name: string;
    /** Name of the extended object. Only set for extension objects. */
    extends?: string;
    /** Position of the ID in the file, used to show diagnostics. */
    idOffset: number;
    /** Only tables and table extensions have fields. */
    fields: AlField[];
}

export const OBJECT_TYPES = [
    'table', 'tableextension', 'page', 'pageextension', 'report', 'reportextension',
    'codeunit', 'xmlport', 'query', 'enum', 'enumextension', 'permissionset'
];

const TYPE = OBJECT_TYPES.join('|');
// "Quoted name" or UnquotedName
const NAME = String.raw`"(?:[^"\r\n]|"")+"|[^\s".{;=]+`;
// The extended object can have a namespace: Microsoft.Sales.Customer.Customer
const NAMESPACE = String.raw`(?:\w+\.)*`;

const OBJECT_DECLARATION = new RegExp(
    String.raw`^[ \t]*(${TYPE})\s+(\d+)\s+(${NAME})(?:\s+extends\s+${NAMESPACE}(${NAME}))?`,
    'gim'
);
// field(50100; "My Field"; Code[20])
const FIELD_DECLARATION = new RegExp(String.raw`\bfield\s*\(\s*(\d+)\s*;\s*(${NAME})\s*;`, 'gi');

/** Finds every object declared in an AL file, and the fields of its tables. */
export function parseAlObjects(fileContent: string): AlObject[] {
    const code = blankCommentsAndTexts(fileContent);
    const declarations = [...code.matchAll(OBJECT_DECLARATION)];

    return declarations.map((match, index) => {
        const [declaration, type, id, name, extendedName] = match;
        const object: AlObject = {
            type: type.toLowerCase(),
            id: Number(id),
            name: unquote(name),
            idOffset: match.index + declaration.indexOf(id),
            fields: []
        };
        if (extendedName) {
            object.extends = unquote(extendedName);
        }
        if (isTable(object)) {
            // The object ends where the next one starts.
            const end = declarations[index + 1]?.index ?? code.length;
            object.fields = parseFields(code.slice(match.index, end), match.index);
        }
        return object;
    });
}

/** Finds the table or table extension that contains the position. */
export function findTableAt(fileContent: string, offset: number): AlObject | undefined {
    const object = parseAlObjects(fileContent).findLast(({ idOffset }) => idOffset < offset);
    return object && isTable(object) ? object : undefined;
}

function isTable(object: AlObject): boolean {
    return object.type === 'table' || object.type === 'tableextension';
}

function parseFields(objectCode: string, objectOffset: number): AlField[] {
    return [...objectCode.matchAll(FIELD_DECLARATION)].map((match) => {
        const [declaration, id, name] = match;
        return { id: Number(id), name: unquote(name), idOffset: objectOffset + match.index + declaration.indexOf(id) };
    });
}

/**
 * Replaces comments and texts with spaces, so that positions in the file don't change.
 * Quoted names are also matched (but kept), because they can contain "/*", "//" or apostrophes.
 */
function blankCommentsAndTexts(fileContent: string): string {
    const nameTextOrComment = /"[^"\r\n]*"|'(?:[^'\r\n]|'')*'|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
    return fileContent.replace(nameTextOrComment, (match) =>
        match.startsWith('"') ? match : match.replace(/[^\r\n]/g, ' ')
    );
}

function unquote(name: string): string {
    return name.startsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name;
}
