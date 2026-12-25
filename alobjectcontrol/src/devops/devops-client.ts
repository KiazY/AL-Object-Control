import { DevOpsProject } from './git-remote';

export interface RepositoryLocation extends DevOpsProject {
    repository: string;
}

export interface FileChange {
    path: string;
    content: string;
    /** True when the file doesn't exist yet. */
    isNew: boolean;
}

const API_VERSION = '7.1';
const TIMEOUT_MS = 15_000;
/** DevOps uses this ID for "the branch doesn't exist yet". */
const NO_COMMIT = '0'.repeat(40);

/** Reads and writes files in an Azure DevOps Git repository, without cloning it. */
export class DevOpsClient {
    private branch: string | undefined;

    constructor(
        private readonly location: RepositoryLocation,
        private readonly getToken: () => Promise<string>
    ) { }

    /** Returns the last commit of the default branch, or undefined if the repository is empty. */
    async getLastCommit(): Promise<string | undefined> {
        const branch = await this.getDefaultBranch();
        const filter = encodeURIComponent(branch.replace('refs/', ''));
        const response = await this.request('GET', `/refs?filter=${filter}`);
        const refs: { name: string, objectId: string }[] = (await readJson(response)).value;

        // The filter also returns branches that start with the same name, e.g. "main-old".
        return refs.find((ref) => ref.name === branch)?.objectId;
    }

    /** Returns the file content in the given commit, or undefined if the file doesn't exist. */
    async readFile(path: string, commit: string): Promise<string | undefined> {
        const query = `path=${encodeURIComponent(path)}&includeContent=true&$format=json`
            + `&versionDescriptor.versionType=commit&versionDescriptor.version=${commit}`;
        const response = await this.request('GET', `/items?${query}`, undefined, [404]);
        return response.status === 404 ? undefined : ((await readJson(response)).content ?? '');
    }

    /**
     * Saves all the changes in a single commit.
     * Returns false, without saving anything, if someone changed the branch after `baseCommit`.
     */
    async push(baseCommit: string | undefined, changes: FileChange[], comment: string): Promise<boolean> {
        const response = await this.request('POST', '/pushes', {
            refUpdates: [{ name: await this.getDefaultBranch(), oldObjectId: baseCommit ?? NO_COMMIT }],
            commits: [{
                comment,
                changes: changes.map((change) => ({
                    changeType: change.isNew ? 'add' : 'edit',
                    item: { path: change.path },
                    newContent: { content: change.content, contentType: 'rawtext' }
                }))
            }]
        }, [409]);
        return response.status !== 409;
    }

    private async getDefaultBranch(): Promise<string> {
        if (!this.branch) {
            const response = await this.request('GET', '', undefined, [404]);
            if (response.status === 404) {
                const { organization, project, repository } = this.location;
                throw new Error(`Repository '${repository}' was not found in the DevOps project '${organization}/${project}'. `
                    + 'Create it, or check that you have access to it.');
            }
            // An empty repository doesn't have a default branch yet.
            this.branch = (await readJson(response)).defaultBranch ?? 'refs/heads/main';
        }
        return this.branch!;
    }

    /** Throws on any HTTP error, except for the statuses in `expectedErrors`. */
    private async request(method: string, path: string, body?: object, expectedErrors: number[] = []): Promise<Response> {
        const [organization, project, repository] =
            [this.location.organization, this.location.project, this.location.repository].map(encodeURIComponent);
        const separator = path.includes('?') ? '&' : '?';
        const url = `https://dev.azure.com/${organization}/${project}/_apis/git/repositories/${repository}`
            + `${path}${separator}api-version=${API_VERSION}`;

        const response = await fetch(url, {
            method,
            headers: {
                'Authorization': `Bearer ${await this.getToken()}`,
                'Accept': 'application/json',
                'Content-Type': 'application/json',
                // Without this, DevOps answers an invalid token with a redirect to the sign-in page.
                'X-TFS-FedAuthRedirect': 'Suppress'
            },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });

        // 203 is also a sign-in page, although it counts as a success.
        if (response.status === 401 || response.status === 203) {
            throw new Error('Azure DevOps did not accept the Microsoft account. Check that it has access to the organization.');
        }
        if (!response.ok && !expectedErrors.includes(response.status)) {
            throw new Error(`Azure DevOps returned ${response.status}: ${await readErrorMessage(response)}`);
        }
        return response;
    }
}

async function readJson(response: Response): Promise<any> {
    return response.json();
}

async function readErrorMessage(response: Response): Promise<string> {
    const text = await response.text();
    try {
        return JSON.parse(text).message ?? response.statusText;
    } catch {
        return response.statusText;
    }
}
