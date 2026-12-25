/**
 * Files from a drag-and-drop, including everything inside dropped folders.
 * Browsers expose folders only through the entry API, so walk it where it exists.
 */

interface Entry {
  isFile: boolean;
  isDirectory: boolean;
  file?: (ok: (file: File) => void, fail: (err: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (entries: Entry[]) => void, fail: (err: unknown) => void) => void };
}

const MAX_FILES = 2000;

async function walk(entry: Entry, out: File[]): Promise<void> {
  if (out.length >= MAX_FILES) return;
  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>((resolve) => entry.file!(resolve, () => resolve(null)));
    if (file) out.push(file);
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    // readEntries returns the folder in batches until it returns none.
    for (;;) {
      const batch = await new Promise<Entry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
      if (!batch.length) break;
      for (const child of batch) await walk(child, out);
    }
  }
}

export async function filesFromDrop(data: DataTransfer): Promise<File[]> {
  const entries: Entry[] = [];
  for (const item of Array.from(data.items ?? [])) {
    const get = (item as DataTransferItem & { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry;
    const entry = item.kind === 'file' && get ? get.call(item) : null;
    if (entry) entries.push(entry);
  }
  if (!entries.length) return Array.from(data.files ?? []);
  const out: File[] = [];
  for (const entry of entries) await walk(entry, out);
  return out;
}
