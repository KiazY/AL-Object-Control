export interface DevOpsProject {
    organization: string;
    project: string;
}

/**
 * Gets the DevOps organization and project from a git remote URL.
 * Returns undefined when the URL doesn't belong to Azure DevOps.
 */
export function parseDevOpsRemote(remoteUrl: string): DevOpsProject | undefined {
    const url = remoteUrl.trim();

    // git@ssh.dev.azure.com:v3/org/project/repo  or  org@vs-ssh.visualstudio.com:v3/org/project/repo
    const ssh = url.match(/@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com):v3\/([^/]+)\/([^/]+)\/[^/]+$/i);
    if (ssh) {
        return toProject(ssh[1], ssh[2]);
    }

    // The project is omitted from the URL when it has the same name as the repository:
    // https://dev.azure.com/org/_git/repo
    const https = url.match(/^https:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/(?:([^/]+)\/)?_git\/([^/]+)\/?$/i);
    if (https) {
        return toProject(https[1], https[2] ?? https[3]);
    }

    // Old format: https://org.visualstudio.com/[DefaultCollection/][project/]_git/repo
    const legacy = url.match(/^https:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?(?:([^/]+)\/)?_git\/([^/]+)\/?$/i);
    if (legacy) {
        return toProject(legacy[1], legacy[2] ?? legacy[3]);
    }

    return undefined;
}

function toProject(organization: string, project: string): DevOpsProject {
    return { organization: decodeURIComponent(organization), project: decodeURIComponent(project) };
}
