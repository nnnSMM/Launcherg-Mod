<script lang="ts">
    import { commandResumePauseTracking } from "@/lib/command";


    const resume = async () => {
        await commandResumePauseTracking();
    };

</script>

<button type="button" class="pause-overlay" on:click={resume}>
    <span class="i-material-symbols-pause-rounded" aria-hidden="true"></span>
    <strong>一時停止中</strong>
    <span>画面をクリックして再開</span>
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
        backdrop-filter: blur(6px);
        color: white;
        gap: 12px;
        cursor: pointer;
        user-select: none;
    }
    strong { font-size: clamp(28px, 3vw, 56px); font-weight: 650; }
    span:first-child { font-size: 48px; color: #a7c6ff; }
    span:last-child { font-size: clamp(16px, 1.25vw, 24px); color: #d8dfed; }
    button:focus-visible { outline: 3px solid #8ab4ff !important; outline-offset: -4px; }
</style>
