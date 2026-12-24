import { authentication } from 'vscode';

/** Fixed ID of Azure DevOps in Microsoft Entra ID. It's the same for every organization. */
const AZURE_DEVOPS_SCOPE = '499b84ac-1321-427f-aa17-267ca6975798/.default';

/**
 * Gets a token from the Microsoft account signed in to VS Code, which also takes care of renewing it.
 * If there is no account yet, VS Code asks the user to sign in.
 */
export async function getDevOpsToken(tenantId?: string): Promise<string> {
    const session = await authentication.getSession('microsoft', getScopes(tenantId), { createIfNone: true });
    return session.accessToken;
}

/** E-mail of the signed-in account. */
export async function getUserEmail(tenantId?: string): Promise<string> {
    const session = await authentication.getSession('microsoft', getScopes(tenantId), { createIfNone: true });
    return session.account.label;
}

/** Checks if there is a signed-in account, without bothering the user. */
export async function isSignedIn(tenantId?: string): Promise<boolean> {
    const session = await authentication.getSession('microsoft', getScopes(tenantId), { silent: true });
    return session !== undefined;
}

function getScopes(tenantId?: string): string[] {
    return tenantId ? [AZURE_DEVOPS_SCOPE, `VSCODE_TENANT:${tenantId}`] : [AZURE_DEVOPS_SCOPE];
}
