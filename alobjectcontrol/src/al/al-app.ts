import * as fs from 'fs/promises';
import * as path from 'path';

export interface AlApp {
    name: string;
    directory: string;
}

/** Finds the app that contains the file: the closest app.json in the parent folders. */
export async function findAlApp(filePath: string): Promise<AlApp> {
    let directory = path.dirname(filePath);

    while (true) {
        const appJson = await readIfExists(path.join(directory, 'app.json'));
        if (appJson !== undefined) {
            // AL accepts app.json files with a BOM, but JSON.parse doesn't.
            return { name: JSON.parse(appJson.replace(/^\uFEFF/, '')).name, directory };
        }
        const parent = path.dirname(directory);
        if (parent === directory) {
            throw new Error(`app.json was not found for '${filePath}'.`);
        }
        directory = parent;
    }
}

/** Returns undefined if the file doesn't exist. */
export async function readIfExists(filePath: string): Promise<string | undefined> {
    try {
        return await fs.readFile(filePath, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
}
