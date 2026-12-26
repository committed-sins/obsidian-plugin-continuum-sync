import { App, Modal, Notice, Plugin, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import { inventoryVault, probeFile } from "./inventory";
import { checkKDriveFolder, testKDriveVersions } from "./kdrive";

import { SyncPreviewModal } from "./sync-preview";

const secretSelectionKey = "continuum-sync:kdrive-secret-id";

interface Settings {
    driveId: string;
    folderId: string;
    exclusions: string;
}

export default class ContinuumSync extends Plugin
{
    settings: Settings = { driveId: "", folderId: "", exclusions: "" };
    secretId = "";

    async onload(): Promise<void>
    {
        const saved = await this.loadData() as (Partial<Settings> & { secretId?: unknown }) | null;
        const { secretId: legacySecretId, ...sharedSettings } = saved ?? {};
        this.settings = { ...this.settings, ...sharedSettings };
        const localSecretId: unknown = this.app.loadLocalStorage(secretSelectionKey);
        if (typeof localSecretId === "string") {
            this.secretId = localSecretId;
        } else if (typeof legacySecretId === "string" && legacySecretId
            && this.app.secretStorage.getSecret(legacySecretId)) {
            this.selectSecret(legacySecretId);
        }
        this.addSettingTab(new ContinuumSettings(this.app, this));
        this.addCommand({
            id: "preview-sync-plan",
            name: "Preview sync plan",
            callback: () => this.openSyncPreview(),
        });
        this.addCommand({
            id: "inspect-vault",
            name: "Inspect vault files",
            callback: () => this.openInventory(),
        });
        this.addCommand({
            id: "test-kdrive",
            name: "Test kDrive connection",
            callback: () => void this.testConnection(),
        });
        this.addCommand({
            id: "test-kdrive-versions",
            name: "Test kDrive file versions",
            callback: () => this.openVersionTest(),
        });
    }

    openSyncPreview(): void
    {
        const { driveId, folderId, exclusions } = this.settings;
        const token = this.getKDriveToken();
        if (!token || !/^[1-9]\d*$/.test(driveId) || !/^[1-9]\d*$/.test(folderId)) {
            new Notice("Set the kDrive API token and the numeric test folder and drive IDs first.");
            return;
        }
        const current = () => this.settings.driveId === driveId && this.settings.folderId === folderId
            && this.settings.exclusions === exclusions && this.getKDriveToken() === token;
        new SyncPreviewModal(this.app, { token, driveId, folderId }, exclusions, current).open();
    }

    openInventory(): void
    {
        new InventoryModal(this.app, this.settings.exclusions).open();
    }

    openVersionTest(): void
    {
        const { driveId, folderId } = this.settings;
        const token = this.getKDriveToken();
        if (!token || !driveId || !folderId) {
            new Notice("Set the kDrive token, drive ID and test folder ID first.");
            return;
        }
        new KDriveVersionTestModal(this.app, token, driveId, folderId).open();
    }

    selectSecret(secretId: string | null): void
    {
        const selection = secretId ?? "";
        try {
            this.app.saveLocalStorage(secretSelectionKey, selection);
            this.secretId = selection;
        } catch {
            new Notice("Could not save the kDrive token selection on this device.");
        }
    }

    private getKDriveToken(): string
    {
        return this.secretId ? this.app.secretStorage.getSecret(this.secretId)?.trim() ?? "" : "";
    }

    async updateSetting(key: keyof Settings, value: string): Promise<void>
    {
        this.settings[key] = value;
        await this.saveData(this.settings);
    }

    async testConnection(): Promise<void>
    {
        const { driveId, folderId } = this.settings;
        const token = this.getKDriveToken();
        new Notice(await checkKDriveFolder(token, driveId, folderId), 8000);
    }
}

class ContinuumSettings extends PluginSettingTab
{
    constructor(app: App, private readonly plugin: ContinuumSync)
    {
        super(app, plugin);
    }

    display(): void
    {
        const { containerEl } = this;
        containerEl.empty();
        new Setting(containerEl)
            .setName("Sync plan")
            .setDesc("Compare continuum-sync-lab/ with the files/ subfolder of the configured kDrive test folder.")
            .addButton((button) => button.setButtonText("Preview sync plan").onClick(() => this.plugin.openSyncPreview()));
        new Setting(containerEl)
            .setName("Vault file inventory")
            .setDesc("List vault files and check whether individual paths are readable.")
            .addButton((button) => button.setButtonText("Inspect vault files").onClick(() => this.plugin.openInventory()));
        new Setting(containerEl)
            .setName("kDrive API token")
            .setDesc("Create a personal Infomaniak API token with user_info and drive, then add it to Obsidian Secret Storage.")
            .addExtraButton((button) => button.setIcon("external-link")
                .setTooltip("Open Infomaniak API tokens")
                .onClick(() => window.open("https://manager.infomaniak.com/v3/ng/profile/user/token/list", "_blank", "noopener")))
            .addComponent((el) => new SecretComponent(this.app, el)
                .setValue(this.plugin.secretId)
                .onChange((value) => this.plugin.selectSecret(value)));
        new Setting(containerEl)
            .setName("kDrive ID")
            .setDesc("The number after /drive/ in the kDrive web URL.")
            .addText((text) => text.setValue(this.plugin.settings.driveId)
                .onChange((value) => this.plugin.updateSetting("driveId", value.trim())));
        new Setting(containerEl)
            .setName("Test folder ID")
            .setDesc("Open the test folder in kDrive and use the number after /files/.")
            .addText((text) => text.setValue(this.plugin.settings.folderId)
                .onChange((value) => this.plugin.updateSetting("folderId", value.trim())));
        new Setting(containerEl)
            .setName("Test kDrive connection")
            .addButton((button) => button.setButtonText("Test").onClick(() => void this.plugin.testConnection()));
        new Setting(containerEl)
            .setName("Test kDrive file versions")
            .setDesc("Open the manual upload test for the configured test folder.")
            .addButton((button) => button.setButtonText("Open version test").onClick(() => this.plugin.openVersionTest()));
        new Setting(containerEl)
            .setName("Excluded paths")
            .setDesc("One vault-relative path or glob per line. Use .git or .git/** to skip the Git folder.")
            .addTextArea((text) => text.setValue(this.plugin.settings.exclusions)
                .onChange((value) => this.plugin.updateSetting("exclusions", value)));
    }
}

class KDriveVersionTestModal extends Modal
{
    constructor(
        app: App, private readonly token: string, private readonly driveId: string, private readonly folderId: string,
    )
    {
        super(app);
    }

    onOpen(): void
    {
        this.setTitle("Test kDrive file versions");
        this.contentEl.createEl("p", {
            text: `This creates one new test file in kDrive ${this.driveId}, folder ${this.folderId}, and uploads two versions. The file stays in kDrive for inspection.`,
        });
        const status = this.contentEl.createEl("p", { attr: { role: "status" } });
        new Setting(this.contentEl).addButton((button) => button
            .setButtonText("Upload test versions")
            .setCta()
            .onClick(async () =>
            {
                button.setDisabled(true);
                status.setText("Uploading test versions…");
                try {
                    const result = await testKDriveVersions(this.token, this.driveId, this.folderId,
                        (message) => status.setText(message));
                    status.setText(result);
                } catch {
                    status.setText("The version test stopped unexpectedly. Check the test folder before retrying.");
                }
            }));
    }

    onClose(): void
    {
        this.contentEl.empty();
    }
}

class InventoryModal extends Modal
{
    constructor(app: App, private readonly exclusions: string)
    {
        super(app);
    }

    onOpen(): void
    {
        this.setTitle("Vault file inventory");
        let path = "";
        const outcome = this.contentEl.createDiv();
        new Setting(this.contentEl)
            .setName("Read one file")
            .setDesc("Use a vault-relative path to check whether the adapter can read an unlisted or hidden file.")
            .addText((text) => text.setPlaceholder(".obsidian/app.json").onChange((value) => { path = value; }))
            .addButton((button) => button.setButtonText("Read").onClick(async () =>
            {
                button.setDisabled(true);
                outcome.setText(await probeFile(this.app.vault.adapter, path));
                button.setDisabled(false);
            }));

        const report = this.contentEl.createEl("textarea", { attr: { readonly: "", rows: "16", "aria-label": "Vault file inventory" } });
        report.style.width = "100%";
        report.value = "Scanning vault…";
        void inventoryVault(this.app.vault, this.exclusions)
            .then((value) => { report.value = value; })
            .catch(() => { report.value = "Could not complete the inventory."; });
    }

    onClose(): void
    {
        this.contentEl.empty();
    }
}
