import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';
import { Uri } from 'vscode';
import { Config } from '../config';
import { getDevOpsToken } from '../devops/auth';
import { DevOpsClient } from '../devops/devops-client';
import { DevOpsProject, parseDevOpsRemote } from '../devops/git-remote';
import { ObjectRegistry } from './object-registry';

const registries = new Map<string, ObjectRegistry>();

/** Gets the registry of the client (DevOps project) that owns the file. */
export async function getRegistry(file: Uri, config: Config): Promise<ObjectRegistry> {
    const { organization, project } = await getDevOpsProject(file, config);
    const location = { organization, project, repository: config.repository };

    const key = JSON.stringify([location, config.tenantId]);
    let registry = registries.get(key);
    if (!registry) {
        registry = new ObjectRegistry(new DevOpsClient(location, () => getDevOpsToken(config.tenantId)));
        registries.set(key, registry);
    }
    return registry;
}

async function getDevOpsProject(file: Uri, config: Config): Promise<DevOpsProject> {
    if (config.organization && config.project) {
        return { organization: config.organization, project: config.project };
    }

    const project = parseDevOpsRemote(await getOriginUrl(path.dirname(file.fsPath)));
    if (!project) {
        throw new Error("The DevOps project could not be read from the git remote 'origin'. "
            + "Set 'organization' and 'project' in .object-control.json.");
    }
    return project;
}

async function getOriginUrl(directory: string): Promise<string> {
    try {
        const { stdout } = await promisify(execFile)('git', ['remote', 'get-url', 'origin'], { cwd: directory });
        return stdout;
    } catch {
        return ''; // Not a git repository, or it doesn't have a remote yet.
    }
}
