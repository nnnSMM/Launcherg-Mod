import { writable } from "svelte/store";

export const journalSession = writable<{
  month: Date;
  selectedKey: string;
  initialized: boolean;
} | null>(null);

export const bulkEditorSelection = writable(new Set<number>());

export const historyView = writable({ year: 0, day: "", lifetime: true });
export const showLibraryAnalysis = writable(false);
