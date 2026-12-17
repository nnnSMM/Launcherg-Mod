import { commandGetAllElements } from "@/lib/command";
import type {
  CollectionElement,
  CollectionElementsWithLabel,
  PlayStatus, // 追加
} from "@/lib/types";
import { createWritable } from "@/lib/utils";
import { getFriendlyErrorMessage } from "@/lib/errors";

export const COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS = 30_000;

const withCollectionElementsDeadline = <T>(operation: Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      callback();
    };
    const timeout = setTimeout(() => {
      finish(() =>
        reject(
          new Error(
            `Collection elements request timed out after ${COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS}ms`,
          ),
        ),
      );
    }, COLLECTION_ELEMENTS_REQUEST_TIMEOUT_MS);

    void operation.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });

// IPC returns flat records. Avoid invalidating every list and search index on an unchanged refresh.
function sameCollection(current: CollectionElement[], next: CollectionElement[]) {
  return current.length === next.length && next.every((entry, index) => {
    const old = current[index];
    if (entry === old) return true;
    const keys = Object.keys(entry) as (keyof CollectionElement)[];
    return keys.length === Object.keys(old).length &&
      keys.every((key) => entry[key] === old[key]);
  });
}

function createSidebarCollectionElements() {
  const [{ subscribe, update, set }, value] = createWritable<
    CollectionElement[]
  >([]);

  const [loadingStore, loading] = createWritable<boolean>(true); // Initial loading state
  const [errorStore, error] = createWritable<string | null>(null);
  type DeferredRefresh = {
    promise: Promise<CollectionElement[]>;
    resolve: (elements: CollectionElement[]) => void;
    reject: (reason?: unknown) => void;
  };

  let activeRequest: Promise<CollectionElement[]> | null = null;
  let trailingRefresh: DeferredRefresh | null = null;
  // SQLite's updated_at has second precision. Keep the finer image version
  // across refetches until a newer database update takes over.
  const repairedAt = new Map<number, number>();
  const applyImageVersions = (games: CollectionElement[]) => {
    if (!repairedAt.size) return games;
    return games.map((game) => {
      const version = repairedAt.get(game.id);
      if (version === undefined) return game;
      if (Date.parse(game.updatedAt) >= version) {
        repairedAt.delete(game.id);
        return game;
      }
      return { ...game, updatedAt: new Date(version).toISOString() };
    });
  };

  const createDeferredRefresh = (): DeferredRefresh => {
    let resolve!: (elements: CollectionElement[]) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<CollectionElement[]>(
      (nextResolve, nextReject) => {
        resolve = nextResolve;
        reject = nextReject;
      },
    );
    // Event handlers may intentionally ignore refresh results. Mark the
    // shared promise as handled without changing what callers observe.
    void promise.catch(() => {});
    return { promise, resolve, reject };
  };

  const startRequest = () => {
    loadingStore.set(true);
    errorStore.set(null);

    const managedRequest = (async () => {
      try {
        // Start on the next microtask so independently mounted startup
        // consumers can join the same IPC request.
        const freshElements = applyImageVersions(await withCollectionElementsDeadline(
          Promise.resolve().then(() => commandGetAllElements()),
        ));

        // If a mutation requested a trailing refresh, only that newer result
        // may become the confirmed store value.
        if (!trailingRefresh && !sameCollection(value(), freshElements)) {
          set(freshElements);
        }
        return freshElements;
      } catch (error) {
        errorStore.set(
          getFriendlyErrorMessage(
            error,
            "ゲーム一覧の読み込みに失敗しました",
          ),
        );
        throw error;
      } finally {
        const queuedRefresh = trailingRefresh;
        trailingRefresh = null;
        activeRequest = null;

        if (queuedRefresh) {
          const nextRequest = startRequest();
          void nextRequest.then(
            queuedRefresh.resolve,
            queuedRefresh.reject,
          );
        } else {
          loadingStore.set(false);
        }
      }
    })();

    // Preserve rejection for callers while preventing ignored UI-triggered
    // requests from becoming global unhandled rejections.
    void managedRequest.catch(() => {});
    activeRequest = managedRequest;
    return managedRequest;
  };

  let starting = false;
  const load = (reuse = false) => {
    if (trailingRefresh) return trailingRefresh.promise;
    if (activeRequest) return activeRequest;
    if ((starting || reuse) && !loading() && !error()) return Promise.resolve(value());
    return startRequest();
  };

  // The native library can arrive before either the sidebar or its route has mounted.
  const preload = () => {
    starting = true;
    void load();
    return () => { starting = false; };
  };

  const refetch = () => {
    if (!activeRequest) {
      return startRequest();
    }

    if (!trailingRefresh) {
      trailingRefresh = createDeferredRefresh();
    }
    return trailingRefresh.promise;
  };

  const refetchImages = (ids: number[]) => {
    const now = Date.now();
    for (const id of ids) repairedAt.set(id, now % 1000 ? now : now + 1);
    return refetch();
  };

  const updateLike = (id: number, isLike: boolean) => {
    const now = new Date();
    const likeAt = `${now.getFullYear()}-${now.getMonth() + 1
      }-${now.getDate()}`;
    update((elements) =>
      elements.map((v) =>
        v.id === id ? { ...v, likeAt: isLike ? likeAt : null } : v
      )
    );
  };

  const updatePlayStatus = (id: number, playStatus: PlayStatus) => {
    update((elements) =>
      elements.map((v) =>
        v.id === id ? { ...v, playStatus } : v
      )
    );
  };

  const [shown] = createWritable<CollectionElementsWithLabel[]>([]);

  return {
    subscribe,
    value,
    preload,
    load: () => load(),
    snapshot: () => load(true),
    refetch,
    refetchImages,
    updateLike,
    updatePlayStatus,
    shown,
    loading: loadingStore, // Expose loading store
    error: errorStore,
  };
}

export const sidebarCollectionElements = createSidebarCollectionElements();
