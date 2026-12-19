import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { toRomaji } from "wanakana";
import { collectionElementsToOptions, useFilter, type Option } from './filter';
import type { CollectionElement } from './types';
import { derived, get, writable, type Writable } from 'svelte/store';

// wanakanaのモック
vi.mock('wanakana', () => ({
    toHiragana: (s: string) => `hiragana(${s})`,
    toRomaji: vi.fn((s: string) => `romaji(${s})`),
}));

describe('collectionElementsToOptions', () => {
    const createMockElement = (overrides: Partial<CollectionElement> = {}): CollectionElement => ({
        id: 1,
        gamename: 'テストゲーム',
        gamenameRuby: 'てすとげーむ',
        brandname: 'テストブランド',
        brandnameRuby: 'てすとぶらんど',
        sellday: '2024-01-01',
        isNukige: false,
        installAt: null,
        firstPlayAt: null,
        lastPlayAt: null,
        likeAt: null,
        playStatus: 0,
        totalPlayTimeSeconds: 0,
        registeredAt: '2024-01-01',
        exePath: '',
        lnkPath: '',
        icon: '',
        thumbnail: '',
        thumbnailWidth: null,
        thumbnailHeight: null,
        updatedAt: '2024-01-01',
        ...overrides,
    });

    it('一覧の準備では変換せず、同じ読みを検索で再利用する', () => {
        vi.mocked(toRomaji).mockClear();
        const game = createMockElement({ gamenameRuby: "るび", brandnameRuby: "るび" });
        const options = collectionElementsToOptions([game, { ...game, id: 2 }]);
        expect(toRomaji).not.toHaveBeenCalled();
        for (const option of options) expect(option.otherLabels).toContain("romaji(るび)");
        expect(toRomaji).toHaveBeenCalledTimes(1);
    });

    it('空配列は空配列を返す', () => {
        const result = collectionElementsToOptions([]);
        expect(result).toEqual([]);
    });

    it('共有キャッシュが入れ替わっても同じ候補の読みは再変換せず、呼び出し側の変更を持ち越さない', () => {
        const game = createMockElement();
        const options = collectionElementsToOptions(Array.from({ length: 8200 }, (_, id) =>
            ({ ...game, id, gamenameRuby: "タイトル" + id })));
        const first = options[0].otherLabels;
        first.pop();
        for (const option of options) void option.otherLabels;
        vi.mocked(toRomaji).mockClear();
        expect(options[0].otherLabels).toHaveLength(7);
        expect(toRomaji).not.toHaveBeenCalled();
    });

    it('要素をOption形式に変換する', () => {
        const elements = [createMockElement({ id: 1, gamename: 'Game1' })];
        const result = collectionElementsToOptions(elements);

        expect(result).toHaveLength(1);
        expect(result[0].label).toBe('Game1');
        expect(result[0].value).toBe(1);
    });

    it('otherLabelsにルビ変換とブランド名を含む', () => {
        const elements = [createMockElement({
            gamenameRuby: 'gameruby',
            brandname: 'BrandName',
            brandnameRuby: 'brandruby',
        })];
        const result = collectionElementsToOptions(elements);

        expect(result[0].otherLabels).toContain('gameruby');
        expect(result[0].otherLabels).toContain('hiragana(gameruby)');
        expect(result[0].otherLabels).toContain('romaji(gameruby)');
        expect(result[0].otherLabels).toContain('BrandName');
        expect(result[0].otherLabels).toContain('brandruby');
        expect(result[0].otherLabels).toContain('hiragana(brandruby)');
        expect(result[0].otherLabels).toContain('romaji(brandruby)');
    });

    it('複数要素を正しく変換する', () => {
        const elements = [
            createMockElement({ id: 1, gamename: 'Game1' }),
            createMockElement({ id: 2, gamename: 'Game2' }),
            createMockElement({ id: 3, gamename: 'Game3' }),
        ];
        const result = collectionElementsToOptions(elements);

        expect(result).toHaveLength(3);
        expect(result.map(o => o.value)).toEqual([1, 2, 3]);
    });
});

