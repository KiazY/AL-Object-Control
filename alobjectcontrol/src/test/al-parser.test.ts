import * as assert from 'assert';
import { describe, it } from 'mocha';
import { parseAlObjects } from '../al/al-parser';

describe('parseAlObjects', () => {
    it('reads type, id, name and position', () => {
        const code = 'namespace My.App;\r\n\r\nTable 50100 "My ""Big"" Table"\r\n{\r\n}';
        const [object] = parseAlObjects(code);
        assert.deepStrictEqual(object, { type: 'table', id: 50100, name: 'My "Big" Table', idOffset: code.indexOf('50100') });
    });

    it('reads the extended object, with or without quotes and namespace', () => {
        const extended = (target: string) => parseAlObjects(`tableextension 50100 MyExt extends ${target}\n{`)[0].extends;
        assert.strictEqual(extended('Customer'), 'Customer');
        assert.strictEqual(extended('"Sales Header"'), 'Sales Header');
        assert.strictEqual(extended('Microsoft.Sales.Document."Sales Header"'), 'Sales Header');
        assert.strictEqual(extended('Microsoft.Sales.Customer.Customer'), 'Customer');
    });

    it('ignores comments and code that only looks like a declaration', () => {
        const code = [
            '// table 50000 Old',
            '// see /* here',
            '/*',
            'table 50001 Old',
            '*/',
            'permissionset 50100 MyPermissions',
            '{',
            "    Caption = 'page 50002 Text /*';",
            '    Permissions = table 50003 = X;',
            '}'
        ].join('\n');
        assert.deepStrictEqual(parseAlObjects(code).map((object) => object.id), [50100]);
    });

    it('finds several objects in the same file', () => {
        const code = 'enum 50100 A\n{\n}\ncodeunit 50101 B\n{\n}';
        assert.deepStrictEqual(parseAlObjects(code).map((object) => object.id), [50100, 50101]);
    });
});
