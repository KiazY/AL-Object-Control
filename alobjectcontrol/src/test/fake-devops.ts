/** Simulates the Azure DevOps Git API in memory, including the refusal of outdated pushes. */
export class FakeDevOps {
    /** Files in each commit. The last one is the current state of the branch. */
    readonly commits: { id: string, files: Record<string, string> }[] = [];
    readonly comments: string[] = [];
    refusedPushes = 0;
    /** Runs once, right before the next push is processed. */
    beforeNextPush: (() => Promise<unknown>) | undefined;
    /** When set, every request gets this response. */
    forcedResponse: (() => Response) | undefined;

    fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = new URL(String(input));
        if (this.forcedResponse) {
            return this.forcedResponse();
        }
        if (url.pathname.endsWith('/refs')) {
            const last = this.commits.at(-1);
            return Response.json({ value: last ? [{ name: 'refs/heads/main-old', objectId: 'x' }, { name: 'refs/heads/main', objectId: last.id }] : [] });
        }
        if (url.pathname.endsWith('/items')) {
            const commit = this.commits.find(({ id }) => id === url.searchParams.get('versionDescriptor.version'));
            const content = commit?.files[url.searchParams.get('path')!];
            return content === undefined ? Response.json({ message: 'Not found' }, { status: 404 }) : Response.json({ content });
        }
        if (url.pathname.endsWith('/pushes')) {
            const hook = this.beforeNextPush;
            this.beforeNextPush = undefined;
            await hook?.();
            return this.push(JSON.parse(String(init!.body)));
        }
        return Response.json(this.commits.length > 0 ? { defaultBranch: 'refs/heads/main' } : {});
    };

    readJson(path: string): any {
        return JSON.parse(this.commits.at(-1)!.files[path]);
    }

    addCommit(files: Record<string, string>): void {
        const id = String(this.commits.length + 1).padStart(40, '0');
        this.commits.push({ id, files: { ...this.commits.at(-1)?.files, ...files } });
    }

    private push(body: any): Response {
        const last = this.commits.at(-1);
        if (body.refUpdates[0].oldObjectId !== (last?.id ?? '0'.repeat(40))) {
            this.refusedPushes++;
            return Response.json({ message: 'TF401028: The reference has already been updated' }, { status: 409 });
        }

        const files: Record<string, string> = {};
        for (const { changeType, item, newContent } of body.commits[0].changes) {
            const exists = last?.files[item.path] !== undefined;
            if (exists !== (changeType === 'edit')) {
                return Response.json({ message: `Invalid ${changeType} of ${item.path}` }, { status: 400 });
            }
            files[item.path] = newContent.content;
        }
        this.addCommit(files);
        this.comments.push(body.commits[0].comment);
        return Response.json({}, { status: 201 });
    }
}