describe('useFilter', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("購読時と候補更新時に一覧を一度だけ構築し、遅延タイマーでも重複通知しない", () => {
        const source = writable([{ label: "A", value: 1 }]);
        const build = vi.fn((items: Option<number>[]) => items);
        const options = derived(source, build);
        const query = writable("a");
        const { filtered } = useFilter(query, options, () => get(options));
        const notify = vi.fn();
        const unsubscribe = filtered.subscribe(notify);
        vi.runAllTimers();
        expect(build).toHaveBeenCalledOnce();
        expect(notify).toHaveBeenCalledOnce();
        query.set("b");
        source.set([{ label: "B", value: 2 }]);
        vi.runAllTimers();
        expect(build).toHaveBeenCalledTimes(2);
        expect(notify).toHaveBeenCalledTimes(2);
        expect(get(filtered).map(row => row.value)).toEqual([2]);
        unsubscribe();
    });

    it("通常のかな検索はローマ字変換を行わず、必要な検索で変換する", () => {
        vi.mocked(toRomaji).mockClear();
        const source = collectionElementsToOptions([
            { id: 1, gamename: "作品", gamenameRuby: "サクヒン", brandname: "会社", brandnameRuby: "カイシャ" },
        ] as CollectionElement[]);
        const query = writable("さくひん");
        const { filtered } = useFilter(query, writable(source), () => source, 0);
        const stop = filtered.subscribe(() => {});
        expect(get(filtered)).toHaveLength(1);
        query.set("ほか");
        expect(get(filtered)).toHaveLength(0);
        expect(toRomaji).not.toHaveBeenCalled();
        query.set("romaji");
        expect(get(filtered)).toHaveLength(1);
        expect(toRomaji).toHaveBeenCalledTimes(2);
        stop();
    });

    it("アイドル時間の分だけ検索の準備を進め、候補更新・購読終了時に残りを破棄する", () => {
        const callbacks = new Map<number, IdleRequestCallback>();
        let id = 0;
        vi.stubGlobal("requestIdleCallback", (fn: IdleRequestCallback) => {
            callbacks.set(++id, fn);
            return id;
        });
        vi.stubGlobal("cancelIdleCallback", (task: number) => callbacks.delete(task));
        const first = vi.fn();
        const second = vi.fn();
        const options = writable([
            { label: "A", value: 1, prepareSearch: first },
            { label: "B", value: 2, prepareSearch: second },
        ]);
        const { filtered } = useFilter(writable(""), options, () => get(options));
        const stop = filtered.subscribe(() => {});
        expect(first).not.toHaveBeenCalled();
        const run = callbacks.get(1)!;
        callbacks.delete(1);
        run({ didTimeout: false, timeRemaining: vi.fn().mockReturnValueOnce(5).mockReturnValue(0) });
        expect(first).toHaveBeenCalledOnce();
        expect(second).not.toHaveBeenCalled();
        expect(callbacks.has(2)).toBe(true);
        options.set([{ label: "C", value: 3, prepareSearch: vi.fn() }]);
        expect([...callbacks.keys()]).toEqual([3]);
        stop();
        expect(callbacks.size).toBe(0);
    });

    it('options更新時にquery購読を増やさず、最新候補で絞り込む', () => {
        let querySubscribeCount = 0;
        let queryUnsubscribeCount = 0;
        let latestQuery = "";
        let querySubscriber: (value: string) => void = () => {};
        const queryStore = {
            subscribe(run: (value: string) => void) {
                querySubscribeCount += 1;
                querySubscriber = run;
                run(latestQuery);
                return () => {
                    queryUnsubscribeCount += 1;
                };
            },
            set(value: string) {
                latestQuery = value;
                querySubscriber(value);
            },
            update(updater: (value: string) => string) {
                latestQuery = updater(latestQuery);
                querySubscriber(latestQuery);
            },
        } as Writable<string>;

        let options: Option<number>[] = [
            { label: 'Alpha', value: 1 },
            { label: 'Beta', value: 2 },
        ];
        const optionsStore = writable(options);
        const { filtered } = useFilter(queryStore, optionsStore, () => options);
        const unsubscribe = filtered.subscribe(() => {});

        expect(querySubscribeCount).toBe(1);

        queryStore.set('alp');
        vi.advanceTimersByTime(200);
        expect(get(filtered).map((option) => option.value)).toEqual([1]);

        options = [
            { label: 'Alpha', value: 1 },
            { label: 'Alpine', value: 3 },
            { label: 'Beta', value: 2 },
        ];
        optionsStore.set(options);

        expect(querySubscribeCount).toBe(1);
        expect(get(filtered).map((option) => option.value)).toEqual([1, 3]);

        unsubscribe();
        expect(queryUnsubscribeCount).toBe(1);
    });
});

it("待ち時間がゼロなら、入力直後のキー操作でも新しい検索結果を参照できる", () => {
    const query = writable("");
    const options = writable([{ label: "作品A", value: 1 }, { label: "作品B", value: 2 }]);
    const { filtered } = useFilter(query, options, () => get(options), 0);
    const unsubscribe = filtered.subscribe(() => {});
    query.set("B");
    expect(get(filtered).map(option => option.value)).toEqual([2]);
    query.set("");
    expect(get(filtered)).toHaveLength(2);
    unsubscribe();
});
