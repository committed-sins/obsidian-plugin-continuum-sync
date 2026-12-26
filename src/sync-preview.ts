import { App, Modal, Setting } from "obsidian";
import { openKDriveLab, type KDriveTarget } from "./kdrive";
import { planSync, type BaselineFile, type NewTransfer } from "./sync-plan";
import { labFolder, scanLocalLab, scanRemoteLab } from "./sync-scan";

import { transferNewFile } from "./sync-transfer";

const transfersInProgress = new WeakSet<App>();

export class SyncPreviewModal extends Modal
{
    private closed = false;

    constructor(
        app: App, private readonly target: KDriveTarget, private readonly exclusions: string,
        private readonly currentSettings: () => boolean,
    )
    {
        super(app);
    }

    onOpen(): void
    {
        this.closed = false;
        this.setTitle("Preview sync plan");
        this.contentEl.createEl("p", { text: `${labFolder}/ ↔ kDrive ${this.target.driveId}, test folder ${this.target.folderId}/files/` });
        const status = this.contentEl.createEl("p", { attr: { role: "status" } });
        const report = this.contentEl.createEl("textarea", {
            attr: { readonly: "", rows: "16", "aria-label": "Sync plan" },
        });
        report.style.width = "100%";
        report.hidden = true;
        const actions = this.contentEl.createDiv();
        const activity = this.contentEl.createEl("details");
        activity.createEl("summary", { text: "Transfer log" });
        const log = activity.createEl("pre");
        void this.run(status, report, actions, log);
    }

    onClose(): void
    {
        this.closed = true;
        this.contentEl.empty();
    }

