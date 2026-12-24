import * as assert from 'assert';
import { describe, it } from 'mocha';
import { findTableAt, parseAlObjects } from '../al/al-parser';

describe('parseAlObjects', () => {
    it('reads type, id, name and position', () => {
        const code = 'namespace My.App;\r\n\r\nTable 50100 "My ""Big"" Table"\r\n{\r\n}';
        const [object] = parseAlObjects(code);
        assert.deepStrictEqual(object, { type: 'table', id: 50100, name: 'My "Big" Table', idOffset: code.indexOf('50100'), fields: [] });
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
            '    Permissions = table 50003 = X,',
            '    table 50004 = X;',
            '}'
        ].join('\n');
        assert.deepStrictEqual(parseAlObjects(code).map((object) => object.id), [50100]);
    });

    it('finds the fields of tables and table extensions, but not of pages', () => {
        const code = [
            'tableextension 50100 CustomerExt extends Customer',
            '{',
            '    fields',
            '    {',
            '        field(50100; "Loyalty; Level"; Code[20])',
            "        { Caption = 'field(1; Text; Integer)'; }",
            '        // field(50101; Old; Integer) { }',
            '        FIELD ( 50102 ; Points ; Integer ) { }',
            '        modify(Name) { }',
            '    }',
            '    fieldgroups { addlast(DropDown; Points) { } }',
            '}',
            'page 50100 P',
            '{',
            '    field(1; Rec.Points; Integer) { }',
            '}'
        ].join('\n');
        const [table, page] = parseAlObjects(code);
        assert.deepStrictEqual(table.fields.map(({ id, name }) => [id, name]), [[50100, 'Loyalty; Level'], [50102, 'Points']]);
        assert.strictEqual(table.fields[1].idOffset, code.indexOf('50102'));
        assert.deepStrictEqual(page.fields, []);

        assert.strictEqual(findTableAt(code, code.indexOf('modify'))?.id, 50100);
        assert.strictEqual(findTableAt(code, code.indexOf('Rec.Points')), undefined);
    });

    it('finds several objects in the same file', () => {
        const code = 'enum 50100 A\n{\n}\ncodeunit 50101 B\n{\n}';
        assert.deepStrictEqual(parseAlObjects(code).map((object) => object.id), [50100, 50101]);
    });
});
