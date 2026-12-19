import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { get } from 'svelte/store';
import {
    ATTRIBUTES,
    FILTER_BY_ATTRIBUTE,
    normalizeSearchAttributes,
    searchAttributes,
} from './searchAttributes';
import type { CollectionElement } from '@/lib/types';
import { PlayStatus } from '@/lib/types';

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
    playStatus: PlayStatus.Unplayed,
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

describe('searchAttributes storage', () => {
    it('絞り込みのリセットはお気に入りを残して一度だけ更新する', () => {
        const { attributes, toggleEnable, clear } = searchAttributes();
        for (const key of [ATTRIBUTES.LIKE, ATTRIBUTES.PLAYING, ATTRIBUTES.NOT_NUKIGE, ATTRIBUTES.EXIST_PATH]) {
            toggleEnable(key);
        }
        const changed = vi.fn();
        const stop = attributes.subscribe(changed);
        changed.mockClear();
        clear(true);
        clear(true);
        expect(changed).toHaveBeenCalledOnce();
        expect(get(attributes).filter(a => a.enabled).map(a => a.key)).toEqual(['like']);
        expect(JSON.parse(localStorage.getItem('search-attributes')!)).toEqual(get(attributes));
        clear();
        expect(get(attributes).some(a => a.enabled)).toBe(false);
        stop();
    });

    beforeEach(() => {
        localStorage.clear();
    });

    afterEach(() => {
        localStorage.clear();
        vi.restoreAllMocks();
    });

    it('normalizes valid stored attributes into canonical order', () => {
        const stored = Object.values(ATTRIBUTES)
            .map((key) => ({ key, enabled: key === ATTRIBUTES.LIKE }))
            .reverse();

        const result = normalizeSearchAttributes(stored);

        expect(result.map((attribute) => attribute.key)).toEqual(Object.values(ATTRIBUTES));
        expect(result.find((attribute) => attribute.key === ATTRIBUTES.LIKE)?.enabled).toBe(true);
    });

    it('keeps both exclusive groups independent and persists the canonical order', () => {
        const { attributes, toggleEnable } = searchAttributes();
        const enabled = () => get(attributes).filter(attr => attr.enabled).map(attr => attr.key);
        toggleEnable("like");
        toggleEnable("unplayed");
        toggleEnable("nukige");
        toggleEnable("cleared");
        toggleEnable("not_nukige");
        expect(enabled()).toEqual(["cleared", "not_nukige", "like"]);
        toggleEnable("cleared");
        expect(enabled()).toEqual(["not_nukige", "like"]);
        expect(JSON.parse(localStorage.getItem("search-attributes")!)).toEqual(get(attributes));
    });

    it('resets malformed localStorage without throwing', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        localStorage.setItem('search-attributes', '{ invalid json');

        const { attributes } = searchAttributes();
        const value = get(attributes);

        expect(value).toEqual(
            Object.values(ATTRIBUTES).map((key) => ({ key, enabled: false })),
        );
        expect(JSON.parse(localStorage.getItem('search-attributes') ?? '[]')).toEqual(value);
        expect(warn).toHaveBeenCalled();
    });

    it('resets stored attributes with missing keys', () => {
        localStorage.setItem(
            'search-attributes',
            JSON.stringify([{ key: ATTRIBUTES.LIKE, enabled: true }]),
        );

        const { attributes } = searchAttributes();

        expect(get(attributes)).toEqual(
            Object.values(ATTRIBUTES).map((key) => ({ key, enabled: false })),
        );
    });
});

describe('FILTER_BY_ATTRIBUTE', () => {
    describe('nukige', () => {
        it('isNukigeがtrueの要素のみを返す', () => {
            const elements = [
                createMockElement({ id: 1, isNukige: true }),
                createMockElement({ id: 2, isNukige: false }),
                createMockElement({ id: 3, isNukige: true }),
            ];

            const result = FILTER_BY_ATTRIBUTE.nukige(elements);

            expect(result).toHaveLength(2);
            expect(result.map(e => e.id)).toEqual([1, 3]);
        });
    });

    describe('not_nukige', () => {
        it('isNukigeがfalseの要素のみを返す', () => {
            const elements = [
                createMockElement({ id: 1, isNukige: true }),
                createMockElement({ id: 2, isNukige: false }),
            ];

            const result = FILTER_BY_ATTRIBUTE.not_nukige(elements);

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe(2);
        });
    });

    describe('exist_path', () => {
        it('installAtがnullでない要素のみを返す', () => {
            const elements = [
                createMockElement({ id: 1, installAt: '2024-01-01' }),
                createMockElement({ id: 2, installAt: null }),
            ];

            const result = FILTER_BY_ATTRIBUTE.exist_path(elements);

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe(1);
        });
    });

    describe('like', () => {
        it('likeAtがnullでない要素のみを返す', () => {
            const elements = [
                createMockElement({ id: 1, likeAt: '2024-01-01' }),
                createMockElement({ id: 2, likeAt: null }),
            ];

            const result = FILTER_BY_ATTRIBUTE.like(elements);

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe(1);
        });
    });

    describe('playStatus', () => {
        it('unplayedはplayStatus=0の要素のみを返す', () => {
            const elements = [
                createMockElement({ id: 1, playStatus: PlayStatus.Unplayed }),
                createMockElement({ id: 2, playStatus: PlayStatus.Playing }),
                createMockElement({ id: 3, playStatus: PlayStatus.Cleared }),
            ];

            const result = FILTER_BY_ATTRIBUTE.unplayed(elements);

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe(1);
        });

        it('playingはplayStatus=1の要素のみを返す', () => {
            const elements = [
                createMockElement({ id: 1, playStatus: PlayStatus.Playing }),
                createMockElement({ id: 2, playStatus: PlayStatus.Cleared }),
            ];

            const result = FILTER_BY_ATTRIBUTE.playing(elements);

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe(1);
        });

        it('clearedはplayStatus=2の要素のみを返す', () => {
            const elements = [
                createMockElement({ id: 1, playStatus: PlayStatus.Cleared }),
                createMockElement({ id: 2, playStatus: PlayStatus.Unplayed }),
            ];

            const result = FILTER_BY_ATTRIBUTE.cleared(elements);

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe(1);
        });

        it('interruptedはplayStatus=3と旧棚上げのplayStatus=4を返す', () => {
            const elements = [
                createMockElement({ id: 1, playStatus: PlayStatus.Interrupted }),
                createMockElement({ id: 2, playStatus: PlayStatus.LegacyShelved }),
                createMockElement({ id: 3, playStatus: PlayStatus.Playing }),
            ];

            const result = FILTER_BY_ATTRIBUTE.interrupted(elements);

            expect(result).toHaveLength(2);
            expect(result.map((element) => element.id)).toEqual([1, 2]);
        });
    });

    describe('空配列', () => {
        it('空配列を渡すと空配列を返す', () => {
            expect(FILTER_BY_ATTRIBUTE.nukige([])).toEqual([]);
            expect(FILTER_BY_ATTRIBUTE.unplayed([])).toEqual([]);
            expect(FILTER_BY_ATTRIBUTE.like([])).toEqual([]);
        });
    });
});
