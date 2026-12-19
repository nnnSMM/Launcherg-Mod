import { wrap } from "svelte-spa-router/wrap";
import type { AsyncSvelteComponent } from "svelte-spa-router";
import type { SvelteComponent } from "svelte";
import LoadFailure from "@/components/UI/LoadFailure.svelte";
import RouteLoading from "@/components/UI/RouteLoading.svelte";
import WorkLoading from "@/components/Work/WorkLoading.svelte";
import { loadComponentWithDeadline } from "@/lib/componentLoader";
import { reportError } from "@/lib/errors";
import NotFound from "@/views/NotFound.svelte";

export type RouteLoadingData = { loadingComponent: typeof SvelteComponent };

type FailureProps = {
  error?: unknown;
  scope?: string;
  reportOnMount?: boolean;
  retainForWrap?: boolean;
};

export const recoverableRoute = (
  scope: string,
  loader: AsyncSvelteComponent,
  loadingComponent: typeof SvelteComponent = RouteLoading,
) => {
  // wrap() copies an empty props object, so retain this object until wrap has
  // captured it. The marker is removed before Router can pass props onward.
  const failureProps: FailureProps = { retainForWrap: true };
  let loadGeneration = 0;
  const route = wrap({
    asyncComponent: async () => {
      const generation = ++loadGeneration;
      try {
        const component = await loadComponentWithDeadline(loader, scope);
        if (generation === loadGeneration) {
          delete failureProps.error;
          delete failureProps.scope;
          delete failureProps.reportOnMount;
        }
        return component;
      } catch (error) {
        reportError(scope, error);
        if (generation === loadGeneration) {
          failureProps.error = error;
          failureProps.scope = scope;
          failureProps.reportOnMount = false;
        }
        return { default: LoadFailure };
      }
    },
    // svelte-spa-router 3 marks its built-in placeholder as the loaded route.
    // A second navigation to the same route then discards the pending import.
    // Let the app display the placeholder independently until routeLoaded.
    userData: { loadingComponent } satisfies RouteLoadingData,
    props: failureProps,
  });
  delete failureProps.retainForWrap;
  return route;
};

const homeRoute = recoverableRoute(
  "route.home",
  () => import("@/views/Home.svelte"),
);

export const routes = {
  "/": homeRoute,
  "/demo": homeRoute,
  "/big-picture": recoverableRoute(
    "route.bigPicture",
    () => import("@/views/BigPicture.svelte"),
  ),
  "/stats": recoverableRoute(
    "route.stats",
    () => import("@/views/Stats.svelte"),
  ),
  "/works/:id": recoverableRoute(
    "route.work",
    () => import("@/views/Work.svelte"),
    WorkLoading,
  ),
  "/memos/:id": recoverableRoute(
    "route.memo",
    () => import("@/views/Memo.svelte"),
  ),
  "/companion": recoverableRoute(
    "route.companion",
    () => import("@/views/MobileCompanion.svelte"),
  ),
  "/settings/play-status": recoverableRoute(
    "route.playStatus",
    () => import("@/views/PlayStatusBulkEditor.svelte"),
  ),
  "/settings/shortcut": recoverableRoute(
    "route.settings",
    () => import("@/views/Settings.svelte"),
  ),
  "/overlay": recoverableRoute(
    "route.overlay",
    () => import("@/views/Overlay.svelte"),
  ),
  "*": NotFound,
};
