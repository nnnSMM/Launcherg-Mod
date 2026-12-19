<script lang="ts">
    import { createEventDispatcher, tick } from "svelte";
    import type { CollectionElement } from "@/lib/types";
    import { normalizeSearch } from "@/lib/normalizeSearch";
    import LibraryIcon from "@/components/UI/LibraryIcon.svelte";

    export let games: CollectionElement[] = [];
    export let selectedGameId: number | null;
    export let selectedGameName: string;

    const dispatch = createEventDispatcher();
    let open = false;
    let searchQuery = "";
    let options: HTMLDivElement;
    let trigger: HTMLButtonElement;
    let search: HTMLInputElement;

    $: normalizedSearchQuery = normalizeSearch(searchQuery.trim());
    $: filteredGames = normalizedSearchQuery
        ? games.filter((g) =>
            normalizeSearch(g.gamename).includes(normalizedSearchQuery) ||
            normalizeSearch(g.gamenameRuby).includes(normalizedSearchQuery),
        )
        : games;

    const close = () => {
        open = false;
        searchQuery = "";
    };

    const toggle = async () => {
        if (open) return close();
        open = true;
        await tick();
        if (open) search.focus();
    };

    const select = (id: number | null) => {
        dispatch("select", id);
        close();
        trigger.focus({ preventScroll: true });
    };

    const handleKeydown = (event: KeyboardEvent) => {
        if (event.isComposing || !open) return;
        if (event.key === "Enter" && event.target === search && normalizedSearchQuery) {
            event.preventDefault();
            if (filteredGames.length) select(filteredGames[0].id);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const controls = [search, ...options.querySelectorAll<HTMLButtonElement>("button")];
            const index = controls.indexOf(document.activeElement as HTMLButtonElement);
            const step = event.key === "ArrowDown" ? 1 : -1;
            const destination = index === 0 && normalizedSearchQuery && step === 1 && filteredGames.length
                ? 2 : (index + step + controls.length) % controls.length;
            controls[destination].focus();
        } else if (event.key === "Escape") {
            event.preventDefault();
            close();
            trigger.focus({ preventScroll: true });
        }
    };

    function clickOutside(node: Node) {
        const handleClick = (event: MouseEvent) => {
            if (
                node &&
                !node.contains(event.target as Node) &&
                !event.defaultPrevented
            ) {
                close();
            }
        };

        document.addEventListener("click", handleClick, true);

        return {
            destroy() {
                document.removeEventListener("click", handleClick, true);
            },
        };
    }

</script>

<div class="screenshot-game-selector relative z-50" use:clickOutside
    role="presentation" on:keydown={handleKeydown}
    on:focusout={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close();
    }}
>
    <button
        bind:this={trigger}
        class="selector-trigger"
        aria-expanded={open}
        aria-label={"表示するゲームを選択、現在は" + selectedGameName}
        on:click|stopPropagation={toggle}
    >
        <span class="selector-icon"><LibraryIcon name="image" size={21} /></span>
        <span class="truncate" title={selectedGameName}>{selectedGameName}</span>
        <LibraryIcon name="down" size={17} />
    </button>

    {#if open}
        <div class="screenshot-game-menu">
            <label class="game-search">
                <LibraryIcon name="search" size={16} />
                <input
                    bind:this={search}
                    type="text"
                    placeholder="ゲームを検索…"
                    aria-label="ゲームを検索"
                    bind:value={searchQuery}
                />
            </label>
            <div bind:this={options} class="game-options">
                <button class="game-option" on:click={() => select(null)} aria-pressed={selectedGameId === null}>
                    <LibraryIcon name="library" size={16} />
                    <span>すべてのゲーム</span>
                    {#if selectedGameId === null}<LibraryIcon name="check" size={16} />{/if}
                </button>
                <div class="option-divider"></div>
                {#each filteredGames as game}
                    <button
                        class="game-option"
                        on:click={() => select(game.id)}
                        aria-pressed={selectedGameId === game.id}
                        title={game.gamename}
                    >
                        <span class="truncate">{game.gamename}</span>
                        {#if selectedGameId === game.id}<LibraryIcon name="check" size={16} />{/if}
                    </button>
                {:else}
                    <div class="no-matches" role="status">ゲームが見つかりません</div>
                {/each}
            </div>
        </div>
    {/if}
</div>

<style>
    .screenshot-game-selector { min-width: 0; width: max-content; }
    .selector-trigger, .game-option, .game-search {
        display: flex;
        align-items: center;
        gap: 9px;
        color: rgb(var(--color-text-primary));
    }
    .selector-trigger {
        max-width: 100%;
        padding: 4px 7px;
        background: transparent;
        border-radius: 8px;
        font-size: 20px;
        line-height: 28px;
        font-weight: 650;
    }
    .selector-icon { color: var(--highlight); }
    .selector-trigger > :global(svg) { color: rgb(var(--color-text-tertiary)); }
    .selector-trigger[aria-expanded="true"] > :global(svg) { transform: rotate(180deg); }
    .selector-trigger:hover, .selector-trigger[aria-expanded="true"], .game-option:hover {
        background: rgb(var(--color-bg-tertiary));
    }
    .screenshot-game-menu {
        display: flex;
        flex-direction: column;
        position: absolute;
        top: calc(100% + 6px);
        left: 0;
        width: min(350px, calc(100vw - 24px));
        max-height: min(480px, 100vh - 122px);
        padding: 8px;
        background: rgb(var(--color-bg-secondary));
        border-radius: 12px;
        border: 1px solid var(--color-border-primary);
        box-shadow: 0 10px 32px -6px #0815293d, 0 2px 5px #08152912;
    }
    .game-search {
        flex: none;
        padding: 0 10px;
        height: 36px;
        color: rgb(var(--color-text-tertiary));
        background: rgb(var(--color-bg-primary));
        border-radius: 7px;
        border: 1px solid var(--color-border-primary);
    }
    .game-search:focus-within { border-color: var(--highlight); box-shadow: 0 0 0 2px var(--selection); }
    .game-search input {
        width: 100%;
        min-width: 0;
        font-size: 13px;
        color: rgb(var(--color-text-primary));
        background: transparent;
        outline: none;
    }
    .game-options { margin-top: 8px; overflow-y: auto; overscroll-behavior: contain; }
    .game-option {
        background: transparent;
        width: 100%;
        text-align: left;
        font-size: 13px;
        min-height: 36px;
        padding: 6px 10px;
        border-radius: 6px;
    }
    .game-option span { flex: 1; }
    .game-option[aria-pressed="true"] { background: var(--selection); color: var(--highlight); font-weight: 600; }
    .game-option:focus-visible { outline: 2px solid var(--highlight); outline-offset: -2px; }
    .option-divider { height: 1px; margin: 5px 6px; background: var(--color-border-primary); }
    .no-matches { padding: 20px 8px; color: rgb(var(--color-text-tertiary)); font-size: 13px; text-align: center; }
    @media (max-width: 460px) { .screenshot-game-menu { width: calc(100vw - 18px); } }
    @media (max-width: 590px) { .selector-trigger { font-size: 17px; } }
</style>
