import type { Storage, StorageEntry } from "./storage";
import { requestUrl } from "obsidian";

export async function checkKDriveFolder(token: string, driveId: string, folderId: string): Promise<string>
{
    const invalid = validateKDriveTarget(token, driveId, folderId);
    if (invalid) return invalid;

    try {
        const response = await requestUrl({
            url: `https://api.infomaniak.com/3/drive/${driveId}/files/${folderId}/files`,
            method: "GET",
            headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
            throw: false,
        });
        switch (response.status) {
            case 401: return "kDrive rejected the API token. Check whether it is valid.";
            case 403: return "kDrive denied access. Check the drive scope and folder permissions.";
            case 404: return "kDrive could not find the drive or folder. Check both IDs.";
            case 429: return "kDrive rate limit reached. Try again shortly.";
        }
        if (response.status !== 200) {
            return describeKDriveError(response.status, response.text);
        }

        const payload: unknown = response.json;
        if (!payload || typeof payload !== "object" || !("result" in payload)
            || payload.result !== "success" || !("data" in payload) || !Array.isArray(payload.data)) {
            return "kDrive returned an unexpected folder listing.";
        }
        return "Connected to kDrive. The test folder can be listed.";
    } catch {
        return "Could not read the kDrive response. Check the network connection and retry.";
    }
}

export async function testKDriveVersions(
    token: string, driveId: string, folderId: string, reportProgress: (message: string) => void,
): Promise<string>
{
    const invalid = validateKDriveTarget(token, driveId, folderId);
    if (invalid) return invalid;

    if (!globalThis.crypto?.getRandomValues) return "This Obsidian environment could not generate a test file name.";
    const suffix = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (byte) =>
        byte.toString(16).padStart(2, "0")).join("");
    const name = `continuum-sync-test-${suffix}.txt`;
    let stage = "Creating Version 1";
    try {
        reportProgress(`${stage} for ${name}…`);
        const originalId = await uploadKDriveFile(token, driveId, folderId, name, new TextEncoder().encode("Version 1\n").buffer, "error");
        stage = "Uploading Version 2";
        reportProgress(`Version 1 uploaded (file ID ${originalId}). ${stage} for ${name}…`);
        const updatedId = await uploadKDriveFile(token, driveId, folderId, name, new TextEncoder().encode("Version 2\n").buffer, "version");
        if (updatedId !== originalId) {
            return `kDrive returned different file IDs (${originalId}, ${updatedId}) for ${name}. Check the test folder.`;
        }
        return `Uploaded both versions to ${name} (file ID ${updatedId}). Open its version history in kDrive to verify Version 1 is available.`;
    } catch (error) {
        const message = error instanceof Error ? error.message : "The request failed.";
        return `${stage} for ${name} failed. ${message} The test file may already exist. Check the test folder before retrying.`;
    }
}

async function uploadKDriveFile(
    token: string, driveId: string, folderId: string, name: string, body: ArrayBuffer, conflict: "error" | "version",
): Promise<string>
{
    const query = new URLSearchParams({
        directory_id: folderId,
        file_name: name,
        total_size: String(body.byteLength),
        conflict,
    });
    const request = requestUrl({
        url: `https://api.infomaniak.com/3/drive/${driveId}/upload?${query}`,
        method: "POST",
        contentType: "application/octet-stream",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        body,
        throw: false,
    }).catch(() =>
    {
        throw new Error("Obsidian could not complete the kDrive request.");
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) =>
    {
        timer = setTimeout(() =>
        {
            reject(new Error("No response within 30 seconds. The request may still finish on kDrive."));
        }, 30_000);
    });
    const response = await Promise.race([request, deadline]).finally(() => clearTimeout(timer));
    if (response.status < 200 || response.status >= 300) {
        throw new Error(describeKDriveError(response.status, response.text));
    }

    let payload: unknown;
    try {
        payload = JSON.parse(response.text);
    } catch {
        throw new Error("kDrive did not return upload metadata.");
    }
    if (!payload || typeof payload !== "object" || !("result" in payload)) {
        throw new Error("kDrive did not return upload metadata.");
    }
    if (payload.result !== "success") {
        throw new Error(describeKDriveError(response.status, response.text));
    }
    const item = "data" in payload ? payload.data : null;
    if (!item || typeof item !== "object" || !("id" in item) || typeof item.id !== "number"
        || !Number.isSafeInteger(item.id) || item.id <= 0 || !("name" in item) || item.name !== name) {
        throw new Error("kDrive did not confirm the expected test file.");
    }
    if ("parent_id" in item && String(item.parent_id) !== folderId) {
        throw new Error("kDrive returned a file outside the configured test folder.");
    }
    return String(item.id);
}

