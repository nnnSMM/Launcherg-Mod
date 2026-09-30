import NotFound from "@/views/NotFound.svelte";
import { wrap } from "svelte-spa-router/wrap";
import type { AsyncSvelteComponent } from "svelte-spa-router";
import LoadFailure from "@/components/UI/LoadFailure.svelte";
import { loadComponentWithDeadline } from "@/lib/componentLoader";
import { reportError } from "@/lib/errors";

type FailureProps = {
  error?: unknown;
  scope?: string;
  reportOnMount?: boolean;
  retainForWrap?: boolean;
};

export const recoverableRoute = (
  scope: string,
  loader: AsyncSvelteComponent,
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
  "/stats": recoverableRoute(
    "route.stats",
    () => import("@/views/Stats.svelte"),
  ),
  "/works/:id": recoverableRoute(
    "route.work",
    () => import("@/views/Work.svelte"),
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
