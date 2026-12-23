import * as fs from 'fs/promises';
import * as path from 'path';
import { RelativePattern, Uri, window, workspace } from 'vscode';

const CONFIG_FILE = '.object-control.json';

export interface Config {
    range: { from: number, to: number };
    /** Name of the repository with the registry. */
    repository: string;
    /** Only needed when they can't be read from the git remote. */
    organization?: string;
    project?: string;
    tenantId?: string;
}

/** Reads the config file of the workspace folder that contains the file. */
export async function readConfig(file: Uri): Promise<Config> {
    const folder = workspace.getWorkspaceFolder(file);
    const inFolder = folder ? await workspace.findFiles(new RelativePattern(folder, `**/${CONFIG_FILE}`), null, 1) : [];
    const [configFile] = inFolder.length > 0 ? inFolder : await workspace.findFiles(`**/${CONFIG_FILE}`, null, 1);
    if (!configFile) {
        throw new Error(`${CONFIG_FILE} doesn't exist in the current workspace.`);
    }

    const config = JSON.parse(await fs.readFile(configFile.fsPath, 'utf8'));
    if (!Number.isInteger(config.range?.from) || !Number.isInteger(config.range?.to)) {
        throw new Error(`The 'range' in ${CONFIG_FILE} must have the numbers 'from' and 'to'.`);
    }
    return { ...config, repository: config.repository || 'al-object-control' };
}

export async function createConfigFile(): Promise<void> {
    const folder = workspace.workspaceFolders?.[0];
    if (!folder) {
        window.showErrorMessage('Open a folder before creating the config file.');
        return;
    }
    if ((await workspace.findFiles(`**/${CONFIG_FILE}`, null, 1)).length > 0) {
        window.showErrorMessage('File already exists.');
        return;
    }

    const config: Config = { repository: 'al-object-control', range: { from: 50000, to: 59999 } };
    const directory = path.join(folder.uri.fsPath, '.vscode');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, CONFIG_FILE), JSON.stringify(config, null, 4));
}
