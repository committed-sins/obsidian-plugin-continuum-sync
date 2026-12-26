import type { DataAdapter } from "obsidian";
import { compileExclusions } from "./inventory";
import type { Storage, StorageEntry } from "./storage";
import type { Scan, ScannedFile } from "./sync-plan";

export const labFolder = "continuum-sync-lab";
const maxBytes = 8 * 1024 * 1024;

export async function scanLocalLab(adapter: DataAdapter, rules: string, pending: () => boolean): Promise<Scan>
{
    if (await adapter.stat(labFolder).then((stat) => stat?.type) !== "folder") {
        throw new Error(`Create the local folder ${labFolder}/ before running the preview.`);
    }

    return scanTree(rules, async (relative) =>
    {
        const folder = relative ? `${labFolder}/${relative}` : labFolder;
        let listing;
        try {
            listing = await adapter.list(folder);
        } catch {
            throw new Error(`Could not list the local folder ${folder}/.`);
        }
        const prefix = `${folder}/`;
        return [
            ...listing.folders.map((path) => ({ name: childName(path, prefix), folder: true })),
            ...listing.files.map((path) => ({
                name: childName(path, prefix), folder: false, read: () => readLocalFile(adapter, path),
            })),
        ];
    }, pending);
}

export async function scanRemoteLab(storage: Storage, rules: string, pending: () => boolean): Promise<Scan>
{
    return scanTree(rules, async (_path, folderId) =>
    {
        const entries = await storage.list(folderId ?? storage.rootId, pending);
        return entries.map((item) => ({
            name: item.name,
            id: item.id,
            folder: item.folder,
            read: () => readRemoteFile(storage, item, pending),
        }));
    }, pending);
}

export async function readLocalFile(adapter: DataAdapter, path: string): Promise<ArrayBuffer>
{
    const before = await adapter.stat(path);
    if (before?.type !== "file") throw new Error("Local file disappeared.");
    if (before.size > maxBytes) throw new Error("Local file exceeds the 8 MiB preview limit.");
    const bytes = await adapter.readBinary(path);
    const after = await adapter.stat(path);
    if (after?.type !== "file" || before.size !== bytes.byteLength || after.size !== before.size
        || after.mtime !== before.mtime) throw new Error("Local file changed during the scan.");
    return bytes;
}

export async function readRemoteFile(storage: Storage, item: StorageEntry, pending: () => boolean): Promise<ArrayBuffer>
{
    if (item.size === null) throw new Error("Storage did not report the file size.");
    if (item.size > maxBytes) throw new Error("Remote file exceeds the 8 MiB preview limit.");
    const bytes = await storage.read(item.id, pending);
    if (bytes.byteLength !== item.size) throw new Error("Remote content size changed during the scan.");
    return bytes;
}

export async function hashFile(bytes: ArrayBuffer): Promise<string>
{
    if (bytes.byteLength > maxBytes) throw new Error("File exceeds the 8 MiB preview limit.");
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface Child {
    name: string;
    folder: boolean;
    id?: string;
    read?: () => Promise<ArrayBuffer>;
}

async function scanTree(
    rules: string,
    list: (relative: string, id?: string) => Promise<Child[]>,
    pending: () => boolean = () => true,
): Promise<Scan>
{
    const matchers = compileExclusions(rules);
    const scan: Scan = { files: new Map(), folders: new Set(), excluded: new Set() };
    const work: Array<{ path: string; id?: string }> = [{ path: "" }];
    const ids = new Set<string>();

    for (const folder of work) {
        if (!pending()) throw new Error("Preview was closed.");
        for (const item of await list(folder.path, folder.id)) {
            if (!pending()) throw new Error("Preview was closed.");
            const path = folder.path ? `${folder.path}/${item.name}` : item.name;
            if (!item.name || item.name === "." || item.name === ".." || /[/\\:\u0000]/.test(item.name)) {
                throw new Error("A folder listing returned a path that cannot be compared safely.");
            }
            if (scan.files.has(path) || scan.folders.has(path) || scan.excluded.has(path)
                || (item.id && ids.has(item.id))) {
                throw new Error(`The scan returned a duplicate path or file ID at ${path}.`);
            }
            if (item.id) ids.add(item.id);
            if (matchers.some((rule) => rule.match(path) || (item.folder && rule.match(`${path}/`)))) {
                scan.excluded.add(path);
            } else if (item.folder) {
                scan.folders.add(path);
                work.push({ path, id: item.id });
            } else {
                const file: ScannedFile = { hash: null, remoteId: item.id };
                try {
                    file.hash = await hashFile(await item.read!());
                } catch (error) {
                    file.problem = error instanceof Error && item.id ? error.message
                        : "Could not read or hash the local file. Check the path and preview size limit.";
                }
                scan.files.set(path, file);
            }
        }
    }
    return scan;
}

function childName(path: string, prefix: string): string
{
    return path.startsWith(prefix) ? path.slice(prefix.length) : "";
}
