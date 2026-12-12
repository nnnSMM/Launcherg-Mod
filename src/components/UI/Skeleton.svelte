<script lang="ts">
    export let width: string = "100%";
    export let height: string = "1rem";
    export let className: string = "";
</script>

<div class="skeleton rounded {className}" aria-hidden="true" style:width style:height />

<style>
    .skeleton {
        max-width: 100%;
        background: var(--skeleton-fill, rgba(var(--color-text-primary), .09));
    }
</style>