function validateKDriveTarget(token: string, driveId: string, folderId: string): string | undefined
{
    if (!token) return "Choose a kDrive API token in the plugin settings.";
    if (!/^[1-9]\d*$/.test(driveId) || !/^[1-9]\d*$/.test(folderId)) {
        return "Enter the numeric kDrive and test folder IDs.";
    }
}

function describeKDriveError(status: number, body: string): string
{
    let code = "";
    try {
        const payload: unknown = JSON.parse(body);
        if (payload && typeof payload === "object" && "error" in payload) {
            const error = payload.error;
            if (error && typeof error === "object" && "code" in error
                && typeof error.code === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(error.code)) {
                code = ` (${error.code})`;
            }
        }
    } catch {
        // Some API failures return a non-JSON response.
    }

    const details = status === 422 ? " Check that both IDs point to the intended drive and folder." : "";
    return `kDrive returned HTTP ${status}${code}.${details}`;
}
export interface KDriveTarget {
    token: string;
    driveId: string;
    folderId: string;
}

export async function openKDriveLab(target: KDriveTarget, pending: () => boolean): Promise<Storage>
{
    const children = await listKDriveDirectory(target, target.folderId, pending);
    const roots = children.filter((entry) => entry.name.normalize("NFC").toLowerCase() === "files");
    if (roots.length !== 1 || roots[0].name !== "files" || !roots[0].folder) {
        throw new Error("Create one folder named files under the configured kDrive test folder.");
    }
    const rootId = roots[0].id;
    return {
        key: `${target.driveId}:${rootId}`,
        rootId,
        list: (id, keepGoing) => listKDriveDirectory(target, id, keepGoing),
        read: (id, keepGoing) => readKDriveFile(target, id, keepGoing),
        create: (id, name, bytes, keepGoing) =>
        {
            if (!keepGoing()) throw new Error("Transfer stopped before writing.");
            return uploadKDriveFile(target.token, target.driveId, id, name, bytes, "error");
        },
    };
}

export async function listKDriveDirectory(target: KDriveTarget, directoryId: string, pending: () => boolean)
{
    const invalid = validateKDriveTarget(target.token, target.driveId, directoryId);
    if (invalid) throw new Error(invalid);
    const entries: StorageEntry[] = [];
    const cursors = new Set<string>();
    let cursor = "";
    do {
        const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
        const response = await readKDrive(target, `/3/drive/${target.driveId}/files/${directoryId}/files${query}`, pending);
        const payload: unknown = response.json;
        if (!payload || typeof payload !== "object" || !("result" in payload) || payload.result !== "success"
            || !("data" in payload) || !Array.isArray(payload.data)
            || !("has_more" in payload) || typeof payload.has_more !== "boolean") {
            throw new Error("kDrive returned an incomplete or unexpected folder listing.");
        }
        for (const item of payload.data as unknown[]) {
            if (!item || typeof item !== "object" || !("id" in item) || typeof item.id !== "number"
                || !Number.isSafeInteger(item.id) || item.id < 1 || !("type" in item)
                || (item.type !== "dir" && item.type !== "file") || !("name" in item) || typeof item.name !== "string") {
                throw new Error("kDrive returned an unsupported folder entry.");
            }
            const size = "size" in item && typeof item.size === "number" && Number.isSafeInteger(item.size) && item.size >= 0
                ? item.size : null;
            entries.push({ id: String(item.id), name: item.name, folder: item.type === "dir", size });
        }
        if (!payload.has_more) break;
        if (!("cursor" in payload) || typeof payload.cursor !== "string" || !payload.cursor || cursors.has(payload.cursor)) {
            throw new Error("kDrive returned an incomplete folder listing without a new cursor.");
        }
        cursor = payload.cursor;
        cursors.add(cursor);
    } while (cursor);
    return entries;
}

export async function readKDriveFile(target: KDriveTarget, fileId: string, pending: () => boolean): Promise<ArrayBuffer>
{
    const response = await readKDrive(target, `/2/drive/${target.driveId}/files/${fileId}/download`, pending);
    return response.arrayBuffer;
}

async function readKDrive(target: KDriveTarget, path: string, pending: () => boolean)
{
    if (!pending()) throw new Error("Preview was closed.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) =>
    {
        timer = setTimeout(() => reject(new Error("kDrive did not respond within 30 seconds.")), 30_000);
    });
    try {
        const response = await Promise.race([
            requestUrl({
                url: `https://api.infomaniak.com${path}`,
                method: "GET",
                headers: { Authorization: `Bearer ${target.token}` },
                throw: false,
            }).catch(() =>
            {
                throw new Error("Obsidian could not complete the kDrive request.");
            }),
            timeout,
        ]);
        if (response.status !== 200) throw new Error(describeKDriveError(response.status, response.text));
        return response;
    } finally {
        clearTimeout(timer);
    }
}
