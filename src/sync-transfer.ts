import type { Vault } from "obsidian";
import type { Storage } from "./storage";
import type { BaselineFile, NewTransfer } from "./sync-plan";
import { hashFile, labFolder, readLocalFile, readRemoteFile } from "./sync-scan";

export async function transferNewFile(
    vault: Vault, storage: Storage, transfer: NewTransfer, pending: () => boolean,
): Promise<{ baseline: BaselineFile; localChangedAfterDownload: boolean; alreadyPresent: boolean }>
{
    const segments = transfer.path.split("/");
    if (segments.some((part) => !part || part === "." || part === ".." || /[/\\:\u0000]/.test(part))) {
        throw new Error("The transfer path is invalid.");
    }
    const name = segments.pop()!;
    const localParent = [labFolder, ...segments].join("/");
    const localPath = `${localParent}/${name}`;
    const parentId = await locateRemoteParent(storage, segments, pending);
    const findRemote = () => findRemoteEntry(storage, parentId, name, pending);
    let remoteId: string;
    let alreadyPresent = false;

    if (transfer.direction === "upload") {
        const bytes = await readLocalFile(vault.adapter, localPath);
        await verifyHash(bytes, transfer.hash);
        const destination = await findRemote();
        if (destination) {
            if (destination.folder || destination.name !== name) {
                throw new Error("Conflict: another kDrive entry occupies the destination path.");
            }
            if (await hashFile(await readRemoteFile(storage, destination, pending)) !== transfer.hash) {
                throw new Error("Conflict: the file already on kDrive has different contents.");
            }
            remoteId = destination.id;
            alreadyPresent = true;
        } else {
            remoteId = await storage.create(parentId, name, bytes, pending);
        }
    } else {
        const remote = await findRemote();
        if (!remote || remote.folder || remote.name !== name || remote.id !== transfer.remoteId) {
            throw new Error("Conflict: the remote source changed. Refresh the plan.");
        }
        remoteId = remote.id;
        const bytes = await readRemoteFile(storage, remote, pending);
        await verifyHash(bytes, transfer.hash);
        if ((await vault.adapter.stat(localParent))?.type !== "folder" || !vault.getFolderByPath(localParent)) {
            throw new Error("The destination folder must already exist in the local lab.");
        }
        const listing = await vault.adapter.list(localParent);
        const matches = [...listing.files, ...listing.folders].filter((path) => equivalent(path, localPath));
        if (matches.length === 1 && matches[0] === localPath && listing.files.includes(localPath)) {
            if (await hashFile(await readLocalFile(vault.adapter, localPath)) !== transfer.hash) {
                throw new Error("Conflict: the existing local file has different contents. Both copies were kept.");
            }
            alreadyPresent = true;
        } else {
            if (matches.length || await vault.adapter.exists(localPath)) {
                throw new Error("Conflict: another local entry occupies the destination path.");
            }
            if (!pending()) throw new Error("Transfer stopped before writing.");
            // The public create API rejects an existing file. The preflight also covers hidden files and case collisions.
            await vault.createBinary(localPath, bytes);
            try {
                await verifyHash(await readLocalFile(vault.adapter, localPath), transfer.hash);
            } catch {
                throw new Error("The download created the local file, but its original bytes could not be verified immediately. Both copies were kept.");
            }
        }
    }

    // Once a write has started, finish verification even if the preview has closed.
    const finish = () => true;
    const confirmedParent = await locateRemoteParent(storage, segments, finish);
    const confirmed = await findRemoteEntry(storage, confirmedParent, name, finish);
    if (!confirmed || confirmed.folder || confirmed.name !== name || confirmed.id !== remoteId) {
        throw new Error("The transfer returned, but the remote file could not be confirmed.");
    }
    if (await hashFile(await readRemoteFile(storage, confirmed, finish)) !== transfer.hash) {
        throw new Error("The kDrive copy differs from the planned bytes after the transfer. Both copies were kept.");
    }
    const currentLocalHash = await hashFile(await readLocalFile(vault.adapter, localPath));
    if (currentLocalHash !== transfer.hash && (alreadyPresent || transfer.direction === "upload")) {
        throw new Error("The local file changed during verification. Both copies were kept.");
    }
    return {
        baseline: { path: transfer.path, hash: transfer.hash, remoteId },
        alreadyPresent,
        localChangedAfterDownload: transfer.direction === "download" && currentLocalHash !== transfer.hash,
    };
}

async function locateRemoteParent(storage: Storage, segments: string[], pending: () => boolean): Promise<string>
{
    let parentId = storage.rootId;
    for (const segment of segments) {
        const match = await findRemoteEntry(storage, parentId, segment, pending);
        if (!match?.folder || match.name !== segment) {
            throw new Error("The destination and source folders must already exist on both sides.");
        }
        parentId = match.id;
    }
    return parentId;
}

async function findRemoteEntry(storage: Storage, parentId: string, name: string, pending: () => boolean)
{
    const matches = (await storage.list(parentId, pending)).filter((entry) => equivalent(entry.name, name));
    if (matches.length > 1) throw new Error("Conflict: multiple remote entries match this path.");
    return matches[0];
}

function equivalent(left: string, right: string): boolean
{
    return left.normalize("NFC").toLowerCase() === right.normalize("NFC").toLowerCase();
}

async function verifyHash(bytes: ArrayBuffer, expected: string): Promise<void>
{
    if (await hashFile(bytes) !== expected) throw new Error("Conflict: file contents changed. Refresh the plan.");
}
