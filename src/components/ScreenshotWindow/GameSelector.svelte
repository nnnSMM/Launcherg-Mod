<script lang="ts">
    import { createEventDispatcher, tick } from "svelte";
    import type { CollectionElement } from "@/lib/types";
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

    $: normalizedSearchQuery = searchQuery.trim().toLowerCase();
    $: filteredGames = normalizedSearchQuery
        ? games.filter((g) =>
            g.gamename.toLowerCase().includes(normalizedSearchQuery),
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
        <span class="truncate" title={selectedGameName}>{selectedGameName}</span>
        <LibraryIcon name="down" size={20} />
    </button>

    {#if open}
        <div
            class="screenshot-game-menu absolute top-full left-0 mt-1 rounded-lg overflow-hidden flex flex-col"
            style="background-color: rgb(var(--color-bg-secondary)); border-color: var(--color-border-primary);"
        >
            <div
                class="p-2 border-b sticky top-0 z-10"
                style="background-color: rgb(var(--color-bg-secondary)); border-color: var(--color-border-primary);"
            >
                <input
                    bind:this={search}
                    type="text"
                    placeholder="ゲームを検索…"
                    aria-label="ゲームを検索"
                    bind:value={searchQuery}
                    class="w-full rounded px-3 py-1.5 text-sm focus:outline-none transition-colors border"
                    style="background-color: rgb(var(--color-bg-primary)); border-color: var(--color-border-primary); color: rgb(var(--color-text-primary));"
                />
            </div>

            <div bind:this={options} class="overflow-y-auto flex-1 p-1">
                <button
                    class="game-option w-full text-left px-3 py-2 rounded text-sm transition-colors flex items-center mb-1 {selectedGameId === null
                        ? 'game-option-selected'
                        : ''}"
                    on:click={() => select(null)}
                    aria-pressed={selectedGameId === null}
                >
                    <span class="i-material-symbols-apps mr-2" />
                    すべてのゲーム
                </button>

                {#if filteredGames.length === 0}
                    <div
                        class="p-4 text-center text-sm"
                        style="color: rgb(var(--color-text-tertiary));"
                    >
                        ゲームが見つかりません
                    </div>
                {/if}

                {#each filteredGames as game}
                    <button
                        class="game-option w-full text-left px-3 py-2 rounded text-sm transition-colors truncate {selectedGameId === game.id
                            ? 'game-option-selected'
                            : ''}"
                        on:click={() => select(game.id)}
                        aria-pressed={selectedGameId === game.id}
                        title={game.gamename}
                    >
                        {game.gamename}
                    </button>
                {/each}
            </div>
        </div>
    {/if}
</div>

<style>
    .screenshot-game-selector { min-width: 0; width: max-content; }
    .selector-trigger {
        display: flex;
        align-items: center;
        gap: 6px;
        max-width: 100%;
        width: max-content;
        padding: 4px 6px;
        background: transparent;
        color: rgb(var(--color-text-primary));
        border-radius: 7px;
        border: 0;
        font-size: 20px;
        line-height: 28px;
        font-weight: 650;
    }
    .selector-trigger:hover, .selector-trigger[aria-expanded="true"] {
        background: rgb(var(--color-bg-tertiary));
    }
    .selector-trigger :global(svg) { color: rgb(var(--color-text-secondary)); }
    .screenshot-game-menu {
        width: min(340px, calc(100vw - 40px));
        max-height: min(480px, 100vh - 116px);
        border: 1px solid var(--color-border-primary);
        box-shadow: 0 8px 28px #08152924, 0 1px 4px #08152912;
    }
    .screenshot-game-menu input { border-radius: 7px; }
    .screenshot-game-menu input:focus { outline: 2px solid var(--highlight); outline-offset: -2px; }
    @media (max-width: 540px) { .selector-trigger { font-size: 16px; } }
    .game-option {
        border-radius: 6px;
        background-color: transparent;
        color: rgb(var(--color-text-primary));
    }

    .game-option:hover {
        background-color: rgb(var(--color-bg-tertiary));
    }

    .game-option-selected {
        background-color: var(--selection);
        color: var(--highlight);
        font-weight: bold;
    }
</style>
