<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import type { DesignExtension } from "@/lib/designPack";
  import ExtensionWorkspace from "./ExtensionWorkspace.svelte";
  export let extension: DesignExtension;
  const dispatch = createEventDispatcher<{ failure: void }>();
</script>

<section class="design-editor-frame" aria-label="AIデザイン編集">
  <ExtensionWorkspace {extension} editor on:failure={() => dispatch("failure")} />
</section>
<style>.design-editor-frame { height: 100%; min-height: 0; }</style>
