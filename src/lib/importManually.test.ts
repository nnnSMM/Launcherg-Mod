import { describe, it, expect, vi } from 'vitest';
import { useImportManually } from './importManually';
import { scrapeAllGameCacheOnes } from './scrapeAllGame';
import { commandGetGameCacheById } from '@/lib/command';
import { showErrorToast } from '@/lib/toast';

vi.mock('@/lib/command', () => ({
    commandGetGameCacheById: vi.fn(),
}));

vi.mock('./scrapeAllGame', () => ({
    scrapeAllGameCacheOnes: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({
    showErrorToast: vi.fn(),
}));

describe('手動追加・ドロップ・登録変更の作品情報', () => {
    const { getNewCollectionElementByInputs } = useImportManually();
    const game = { id: 42, gamename: '作品', thumbnailUrl: 'https://example.com/42.jpg' };

    it.each(['EXE', 'lnk', 'URL'])('ネットワーク障害時は同じIDの画像情報で %s を登録できる', async (ext) => {
        vi.mocked(scrapeAllGameCacheOnes).mockResolvedValueOnce([]);
        vi.mocked(commandGetGameCacheById).mockResolvedValueOnce(game);
        const path = 'C:/Games/作品.' + ext;
        expect(await getNewCollectionElementByInputs('https://example.com/game.php?game=42', path))
            .toEqual({ gameCache: game, exePath: ext === 'EXE' ? path : null, lnkPath: ext === 'EXE' ? null : path });
        expect(commandGetGameCacheById).toHaveBeenCalledWith(42);
    });

    it('新しい画像情報を優先し、別のIDの情報は使わない', async () => {
        vi.mocked(scrapeAllGameCacheOnes).mockResolvedValueOnce([{ ...game, id: 43 }, game]);
        expect(await getNewCollectionElementByInputs('42', 'game.exe')).toMatchObject({ gameCache: game });
        vi.mocked(scrapeAllGameCacheOnes).mockRejectedValueOnce(new Error('offline'));
        vi.mocked(commandGetGameCacheById).mockResolvedValueOnce(null);
        expect(await getNewCollectionElementByInputs('42', 'game.exe')).toBeUndefined();
        expect(showErrorToast).toHaveBeenCalledOnce();
    });
});

const parseErogameScapeId = (input: string): number | undefined => {
    const idNumber = +input;
    if (!isNaN(idNumber) && input.trim() !== '') {
        return idNumber;
    }

    try {
        const url = new URL(input);
        const idString = url.searchParams.get('game');
        if (!idString) {
            return undefined;
        }
        const idNum = +idString;
        if (isNaN(idNum)) {
            return undefined;
        }
        return idNum;
    } catch (e) {
        return undefined;
    }
};

describe('parseErogameScapeId', () => {
    describe('数値入力', () => {
        it('数値文字列をそのまま数値に変換する', () => {
            expect(parseErogameScapeId('12345')).toBe(12345);
            expect(parseErogameScapeId('1')).toBe(1);
            expect(parseErogameScapeId('99999')).toBe(99999);
        });
    });

    describe('URL入力', () => {
        it('ErogameScapeのURLからゲームIDを抽出する', () => {
            const url = 'https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=12345';
            expect(parseErogameScapeId(url)).toBe(12345);
        });

        it('gameパラメータがないURLはundefinedを返す', () => {
            const url = 'https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/brand.php?brand=100';
            expect(parseErogameScapeId(url)).toBeUndefined();
        });
    });

    describe('無効な入力', () => {
        it('空文字はundefinedを返す', () => {
            expect(parseErogameScapeId('')).toBeUndefined();
        });

        it('無効な形式はundefinedを返す', () => {
            expect(parseErogameScapeId('abc')).toBeUndefined();
            expect(parseErogameScapeId('not-a-url-or-number')).toBeUndefined();
        });
    });
});
