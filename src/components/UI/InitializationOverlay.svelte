<script lang="ts">
  import { systemStatus } from "@/store/systemStatus";
  $: ({ isInitializing, title, message } = $systemStatus);
</script>

{#if isInitializing}
  <aside role="status" aria-live="polite" class="fixed bottom-3 right-3 z-50 max-w-sm rounded-lg border border-border-primary bg-bg-secondary/95 px-4 py-3 shadow-lg pointer-events-none">
    <div class="flex items-center gap-2"><span class="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-border-primary border-t-accent-accent" /><strong class="text-body2 font-medium text-text-primary">{title || "処理中です"}</strong></div>
    <p class="mt-1 text-caption text-text-secondary">{message || "しばらくお待ちください..."}</p>
  </aside>
{/if}
