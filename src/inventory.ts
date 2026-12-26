import type { DataAdapter, Vault } from "obsidian";
import { Minimatch } from "minimatch";

export async function inventoryVault(vault: Vault, rules: string): Promise<string>
{
    const matchers = compileExclusions(rules);
    const indexed = new Set(vault.getFiles().map((file) => file.path));
    const discovered = new Set<string>();
    const excluded = new Set<string>();
    const failed: string[] = [];
    const folders = new Set([""]);
    for (const folder of folders) {
        let listing;
        try {
            listing = await vault.adapter.list(folder);
        } catch {
            failed.push(folder || "/");
            continue;
        }
        for (const path of listing.folders) {
            if (matchers.some((rule) => rule.match(path) || rule.match(`${path}/`))) excluded.add(`${path}/`);
            else folders.add(path);
        }
        for (const path of listing.files) {
            if (matchers.some((rule) => rule.match(path))) excluded.add(path);
            else discovered.add(path);
        }
    }

    const paths = [...discovered].sort();
    const adapterOnly = paths.filter((path) => !indexed.has(path));
    return [
        `Files listed after exclusions: ${paths.length}`,
        `Listed files outside the Obsidian index: ${adapterOnly.length}`,
        `Paths skipped by exclusion rules: ${excluded.size}`,
        `Folders that could not be listed: ${failed.length}`,
        "",
        "FILES (ADAPTER ONLY marks paths absent from the Obsidian index)",
        ...paths.map((path) => indexed.has(path) ? path : `[ADAPTER ONLY] ${path}`),
        "",
        "EXCLUDED",
        ...[...excluded].sort(),
        "",
        "LISTING FAILED",
        ...failed.sort(),
    ].join("\n");
}

export async function probeFile(adapter: DataAdapter, input: string): Promise<string>
{
    const path = input.trim();
    const segments = path.split("/");
    if (!path || /[\\:\u0000]/.test(path)
        || segments.some((segment) => !segment || segment === "." || segment === "..")) {
        return "Enter a vault-relative file path using forward slashes.";
    }

    try {
        const stat = await adapter.stat(path);
        if (stat?.type !== "file") return "The adapter did not find a file at this path.";
        if (stat.size > 8 * 1024 * 1024) return `File found (${stat.size} bytes). The read probe is limited to 8 MiB.`;
        const bytes = await adapter.readBinary(path);
        return `Read ${bytes.byteLength} bytes from this file.`;
    } catch {
        return "The adapter could not read this file.";
    }
}

export function compileExclusions(rules: string): Minimatch[]
{
    return rules.split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((pattern) => new Minimatch(pattern, { dot: true, nonegate: true, nocomment: true }));
}
