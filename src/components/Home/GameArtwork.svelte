<script lang="ts">
  import { sharpCover } from "@/lib/sharpCover";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import type { CollectionElement } from "@/lib/types";
  export let game: CollectionElement;

  let failed = "";
  $: image = game.thumbnail ? convertFileSrc(game.thumbnail) : "";
  $: src = /^(blob:|data:)/.test(image) || !image ? image : image + "?v=" + game.updatedAt;
</script>

{#if src && failed !== src}
  <img use:sharpCover={game} {src} alt="" loading="lazy" decoding="async" on:error={() => failed = src} />
{:else}
  <span class="fallback" aria-hidden="true">{Array.from(game.gamename.trim())[0] || "–"}</span>
{/if}

<style>
  img, .fallback { display: block; width: 100%; height: 100%; object-fit: cover; }
  .fallback { display: grid; place-items: center; font-size: 1.5rem; font-weight: 700; color: rgb(var(--color-text-tertiary)); background: rgb(var(--color-bg-tertiary)); }
</style>
