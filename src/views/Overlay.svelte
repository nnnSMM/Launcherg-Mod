<script lang="ts">
    import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
    import { commandResumePauseTracking } from "@/lib/command";


    const resume = async () => {
        await commandResumePauseTracking();
    };

</script>

<button type="button" class="pause-overlay" on:click={resume}>
    <span class="i-material-symbols-pause-rounded" aria-hidden="true"></span>
    <strong>一時停止中</strong>
    <span class="resume"><LibraryIcon name="play" size={18} filled />画面をクリックして再開</span>
</button>

<style>
    .pause-overlay {
        position: fixed;
        inset: 0;
        z-index: 9999;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        background: rgb(8 12 20 / 74%);
        font-family: inherit;
        color: white;
        gap: 12px;
        cursor: pointer;
        user-select: none;
    }
    strong { font-size: clamp(28px, 3vw, 56px); font-weight: 650; }
    span:first-child { font-size: 48px; color: #a7c6ff; }
    .resume {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 6px;
        padding: 12px 18px;
        background: #3369dc;
        color: white;
        border-radius: 8px;
        font-size: clamp(15px, 1.15vw, 22px);
        font-weight: 600;
    }
    .resume:hover { background: #2859c5; }
    button:focus-visible { outline: 3px solid #8ab4ff !important; outline-offset: -4px; }
    :global(html[data-theme="light"]) .pause-overlay {
        background: rgba(var(--color-bg-primary), .84);
        color: rgb(var(--color-text-primary));
    }
    :global(html[data-theme="light"]) .pause-overlay > span:first-child { color: rgb(var(--color-accent-primary-hover)); }
    :global(html[data-theme="light"]) .pause-overlay:focus-visible { outline-color: rgb(var(--color-accent-primary-hover)) !important; }
</style>
