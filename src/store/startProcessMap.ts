import { createWritable } from "@/lib/utils";
import { commandPlayGame } from "@/lib/command";
import { writable } from "svelte/store";

export const [startProcessMap, getStartProcessMap] = createWritable<{
  [key: string]: number;
}>({});

/** 起動要求をゲーム単位で共有し、IPCの二重実行を防ぐ。 */
export const startingGameIds = writable<Set<number>>(new Set());

const pendingStarts = new Map<number, Promise<number | null>>();

export const launchGame = (
  gameId: number,
  isRunAsAdmin: boolean,
): Promise<number | null> => {
  const pending = pendingStarts.get(gameId);
  if (pending) {
    return pending;
  }

  startingGameIds.update((ids) => {
    const next = new Set(ids);
    next.add(gameId);
    return next;
  });

  const request = (async () => {
    try {
      const processId = await commandPlayGame(gameId, isRunAsAdmin);
      if (processId !== null) {
        startProcessMap.update((processes) => ({
          ...processes,
          [gameId]: processId,
        }));
      }
      return processId;
    } finally {
      pendingStarts.delete(gameId);
      startingGameIds.update((ids) => {
        const next = new Set(ids);
        next.delete(gameId);
        return next;
      });
    }
  })();

  pendingStarts.set(gameId, request);
  return request;
};
