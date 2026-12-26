# Continuum Sync

An Obsidian plugin for bidirectional vault sync with cloud storage you control. The plugin ID is `continuum-sync`. The first backend will use the native kDrive API.

## Development

Start with a read-only inventory in Obsidian on Windows and Android. Inventory should account for hidden files, configuration, and attachments. Vault-relative path rules determine which files are excluded from sync.

FolderSync stays active in the test vault and delivers the unpublished plugin build to Android. The inventory probe reports what Obsidian can enumerate and read. The next milestone verifies, in a dedicated kDrive test folder, that updates preserve the version history of the existing file.

Bidirectional sync follows after those checks. Initial reconciliation needs a preview. Interrupted jobs must resume safely, conflicting edits must preserve both versions, and exclusions must never cause a deletion.

## Test preview

Run `npm ci` and `npm run check`, then install `dist/main.js` and `dist/manifest.json` under `.obsidian/plugins/continuum-sync/` in the test vault. Enable the plugin manually on each device after FolderSync has copied both files.

- In **Settings → Continuum Sync**, choose **Inspect vault files**. The same action is available in the command palette. Compare the Windows and Android inventories with the files actually present on each device. Try a hidden path, a path under `.obsidian`, an attachment and an exclusion such as `.git/**`. Use **Read one file** to test a specific path independently of the listing. It reports the byte count for a successful read up to 8 MiB and keeps file contents off the report.
- Create a personal Infomaniak API token with `user_info` and `drive`. In the plugin settings, choose it from Obsidian Secret Storage and enter the numeric drive and test folder IDs from the web URL. Run **Continuum Sync: Test kDrive connection**. This makes one read-only folder listing request to Infomaniak.

The inventory stays in the plugin window. The token lives in Secret Storage and must be set up on each device. The selected Secret Storage entry is saved per device outside the synced plugin settings.

### kDrive version history test

Run **Continuum Sync: Test kDrive file versions** and confirm the test folder in the dialog. **Upload test versions** creates a uniquely named text file directly in kDrive using synthetic content, then updates it with a second version. The dialog reports whether kDrive returned the same file ID both times. Open the reported file's version history in the kDrive web app and check that the current content is `Version 2` and the earlier content is `Version 1`. The file remains in the test folder after the run.

### Sync plan lab

Create `continuum-sync-lab/` inside the test vault and exclude it from FolderSync on every device. In the existing configured kDrive test folder, create a child named `files`. The configured test folder ID stays at the parent. Use small synthetic files. The live vault and any sibling such as `syncbackup/` are outside this preview.

Open **Settings → Continuum Sync → Preview sync plan**. The preview lists both trees recursively and compares SHA-256 hashes of file contents up to 8 MiB per file. Rules in **Excluded paths** are relative to the lab root in this preview, and apply on both sides. An incomplete folder scan blocks the plan. Files whose bytes cannot be verified are marked **Unverified**.

Start with one local-only file, one kDrive-only file, a matching pair and a same-name pair with different bytes. Choose **Remember matching files** to explicitly record the matching pairs on this device. Modify, rename or remove a test file manually and rerun the preview. It proposes updates and deletions only against a saved baseline, and proposes file moves when the evidence is unambiguous. Confirm proposed renames and deletions by reviewing the plan. Only new-file rows have a manual action in the lab. Changing the exclusion rules gives the next preview a fresh baseline.

### Manual new-file transfers

Open the lab preview and choose **Upload new** or **Download new** beside one file. Only files up to 8 MiB with existing parent folders on both sides are covered in this preview. A changed source or a target with different contents stops the transfer. If a retry finds that the exact destination already contains the planned bytes, it verifies both copies without writing again. On success the plugin verifies both copies and remembers the confirmed bytes. Downloads check the local file immediately after creation. If the local file changes after that first successful read, the preview treats it as a separate edit against the downloaded baseline. If that first read cannot verify the written bytes, both copies are preserved for review and the transfer does not advance the baseline. Use a plain .txt file to isolate a transfer from plugins that automatically edit Markdown frontmatter. Expand **Transfer log** for the most recent runs and choose **Refresh sync plan** to check that the file now shows as **Equal**. Updates, overwrites, renames and deletions remain preview-only.
