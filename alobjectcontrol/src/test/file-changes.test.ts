import * as assert from 'assert';
import { describe, it } from 'mocha';
import { parseAlObjects } from '../al/al-parser';
import { getFileChanges } from '../registry/file-changes';
import { fieldsFile } from '../registry/registry-item';

describe('getFileChanges', () => {
    const extension = (table: string, ...fields: string[]) =>
        `tableextension 50100 Ext extends ${table} { fields { ${toCode(fields)} } }`;
    const table = (name: string, ...fields: string[]) => `table 50100 ${name} { fields { ${toCode(fields)} } }`;
    const toCode = (fields: string[]) => fields.map((field) => `field(${field}; Integer) { }`).join(' ');

    /** `otherFiles` is the code in the rest of the app. */
    const compare = (before: string, after: string, otherFiles = '') =>
        getFileChanges(parseAlObjects(before), parseAlObjects(after), async () => parseAlObjects(`${after}\n${otherFiles}`));

    it('finds removed fields', async () => {
        const { removed } = await compare(extension('Customer', '50100; A', '50101; B'), extension('Customer', '50101; B'));
        assert.deepStrictEqual(removed.map(({ kind, id }) => [kind, id]), [['field', 50100]]);
    });

    it('removes everything when the file is deleted', async () => {
        const { removed } = await compare(extension('Customer', '50100; A'), '');
        assert.deepStrictEqual(removed.map(({ kind }) => kind), ['object', 'field']);
    });

    it('does not read the app when nothing was removed or renamed', async () => {
        const before = parseAlObjects(extension('Customer', '50100; A'));
        const after = parseAlObjects(extension('Customer', '50100; Renamed', '50101; B'));
        await getFileChanges(before, after, () => assert.fail('It should not be called'));
    });

    it('detects that a table was renamed, without removing its fields', async () => {
        const { removed, renamedTables, previous } = await compare(table('Old', '1; A', '2; B'), table('New', '1; A'));
        assert.deepStrictEqual(renamedTables.map(({ from, to }) => [from.name, to.name]), [['Old', 'New']]);
        assert.deepStrictEqual(removed.map(({ id, file }) => [id, file]), [[2, fieldsFile('New')]]);
        assert.ok(previous.every(({ kind, file }) => kind === 'object' || file === fieldsFile('New')));
    });

    it('keeps the fields of the original when a copy is changed', async () => {
        const original = table('Original', '1; A');
        const renamedCopy = await compare(original, table('Copy', '1; A'), original);
        assert.deepStrictEqual([renamedCopy.removed, renamedCopy.renamedTables], [[], []]);

        const newId = await compare(original, 'table 50101 Copy { }', original);
        assert.deepStrictEqual(newId.removed, []);
    });

    it('uses valid file names that ignore the case', () => {
        assert.strictEqual(fieldsFile('Sales Header'), '/fields/sales header.json');
        assert.strictEqual(fieldsFile('customer'), fieldsFile('Customer'));
        assert.strictEqual(fieldsFile('Sales/Purchase'), '/fields/sales%2fpurchase.json');
    });
});
