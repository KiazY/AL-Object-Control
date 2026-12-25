import * as assert from 'assert';
import { describe, it } from 'mocha';
import { parseDevOpsRemote } from '../devops/git-remote';

describe('parseDevOpsRemote', () => {
    const expected = { organization: 'org', project: 'Client A' };
    const urls = [
        'https://dev.azure.com/org/Client%20A/_git/sales-app\n',
        'https://user@dev.azure.com/org/Client%20A/_git/sales-app',
        'https://dev.azure.com/org/_git/Client%20A',
        'git@ssh.dev.azure.com:v3/org/Client%20A/sales-app',
        'https://org.visualstudio.com/Client%20A/_git/sales-app',
        'https://org.visualstudio.com/DefaultCollection/Client%20A/_git/sales-app',
        'https://org.visualstudio.com/DefaultCollection/_git/Client%20A',
        'org@vs-ssh.visualstudio.com:v3/org/Client%20A/sales-app'
    ];

    for (const url of urls) {
        it(`reads ${url.trim()}`, () => assert.deepStrictEqual(parseDevOpsRemote(url), expected));
    }

    it('ignores other servers', () => {
        assert.strictEqual(parseDevOpsRemote('https://github.com/org/repo.git'), undefined);
        assert.strictEqual(parseDevOpsRemote(''), undefined);
    });
});
