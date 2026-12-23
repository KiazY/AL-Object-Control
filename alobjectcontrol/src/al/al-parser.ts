export interface AlObject {
    /** Object type in lowercase, e.g. "tableextension". */
    type: string;
    id: number;
    name: string;
    /** Name of the extended object. Only set for extension objects. */
    extends?: string;
    /** Position of the ID in the file, used to show diagnostics. */
    idOffset: number;
}

export const OBJECT_TYPES = [
    'table', 'tableextension', 'page', 'pageextension', 'report', 'reportextension',
    'codeunit', 'xmlport', 'query', 'enum', 'enumextension', 'permissionset'
];

const TYPE = OBJECT_TYPES.join('|');
// "Quoted name" or UnquotedName
const NAME = String.raw`"(?:[^"\r\n]|"")+"|[^\s".{]+`;
// The extended object can have a namespace: Microsoft.Sales.Customer.Customer
const NAMESPACE = String.raw`(?:\w+\.)*`;

const OBJECT_DECLARATION = new RegExp(
    String.raw`^[ \t]*(${TYPE})\s+(\d+)\s+(${NAME})(?:\s+extends\s+${NAMESPACE}(${NAME}))?`,
    'gim'
);

/** Finds every object declared in an AL file. */
export function parseAlObjects(fileContent: string): AlObject[] {
    const code = blankBlockComments(fileContent);

    return [...code.matchAll(OBJECT_DECLARATION)].map((match) => {
        const [declaration, type, id, name, extendedName] = match;
        const object: AlObject = {
            type: type.toLowerCase(),
            id: Number(id),
            name: unquote(name),
            idOffset: match.index + declaration.indexOf(id)
        };
        if (extendedName) {
            object.extends = unquote(extendedName);
        }
        return object;
    });
}

/**
 * Replaces block comments with spaces, so that positions in the file don't change.
 * Strings and line comments are also matched (but kept), because they can contain "/*".
 */
function blankBlockComments(fileContent: string): string {
    const stringOrComment = /'(?:[^'\r\n]|'')*'|"[^"\r\n]*"|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
    return fileContent.replace(stringOrComment, (text) =>
        text.startsWith('/*') ? text.replace(/[^\r\n]/g, ' ') : text
    );
}

function unquote(name: string): string {
    return name.startsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name;
}
