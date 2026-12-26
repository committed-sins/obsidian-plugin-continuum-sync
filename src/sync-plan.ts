export interface ScannedFile {
    hash: string | null;
    remoteId?: string;
    problem?: string;
}

export interface Scan {
    files: Map<string, ScannedFile>;
    folders: Set<string>;
    excluded: Set<string>;
}

export interface BaselineFile {
    path: string;
    hash: string;
    remoteId: string;
}

export interface NewTransfer {
    direction: "upload" | "download";
    path: string;
    hash: string;
    remoteId?: string;
}

interface PlanRow {
    path: string;
    action: string;
    reason: string;
    transfer?: NewTransfer;
}

export function planSync(local: Scan, remote: Scan, baseline: BaselineFile[])
{
    const rows: PlanRow[] = [];
    const matching: BaselineFile[] = [];
    const handled = new Set<string>();
    const byPath = new Map(baseline.map((file) => [file.path, file]));
    const excluded = new Set([...local.excluded, ...remote.excluded]);
    const paths = new Set([...local.files.keys(), ...remote.files.keys()]);
    const shapes = new Set([...paths, ...local.folders, ...remote.folders]);
    const blocked = new Map<string, string>();
    const spellings = new Map<string, string>();

    for (const path of shapes) {
        if (beneath(path, excluded)) continue;
        if (paths.has(path) && (local.folders.has(path) || remote.folders.has(path))) {
            blocked.set(path, "A file and a folder occupy this path.");
        }
        const key = path.normalize("NFC").toLowerCase();
        const previous = spellings.get(key);
        if (previous && previous !== path) {
            blocked.set(previous, `Path spelling collides with ${path}.`);
            blocked.set(path, `Path spelling collides with ${previous}.`);
        } else {
            spellings.set(key, path);
        }
    }

    for (const [path, reason] of blocked) rows.push({ path, action: "Conflict", reason });
    for (const path of excluded) rows.push({ path, action: "Excluded", reason: "Matches an exclusion rule." });

    const remoteIds = new Map<string, string>();
    const localByHash = new Map<string, string[]>();
    for (const [path, file] of remote.files) {
        if (file.remoteId && !beneath(path, excluded)) remoteIds.set(file.remoteId, path);
    }
    for (const [path, file] of local.files) {
        if (!file.hash || beneath(path, excluded)) continue;
        const candidates = localByHash.get(file.hash) ?? [];
        candidates.push(path);
        localByHash.set(file.hash, candidates);
    }

    for (const old of baseline) {
        const path = old.path;
        if (beneath(path, excluded) || beneath(path, blocked) || handled.has(path)) continue;
        const localFile = local.files.get(path);
        const remoteFile = remote.files.get(path);
        const remoteMove = remoteIds.get(old.remoteId);
        if (!remoteFile && remoteMove && remoteMove !== path && !beneath(remoteMove, excluded)
            && !beneath(remoteMove, blocked) && !handled.has(remoteMove)) {
            const target = remote.files.get(remoteMove)!;
            if (localFile?.hash === old.hash && target.hash === old.hash
                && !local.files.has(remoteMove) && !local.folders.has(remoteMove) && !byPath.has(remoteMove)) {
                rows.push({ path, action: "Rename locally", reason: `kDrive kept the file ID and moved it to ${remoteMove}.` });
            } else if (localFile || local.files.get(remoteMove)?.hash !== target.hash || !target.hash) {
                rows.push({ path, action: "Conflict", reason: `kDrive moved the file to ${remoteMove} while the local state differs.` });
            } else {
                continue; // Both sides already agree at the new path.
            }
            handled.add(path);
            handled.add(remoteMove);
            continue;
        }

        if (localFile || !remoteFile || remoteFile.remoteId !== old.remoteId) continue;
        const candidates = (localByHash.get(old.hash) ?? []).filter((candidate) => !byPath.has(candidate));
        if (candidates.length === 0) continue;

        const [candidate] = candidates;
        const matchingOrigins = baseline.filter((entry) => entry.hash === old.hash && !local.files.has(entry.path)
            && !beneath(entry.path, excluded) && remote.files.get(entry.path)?.remoteId === entry.remoteId);
        if (candidates.length === 1 && matchingOrigins.length === 1 && !handled.has(candidate)
            && !beneath(candidate, blocked) && !remote.files.has(candidate) && !remote.folders.has(candidate)
            && remoteFile.hash === old.hash) {
            rows.push({ path, action: "Rename on kDrive", reason: `One new local path has the original content: ${candidate}.` });
        } else {
            rows.push({ path, action: "Conflict", reason: "A possible local rename is ambiguous or overlaps a kDrive change." });
        }
        handled.add(path);
        for (const target of candidates) handled.add(target);
    }

    for (const path of paths) {
        if (beneath(path, excluded) || beneath(path, blocked) || handled.has(path)) continue;
        const here = local.files.get(path);
        const there = remote.files.get(path);
        const old = byPath.get(path);
        if (here?.hash === null || there?.hash === null) {
            const problem = [here?.problem, there?.problem].filter(Boolean).join(" ");
            rows.push({ path, action: "Unverified", reason: problem || "File content could not be verified." });
        } else if (here && there && here.hash === there.hash && here.hash && there.remoteId) {
            matching.push({ path, hash: here.hash, remoteId: there.remoteId });
            rows.push({ path, action: "Equal", reason: "File contents match." });
        } else if (!old) {
            if (here && there) rows.push({ path, action: "Conflict", reason: "Different contents and no shared baseline." });
            else if (here?.hash) rows.push({
                path, action: "Upload new", reason: "Only on this device.",
                transfer: { direction: "upload", path, hash: here.hash },
            });
            else if (there?.hash && there.remoteId) rows.push({
                path, action: "Download new", reason: "Only on kDrive.",
                transfer: { direction: "download", path, hash: there.hash, remoteId: there.remoteId },
            });
        } else {
            const localChanged = here?.hash !== old.hash;
            const remoteChanged = there?.hash !== old.hash || there?.remoteId !== old.remoteId;
            if (localChanged && remoteChanged) {
                rows.push({ path, action: "Conflict", reason: "Both sides differ from the shared baseline." });
            } else if (localChanged) {
                rows.push({ path, action: here ? "Upload update" : "Delete on kDrive",
                    reason: here ? "Only the local content changed." : "Locally absent. Requires confirmation." });
            } else if (remoteChanged) {
                rows.push({ path, action: there ? "Download update" : "Delete locally",
                    reason: there ? "Only kDrive changed." : "Absent on kDrive. Requires confirmation." });
            }
        }
    }

    rows.sort((a, b) => a.path.localeCompare(b.path));
    const matchedPaths = new Set(matching.map((file) => file.path));
    const nextBaseline = baseline.filter((file) => paths.has(file.path) && !beneath(file.path, excluded)
        && !matchedPaths.has(file.path)).concat(matching);
    return { rows, matching, nextBaseline };
}

function beneath(path: string, entries: ReadonlyMap<string, unknown> | ReadonlySet<string>): boolean
{
    if (entries.has(path)) return true;
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
        if (entries.has(path.slice(0, slash))) return true;
    }
    return false;
}
