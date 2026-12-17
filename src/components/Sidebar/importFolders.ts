export type FolderPath = {
  id: number;
  path: string;
  source?: "manual" | "menu" | "store";
};

// Compare Windows spellings without changing the path passed to Tauri.
export function folderKey(path: string) {
  const key = path.trim().replaceAll("/", "\\").toLowerCase()
    .replace(/^\\\\\?\\unc\\/, "\\\\").replace(/^\\\\\?\\/, "");
  return /^[a-z]:\\$/.test(key) ? key : key.replace(/\\+$/, "");
}

export function uniqueFolders(paths: string[]) {
  const folders = new Map<string, string>();
  for (const path of paths) {
    const key = folderKey(path);
    if (key && !folders.has(key)) folders.set(key, path.trim());
  }
  return folders;
}

// Older versions saved detected store folders among the editable paths.
// Use the old detection history even before the asynchronous scan completes.
export function splitFolders(saved: FolderPath[], presented: string[]) {
  // The old prefix removal stored extended UNC paths as "unc\server\share".
  const legacy = new Set(presented.map(path => folderKey(path.replace(/^unc\\/i, "\\\\"))));
  const manual: FolderPath[] = [];
  const store: string[] = [];
  const menu: string[] = [];
  for (const entry of saved) {
    if (entry.source === "store" || (!entry.source && legacy.has(folderKey(entry.path)))) {
      store.push(entry.path);
    } else if (entry.source === "menu") {
      menu.push(entry.path);
    } else {
      // Historic random IDs can collide in large collections.
      manual.push({ ...entry, id: manual.length });
    }
  }
  return { manual, store, menu };
}
