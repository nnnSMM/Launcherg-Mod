<script lang="ts">
  import { hasContext, onMount, setContext } from "svelte";
  import { get } from "svelte/store";
  import { NATIVE_PRESENTATION_CONTEXT } from "@/lib/nativePresentation";
  import { WORK_COVER, createCoverPreload } from "@/components/Work/workPalette";
  import { works } from "@/store/works";
  import Work from "@/components/Work/Work.svelte";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { commandGetCollectionElement } from "@/lib/command";
  import type { CollectionElement, Work as WorkType } from "@/lib/types";
  import { listen } from "@tauri-apps/api/event";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import WorkLoading from "@/components/Work/WorkLoading.svelte";
  import RouteLoading from "@/components/UI/RouteLoading.svelte";

  export let sectioned = true;
  export let presentation: import("@/lib/designPack").NativeLayout | undefined = undefined;
  export let params: { id: string };

  const cover = sectioned && !presentation && !hasContext(NATIVE_PRESENTATION_CONTEXT)
    ? setContext(WORK_COVER, createCoverPreload())
    : undefined;

  let currentWork: WorkType | null = null;
  let currentElement: CollectionElement | null = null;
  // Startup image repair refreshes the library in batches, including an open work.
  $: if (currentElement) {
    const fresh = $sidebarCollectionElements.find((game) => game.id === currentElement?.id);
    if (fresh && Date.parse(fresh.updatedAt) > Date.parse(currentElement.updatedAt)) {
      currentElement = {
        ...currentElement,
        icon: fresh.icon,
        thumbnail: fresh.thumbnail,
        thumbnailWidth: fresh.thumbnailWidth,
        thumbnailHeight: fresh.thumbnailHeight,
        updatedAt: fresh.updatedAt,
      };
    }
  }
  let pendingWork: WorkType | null = null;
  let errorMsg: string | null = null;
  let isRouteLoading = true;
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
  type InitialElementLoad = {
    workId: number;
    settled: boolean;
    attemptsStarted: number;
    activeAttempts: number;
    retryQueued: boolean;
    hasFirstError: boolean;
    firstError?: unknown;
    retryError?: unknown;
    deadlineId?: ReturnType<typeof setTimeout>;
    resolve: (element: CollectionElement) => void;
    reject: (error: unknown) => void;
  };
  const createElementRefreshCycle = (): ElementRefreshCycle => ({
    inFlight: 0,
    isRecovering: false,
    deadlineIds: new Set(),
  });
  let elementRefreshCycle = createElementRefreshCycle();
  let initialElementLoad: InitialElementLoad | undefined;
  let elementRequestsInFlight = 0;
  let allowSecondElementRequest = false;

  const isCurrentElementRefresh = (
    workId: number,
    requestId: number,
  ) =>
    !isDestroyed &&
    requestId === elementRefreshRequestId &&
    (pendingWork ?? currentWork)?.id === workId &&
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

  const getElementRequestLimit = (cycle: ElementRefreshCycle) =>
    allowSecondElementRequest || cycle.isRecovering ? 2 : 1;

  const finishElementRequest = () => {
    elementRequestsInFlight -= 1;
    if (elementRequestsInFlight === 0) {
      allowSecondElementRequest = false;
    }
  };

  function pumpElementRequests() {
    if (isDestroyed) return;

    const initial = initialElementLoad;
    const hasQueuedInitialAttempt =
      initial !== undefined &&
      !initial.settled &&
      (initial.attemptsStarted === 0 ||
        (initial.retryQueued && initial.attemptsStarted === 1));
    if (
      hasQueuedInitialAttempt &&
      elementRequestsInFlight < getElementRequestLimit(elementRefreshCycle)
    ) {
      startInitialElementAttempt(initial);
      return;
    }

    pumpElementRefreshCycle(elementRefreshCycle);
  }

  function pumpElementRefreshCycle(cycle: ElementRefreshCycle) {
    if (
      isDestroyed ||
      cycle !== elementRefreshCycle ||
      cycle.queued === undefined
    ) {
      return;
    }

    const maxInFlight = cycle.isRecovering ? 2 : 1;
    if (
      cycle.inFlight >= maxInFlight ||
      elementRequestsInFlight >= getElementRequestLimit(cycle)
    ) {
      return;
    }

    const refresh = cycle.queued;
    cycle.queued = undefined;
    startElementRefresh(cycle, refresh);
  }

  function startElementRefresh(
    cycle: ElementRefreshCycle,
    refresh: QueuedElementRefresh,
  ) {
    cycle.inFlight += 1;
    elementRequestsInFlight += 1;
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
      pumpElementRequests();
    }, ELEMENT_REFRESH_DEADLINE_MS);
    cycle.deadlineIds.add(deadlineId);

    void commandGetCollectionElement(refresh.workId).then(
      (element) => {
        didSettle = true;
        clearTimeout(deadlineId);
        cycle.deadlineIds.delete(deadlineId);
        cycle.inFlight -= 1;
        finishElementRequest();
        if (isCurrentElementRefresh(refresh.workId, refresh.requestId)) {
          if (pendingWork?.id === refresh.workId) {
            currentWork = pendingWork;
            pendingWork = null;
            isRouteLoading = false;
          }
          currentElement = element;
          errorMsg = null;
        }
        if (cycle.inFlight === 0) {
          cycle.isRecovering = false;
        }
        pumpElementRequests();
      },
      (error) => {
        didSettle = true;
        clearTimeout(deadlineId);
        cycle.deadlineIds.delete(deadlineId);
        cycle.inFlight -= 1;
        finishElementRequest();
        if (!didReachDeadline) {
          applyElementRefreshError(refresh, error);
        }
        if (cycle.inFlight === 0) {
          cycle.isRecovering = false;
        }
        pumpElementRequests();
      },
    );
  }

  function settleInitialElementLoad(
    request: InitialElementLoad,
    element: CollectionElement,
  ) {
    request.settled = true;
    request.retryQueued = false;
    if (request.deadlineId !== undefined) {
      clearTimeout(request.deadlineId);
      request.deadlineId = undefined;
    }
    if (initialElementLoad === request) {
      initialElementLoad = undefined;
    }
    request.resolve(element);
  }

  function rejectInitialElementLoad(
    request: InitialElementLoad,
    error: unknown,
  ) {
    request.settled = true;
    request.retryQueued = false;
    if (request.deadlineId !== undefined) {
      clearTimeout(request.deadlineId);
      request.deadlineId = undefined;
    }
    if (initialElementLoad === request) {
      initialElementLoad = undefined;
    }
    request.reject(error);
  }

  function startInitialElementAttempt(request: InitialElementLoad) {
    const attemptIndex = request.attemptsStarted;
    request.attemptsStarted += 1;
    request.retryQueued = false;
    request.activeAttempts += 1;
    elementRequestsInFlight += 1;

    if (attemptIndex === 0) {
      request.deadlineId = setTimeout(() => {
        request.deadlineId = undefined;
        if (request.settled || request.attemptsStarted !== 1) return;

        request.retryQueued = true;
        allowSecondElementRequest = true;
        pumpElementRequests();
      }, ELEMENT_REFRESH_DEADLINE_MS);
    }

    void commandGetCollectionElement(request.workId).then(
      (element) => {
        request.activeAttempts -= 1;
        finishElementRequest();
        if (!request.settled) {
          settleInitialElementLoad(request, element);
        }
        pumpElementRequests();
      },
      (error) => {
        request.activeAttempts -= 1;
        finishElementRequest();
        if (attemptIndex === 0) {
          request.hasFirstError = true;
          request.firstError = error;
          if (request.deadlineId !== undefined) {
            clearTimeout(request.deadlineId);
            request.deadlineId = undefined;
          }
        } else {
          request.retryError = error;
        }

        if (!request.settled) {
          if (request.attemptsStarted === 1 && !request.retryQueued) {
            rejectInitialElementLoad(request, error);
          } else if (
            request.attemptsStarted === 2 &&
            request.activeAttempts === 0
          ) {
            rejectInitialElementLoad(
              request,
              request.hasFirstError ? request.firstError : request.retryError,
            );
          }
        }
        pumpElementRequests();
      },
    );
  }

  const requestInitialElement = (workId: number) => {
    let resolve!: (element: CollectionElement) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<CollectionElement>(
      (nextResolve, nextReject) => {
        resolve = nextResolve;
        reject = nextReject;
      },
    );
    const request: InitialElementLoad = {
      workId,
      settled: false,
      attemptsStarted: 0,
      activeAttempts: 0,
      retryQueued: false,
      hasFirstError: false,
      resolve,
      reject,
    };
    initialElementLoad = request;
    if (elementRequestsInFlight > 0) {
      allowSecondElementRequest = true;
    }
    pumpElementRequests();
    return promise;
  };

  const retireInitialElementLoad = () => {
    const request = initialElementLoad;
    if (request === undefined || request.settled) return;

    rejectInitialElementLoad(
      request,
      new Error("Initial collection element request retired"),
    );
  };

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
    pumpElementRequests();
  };

  const loadData = async (id: number) => {
    const requestId = ++loadRequestId;
    isRouteLoading = true;
    pendingWork = null;
    elementRefreshRequestId += 1;
    retireInitialElementLoad();
    retireElementRefreshCycle();
    elementRefreshCycle = createElementRefreshCycle();
    errorMsg = null;
    try {
      const registration = get(sidebarCollectionElements).find(game => game.id === id);
      cover?.start(registration);
      let refreshed: WorkType | undefined;
      const w = await works.get(id, (updated) => {
        if (isDestroyed || requestId !== loadRequestId || updated.id !== id) return;
        refreshed = updated;
        if (pendingWork?.id === id) pendingWork = updated;
        if (currentWork?.id === id) currentWork = updated;
      }, registration);
      if (isDestroyed || requestId !== loadRequestId) return;
      if (!w) throw new Error("Work not found");
      const refreshRequestId = elementRefreshRequestId;
      try {
        const e = await requestInitialElement(w.id);
        if (isDestroyed || requestId !== loadRequestId) return;
        if (refreshRequestId === elementRefreshRequestId) {
          currentWork = refreshed ?? w;
          currentElement = e;
        } else {
          pendingWork = refreshed ?? w;
          queueElementRefresh(w.id, elementRefreshRequestId, true);
        }
      } catch (error) {
        if (isDestroyed || requestId !== loadRequestId) return;
        if (refreshRequestId !== elementRefreshRequestId) {
          pendingWork = refreshed ?? w;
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
    } finally {
      if (!isDestroyed && requestId === loadRequestId && pendingWork === null) {
        isRouteLoading = false;
      }
    }
  };

  $: if (params.id) {
    void loadData(+params.id);
  }

  onMount(() => {
    isDestroyed = false;
    const refetchSidebar = () =>
      sidebarCollectionElements.refetch().catch((error) => {
        reportError("work.sidebar.refetch", error);
      });

    void sidebarCollectionElements.load().catch((error) => {
      reportError("work.sidebar.load", error);
    });

    const disposeCollectionListener = manageAsyncCleanup(
      listen<number>("collection-element-updated", (event) => {
        if (isDestroyed) return;
        if (event.payload === +params.id) {
          const refreshRequestId = ++elementRefreshRequestId;
          // UIの再構築を防ぐため、プロパティの静かな更新のみ行う
          const refreshWork = pendingWork ?? currentWork;
          if (refreshWork?.id === event.payload) {
            const workId = refreshWork.id;
            queueElementRefresh(
              workId,
              refreshRequestId,
              pendingWork !== null || currentElement === null,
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
      retireInitialElementLoad();
      retireElementRefreshCycle();
      disposeCollectionListener();
    };
  });
</script>

<div class="relative h-full w-full">
  {#if errorMsg}
    <div class="p-4 text-text-error">
      ゲームデータの読み込みに失敗しました: {errorMsg}
    </div>
  {:else if currentWork && currentElement}
    <div
      class="h-full w-full"
      class:pointer-events-none={isRouteLoading}
      aria-busy={isRouteLoading}
      inert={isRouteLoading}
    >
      <Work {sectioned} {presentation} work={currentWork} element={currentElement} />
    </div>
  {:else}
    <WorkLoading {params} />
  {/if}

  {#if isRouteLoading && currentWork && currentElement}
    <RouteLoading label="次のゲームを読み込み中" />
  {/if}
</div>
