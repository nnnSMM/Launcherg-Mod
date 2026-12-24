import { writable } from "svelte/store";

export const memo = writable<
  { workId: number; value: string; lastModified: "remote" | "local" }[]
>([]);

// Keep local edits synchronous. Only companion updates are batched.
const pending = new Map<number, ReturnType<typeof setTimeout>>();

export function publishMemo(workId: number, value: string, lastModified: "remote" | "local") {
  memo.update((items) => [
    { workId, value, lastModified },
    ...items.filter((item) => item.workId !== workId),
  ]);
  if (pending.has(workId)) return;
  pending.set(workId, setTimeout(async () => {
    pending.delete(workId);
    try {
      const { skyWay } = await import("./skyway");
      await skyWay.syncMemo(workId, localStorage.getItem(`smde_memo-${workId}`) ?? "");
    } catch (error) {
      console.error("Failed to sync memo", error);
    }
  }, 1000));
}

export function receiveMemoStorage(event: StorageEvent) {
  const match = /^smde_memo-(-?\d+)$/.exec(event.key ?? "");
  if (!match || !event.key) return;
  const workId = Number(match[1]);
  const value = localStorage.getItem(event.key) ?? "";
  if (value !== (event.newValue ?? "")) return;
  publishMemo(workId, value, "remote");
}
