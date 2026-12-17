<script lang="ts">
  import { location } from "svelte-spa-router";
  import { isStandalonePwa } from "@/lib/pwa";
  import { loadComponentWithDeadline } from "@/lib/componentLoader";
  import Landing from "@/views/Landing.svelte";
  import LoadFailure from "@/components/UI/LoadFailure.svelte";
  import RouteLoading from "@/components/UI/RouteLoading.svelte";
  import { theme } from "@/store/theme";
  import type App from "../App.svelte";

  const standalone = isStandalonePwa() || window.location.pathname.endsWith("/companion.html");
  let request: Promise<typeof import("../App.svelte")> | undefined;
  let app: App | undefined;

  // Keep Back available during a slow or failed load. Only a mounted App owns navigation.
  $: if (!app) {
    if (!standalone && ($location === "/" || $location === "/landing")) {
      request = undefined;
    } else if (!request) {
      request = loadComponentWithDeadline(() => import("../App.svelte"), "demo.app");
    }
  }
</script>

<svelte:window on:storage={event => !app && theme.onStorage(event)} />

{#if request}
  {#await request}
    <RouteLoading />
  {:then module}
    <svelte:component this={module.default} bind:this={app} />
  {:catch error}
    <LoadFailure {error} scope="demo.app" />
  {/await}
{:else}
  <Landing />
{/if}
