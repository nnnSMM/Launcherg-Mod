<script lang="ts">
  import { onMount } from "svelte";
  import { works } from "@/store/works";
  import Work from "@/components/Work/Work.svelte";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { commandGetCollectionElement } from "@/lib/command";
  import type { CollectionElement, Work as WorkType } from "@/lib/types";
  import { listen } from "@tauri-apps/api/event";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";

  export let params: { id: string };

  let currentWork: WorkType | null = null;
  let currentElement: CollectionElement | null = null;
  let errorMsg: string | null = null;
  let loadRequestId = 0;
  let elementRefreshRequestId = 0;
  let isDestroyed = false;
  const ELEMENT_REFRESH_DEADLINE_MS = 30_000;
  type QueuedElementRefresh = {
    workId: number;
    requestId: number;
    showLoadError: boolean;
  };
  type ElementRefreshCycle = {
    inFlight: number;
    isRecovering: boolean;
    queued?: QueuedElementRefresh;
    deadlineIds: Set<ReturnType<typeof setTimeout>>;
  };
  const createElementRefreshCycle = (): ElementRefreshCycle => ({
    inFlight: 0,
    isRecovering: false,
    deadlineIds: new Set(),
  });
  let elementRefreshCycle = createElementRefreshCycle();

  const isCurrentElementRefresh = (
    workId: number,
    requestId: number,
  ) =>
    !isDestroyed &&
    requestId === elementRefreshRequestId &&
    currentWork?.id === workId &&
    +params.id === workId;

  const applyElementRefreshError = (
    refresh: QueuedElementRefresh,
    error: unknown,
  ) => {
    if (!isCurrentElementRefresh(refresh.workId, refresh.requestId)) return;

    if (refresh.showLoadError) {
      reportError("work.load", error);
      errorMsg = getFriendlyErrorMessage(
        error,
        "ゲーム情報の読み込みに失敗しました",
      );
    } else {
      reportError("work.collection.refresh", error);
    }
  };

  function pumpElementRefreshCycle(cycle: ElementRefreshCycle) {
    if (
      isDestroyed ||
      cycle !== elementRefreshCycle ||
      cycle.queued === undefined
    ) {
      return;
    }

    const maxInFlight = cycle.isRecovering ? 2 : 1;
    if (cycle.inFlight >= maxInFlight) return;

    const refresh = cycle.queued;
    cycle.queued = undefined;
    startElementRefresh(cycle, refresh);
  }

  function startElementRefresh(
    cycle: ElementRefreshCycle,
    refresh: QueuedElementRefresh,
  ) {
    cycle.inFlight += 1;
    let didReachDeadline = false;
    let didSettle = false;
    const deadlineId = setTimeout(() => {
      cycle.deadlineIds.delete(deadlineId);
      if (didSettle) return;

      didReachDeadline = true;
      cycle.isRecovering = true;
      applyElementRefreshError(
        refresh,
        new Error(
          `Collection element refresh deadline exceeded after ${ELEMENT_REFRESH_DEADLINE_MS}ms`,
        ),
      );
      pumpElementRefreshCycle(cycle);
    }, ELEMENT_REFRESH_DEADLINE_MS);
    cycle.deadlineIds.add(deadlineId);

    void commandGetCollectionElement(refresh.workId).then(
      (element) => {
        didSettle = true;
        clearTimeout(deadlineId);
        cycle.deadlineIds.delete(deadlineId);
        cycle.inFlight -= 1;
        if (isCurrentElementRefresh(refresh.workId, refresh.requestId)) {
          currentElement = element;
          errorMsg = null;
        }
        if (cycle.inFlight === 0) {
          cycle.isRecovering = false;
        }
        pumpElementRefreshCycle(cycle);
      },
      (error) => {
        didSettle = true;
        clearTimeout(deadlineId);
        cycle.deadlineIds.delete(deadlineId);
        cycle.inFlight -= 1;
        if (!didReachDeadline) {
          applyElementRefreshError(refresh, error);
        }
        if (cycle.inFlight === 0) {
          cycle.isRecovering = false;
        }
        pumpElementRefreshCycle(cycle);
      },
    );
  }

  const retireElementRefreshCycle = () => {
    elementRefreshCycle.queued = undefined;
    elementRefreshCycle.deadlineIds.forEach((deadlineId) => {
      clearTimeout(deadlineId);
    });
    elementRefreshCycle.deadlineIds.clear();
  };

  const queueElementRefresh = (
    workId: number,
    requestId: number,
    showLoadError: boolean,
  ) => {
    if (isDestroyed) return;

    const cycle = elementRefreshCycle;
    cycle.queued = { workId, requestId, showLoadError };
    pumpElementRefreshCycle(cycle);
  };

  const loadData = async (id: number) => {
    const requestId = ++loadRequestId;
    elementRefreshRequestId += 1;
    retireElementRefreshCycle();
    elementRefreshCycle = createElementRefreshCycle();
    errorMsg = null;
    try {
      const w = await works.get(id);
      if (isDestroyed || requestId !== loadRequestId) return;
      if (!w) throw new Error("Work not found");
      const refreshRequestId = elementRefreshRequestId;
      try {
        const e = await commandGetCollectionElement(w.id);
        if (isDestroyed || requestId !== loadRequestId) return;
        currentWork = w;
        if (refreshRequestId === elementRefreshRequestId) {
          currentElement = e;
        } else {
          queueElementRefresh(w.id, elementRefreshRequestId, true);
        }
      } catch (error) {
        if (isDestroyed || requestId !== loadRequestId) return;
        if (refreshRequestId !== elementRefreshRequestId) {
          currentWork = w;
          queueElementRefresh(w.id, elementRefreshRequestId, true);
          return;
        }
        throw error;
      }
    } catch (error) {
      if (isDestroyed || requestId !== loadRequestId) return;
      reportError("work.load", error);
      errorMsg = getFriendlyErrorMessage(
        error,
        "ゲーム情報の読み込みに失敗しました",
      );
    }
  };

  $: if (params.id) {
    currentWork = null;
    currentElement = null;
    void loadData(+params.id);
  }

  onMount(() => {
    isDestroyed = false;
    const refetchSidebar = () =>
      sidebarCollectionElements.refetch().catch((error) => {
        reportError("work.sidebar.refetch", error);
      });

    void refetchSidebar();

    const disposeCollectionListener = manageAsyncCleanup(
      listen<number>("collection-element-updated", (event) => {
        if (isDestroyed) return;
        if (event.payload === +params.id) {
          const refreshRequestId = ++elementRefreshRequestId;
          // UIの再構築を防ぐため、プロパティの静かな更新のみ行う
          if (currentWork?.id === event.payload) {
            const workId = currentWork.id;
            queueElementRefresh(
              workId,
              refreshRequestId,
              currentElement === null,
            );
          }
        }
        // サイドバーのプレイ時間等も最新化
        void refetchSidebar();
      }),
      (error) => reportError("work.collection.listen", error),
    );

    return () => {
      isDestroyed = true;
      loadRequestId += 1;
      elementRefreshRequestId += 1;
      retireElementRefreshCycle();
      disposeCollectionListener();
    };
  });
</script>

{#if errorMsg}
  <div class="p-4 text-text-error">
    Error loading game data: {errorMsg}
  </div>
{:else if currentWork && currentElement}
  <div class="w-full h-full">
    <Work work={currentWork} element={currentElement} />
  </div>
{/if}
