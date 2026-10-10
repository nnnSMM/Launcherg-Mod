<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { theme } from "@/store/theme";
  import type { DesignExtension } from "@/lib/designPack";
  import { createNativeViews } from "@/lib/extensionNativeViews";
  import { extensionCss } from "@/lib/extensionRuntime";
  export let extension: DesignExtension;
  const dispatch = createEventDispatcher<{ failure: void }>();
  let root: ShadowRoot | undefined;
  let views: ReturnType<typeof createNativeViews> | undefined;
  function mount(node: HTMLElement) {
    root = node.attachShadow({ mode: "open" });
    // Only the host can mount this editor. Its input never enters a generated Worker.
    views = createNativeViews(extension, undefined, () => dispatch("failure"), true);
    return { destroy() { views?.destroy(); views = undefined; root = undefined; } };
  }
  $: if (root && views) {
    try {
      const fragment = document.createDocumentFragment();
      const slot = document.createElement("main");
      slot.className = "design-editor-native"; slot.dataset.nativeView = "design";
      fragment.append(slot);
      views.prepare(fragment, extensionCss(extension.css), "/settings/design", $theme, []);
      root.replaceChildren(fragment);
      views.restoreFocus();
    } catch { dispatch("failure"); }
  }
</script>

<section class="design-editor-frame" aria-label="AIデザイン編集" use:mount />
<style>.design-editor-frame { height: 100%; min-height: 0; overflow: auto; contain: strict; isolation: isolate; background: rgb(var(--color-bg-primary)); color: rgb(var(--color-text-primary)); }</style>
