export interface StorageEntry {
    id: string;
    name: string;
    folder: boolean;
    size: number | null;
}

export interface Storage {
    key: string;
    rootId: string;
    list(directoryId: string, pending: () => boolean): Promise<StorageEntry[]>;
    read(fileId: string, pending: () => boolean): Promise<ArrayBuffer>;
    create(directoryId: string, name: string, bytes: ArrayBuffer, pending: () => boolean): Promise<string>;
}