    private async run(
        status: HTMLElement, report: HTMLTextAreaElement, actions: HTMLElement, log: HTMLElement,
    ): Promise<void>
    {
        try {
            status.setText("Reading local lab files…");
            const local = await scanLocalLab(this.app.vault.adapter, this.exclusions, () => !this.closed);
            if (this.closed) return;
            status.setText("Reading kDrive files…");
            const storage = await openKDriveLab(this.target, () => !this.closed);
            const remote = await scanRemoteLab(storage, this.exclusions, () => !this.closed);
            if (this.closed) return;
            const key = `continuum-sync:lab-baseline:${storage.key}`;
            const logKey = `continuum-sync:lab-log:${storage.key}`;
            this.renderLog(log, logKey);
            const saved: unknown = this.app.loadLocalStorage(key);
            const baseline = loadBaseline(saved, this.exclusions);
            const { rows, matching, nextBaseline } = planSync(local, remote, baseline);
            status.setText(`${local.files.size} local · ${remote.files.size} on kDrive · ${baseline.length} in the saved baseline`);
            report.hidden = false;
            report.value = rows.map((row) => `[${row.action}] ${row.path}\n  ${row.reason}`).join("\n\n")
                || "No files to compare.";
            actions.empty();
            for (const row of rows) {
                const transfer = row.transfer;
                if (!transfer) continue;
                new Setting(actions)
                    .setName(transfer.path)
                    .addButton((button) => button.setButtonText(row.action).onClick(() =>
                        this.applyTransfer(transfer, storage.key, key, logKey, status, report, actions, log)));
            }
            if (matching.length) {
                new Setting(actions)
                    .setDesc(`Store ${matching.length} verified matches on this device for later previews.`)
                    .addButton((button) => button.setButtonText("Remember matching files").onClick(() =>
                    {
                        if (transfersInProgress.has(this.app) || !this.currentSettings()) {
                            status.setText("Settings changed or a transfer is active. Refresh the preview.");
                            return;
                        }
                        if (JSON.stringify(this.app.loadLocalStorage(key)) !== JSON.stringify(saved)) {
                            status.setText("The saved baseline changed. Refresh the preview.");
                            return;
                        }
                        try {
                            this.app.saveLocalStorage(key, { exclusions: this.exclusions, files: nextBaseline });
                            button.setDisabled(true);
                            status.setText(`Saved ${nextBaseline.length} baseline entries on this device.`);
                        } catch {
                            status.setText("Could not save the baseline on this device.");
                        }
                    }));
            }
        } catch (error) {
            if (this.closed) return;
            const message = error instanceof Error ? error.message : "Unexpected scan error.";
            status.setText(`Preview unavailable: ${message}`);
        }
    }
    private async applyTransfer(
        transfer: NewTransfer, storageKey: string, baselineKey: string, logKey: string,
        status: HTMLElement, report: HTMLTextAreaElement, actions: HTMLElement, log: HTMLElement,
    ): Promise<void>
    {
        if (transfersInProgress.has(this.app)) {
            status.setText("A transfer is already running.");
            return;
        }
        const pending = () => !this.closed && this.currentSettings();
        if (!pending()) {
            status.setText("The sync settings changed. Reopen the preview.");
            actions.empty();
            return;
        }
        transfersInProgress.add(this.app);
        actions.empty();
        status.setText(`Checking ${transfer.path} before transfer…`);
        let outcome: string;
        try {
            this.record(logKey, transfer, "Started");
            const current = await openKDriveLab(this.target, pending);
            if (current.key !== storageKey) throw new Error("The remote folder changed. Refresh the plan.");
            const { baseline, localChangedAfterDownload, alreadyPresent } = await transferNewFile(this.app.vault, current, transfer, pending);
            const verification = localChangedAfterDownload
                ? "Verified the download, then detected a local edit. Review it before uploading."
                : alreadyPresent
                    ? "Verified: the destination already had identical contents. No write was needed."
                    : "Verified: both copies match.";
            if (this.currentSettings()) {
                const latest = loadBaseline(this.app.loadLocalStorage(baselineKey), this.exclusions);
                const files = latest.filter((entry) => entry.path !== baseline.path).concat(baseline);
                this.app.saveLocalStorage(baselineKey, { exclusions: this.exclusions, files });
                outcome = `${verification} The confirmed baseline was saved.`;
            } else {
                outcome = `${verification} Settings changed before the baseline could be saved.`;
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : "Unexpected transfer error.";
            outcome = `Stopped: ${message} Check both sides before retrying.`;
        } finally {
            transfersInProgress.delete(this.app);
        }
        try {
            this.record(logKey, transfer, outcome);
        } catch {
            outcome += " Could not save the final log entry.";
        }
        if (this.closed) return;
        status.setText(outcome);
        this.renderLog(log, logKey);
        report.hidden = true;
        new Setting(actions).addButton((button) => button.setButtonText("Refresh sync plan").onClick(() =>
        {
            actions.empty();
            void this.run(status, report, actions, log);
        }));
    }

    private record(key: string, transfer: NewTransfer, outcome: string): void
    {
        const entries = readLog(this.app.loadLocalStorage(key));
        entries.push(`${new Date().toISOString()} · ${transfer.direction} · ${transfer.path} · ${outcome}`);
        this.app.saveLocalStorage(key, entries.slice(-100));
    }

    private renderLog(log: HTMLElement, key: string): void
    {
        log.style.whiteSpace = "pre-wrap";
        log.setText(readLog(this.app.loadLocalStorage(key)).reverse().join("\n") || "No transfers recorded.");
    }
}

function readLog(saved: unknown): string[]
{
    return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === "string") : [];
}

function loadBaseline(saved: unknown, exclusions: string): BaselineFile[]
{
    if (!saved || typeof saved !== "object" || !("exclusions" in saved) || saved.exclusions !== exclusions
        || !("files" in saved) || !Array.isArray(saved.files)) return [];
    const paths = new Set<string>();
    for (const file of saved.files as unknown[]) {
        if (!file || typeof file !== "object" || !("path" in file) || typeof file.path !== "string"
            || paths.has(file.path) || !("hash" in file) || typeof file.hash !== "string" || !/^[a-f0-9]{64}$/.test(file.hash)
            || !("remoteId" in file) || typeof file.remoteId !== "string" || !/^[1-9]\d*$/.test(file.remoteId)) return [];
        paths.add(file.path);
    }
    return saved.files as BaselineFile[];
}
