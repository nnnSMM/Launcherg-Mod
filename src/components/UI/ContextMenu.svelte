<script lang="ts">
  import { createEventDispatcher, onMount, onDestroy, getContext, tick } from "svelte";
  import { nativePresentation, NATIVE_PRESENTATION_CONTEXT, type PresentationSource } from "@/lib/nativePresentation";
  const presentation = nativePresentation(getContext<PresentationSource>(NATIVE_PRESENTATION_CONTEXT));

  export let x: number;
  export let y: number;
  export let options: { label: string; onSelect: () => void }[];
  export let disableHover = false;

  const dispatch = createEventDispatcher();

  const closeMenu = () => dispatch("close");
  let menu: HTMLElement | null = null;
  let left = x;
  let top = y;
  let positioned = false;
  const positionMenu = async () => {
    await tick();
    if (!menu) return;
    left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8));
    top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8));
    positioned = true;
  };
  $: if (menu) { x; y; void positionMenu(); }

  // Client coordinates are relative to the window, including inside a native
  // screen part whose extension creates a different fixed-position container.
  const portalFromShadow = (node: HTMLElement) => {
    const styles = presentation(node);
    if (node.getRootNode() instanceof ShadowRoot) {
      document.body.appendChild(node);
      return { update:styles?.update, destroy() { styles?.destroy(); node.remove(); } };
    }
    return styles;
  };

  onMount(() => {
    window.addEventListener("click", closeMenu);
    window.addEventListener("contextmenu", closeMenu, { capture: true });
    window.addEventListener("resize", positionMenu);
  });

  onDestroy(() => {
    window.removeEventListener("click", closeMenu);
    window.removeEventListener("contextmenu", closeMenu, { capture: true });
    window.removeEventListener("resize", positionMenu);
  });
</script>

<div
  bind:this={menu}
  use:portalFromShadow
  role="menu"
  tabindex="-1"
  class="glass-menu-surface fixed z-50 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-auto rounded-md py-1"
  class:invisible={!positioned}
  style:left={`${left}px`}
  style:top={`${top}px`}
  on:click|stopPropagation
  on:contextmenu|stopPropagation
  on:keydown={(e) => {
    if (e.key === 'Escape') {
      closeMenu();
    }
  }}
>
  <ul>
    {#each options as option}
      <li>
        <button
          class="w-full text-left px-4 py-1.5 text-sm text-text-primary bg-transparent transition-colors {disableHover
            ? ''
            : 'hover:bg-accent-primary/16'}"
          on:click={() => {
            option.onSelect();
            closeMenu();
          }}
        >
          {option.label}
        </button>
      </li>
    {/each}
  </ul>
</div>
