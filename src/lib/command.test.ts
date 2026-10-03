import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
    invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

import {
    MODULES_STATE_MAX_RETRIES,
    commandGetAllCollectionElementDailyPlayTimes,
    commandGetAllGameCacheLastUpdated,
    commandGetAppSetting,
    commandGetCollectionElementDailyPlayTimes,
    commandDeleteScreenshots,
    commandPlayGame,
    commandResumePauseTracking,
    commandSendRightClickForTrackingGame,
} from './command';

describe('command.ts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.resetAllMocks();
    });

    describe('commandGetAppSetting', () => {
        it('invokeの結果をそのまま返す', async () => {
            (invoke as ReturnType<typeof vi.fn>).mockResolvedValue('dark');

            const result = await commandGetAppSetting('theme');

            expect(result).toBe('dark');
        });

        it('invokeが正しい引数で呼ばれることを検証', async () => {
            (invoke as ReturnType<typeof vi.fn>).mockResolvedValue(null);

            await commandGetAppSetting('language');

            expect(invoke).toHaveBeenCalledWith('get_app_setting', { key: 'language' });
            expect(invoke).toHaveBeenCalledTimes(1);
        });
    });

    describe('commandResumePauseTracking', () => {
        it('uses the idempotent resume command', async () => {
            (invoke as ReturnType<typeof vi.fn>).mockResolvedValue(false);

            await expect(commandResumePauseTracking()).resolves.toBe(false);

            expect(invoke).toHaveBeenCalledWith('resume_pause_tracking');
        });
    });

    describe('commandSendRightClickForTrackingGame', () => {
        it('binds input and restoration to the requested game and original process', async () => {
            vi.mocked(invoke).mockResolvedValue(100);
            await expect(commandSendRightClickForTrackingGame(42)).resolves.toBe(100);
            expect(invoke).toHaveBeenLastCalledWith('send_right_click_for_tracking_game', {
                gameId: 42, expectedProcessId: undefined,
            });
            await commandSendRightClickForTrackingGame(42, 100);
            expect(invoke).toHaveBeenLastCalledWith('send_right_click_for_tracking_game', {
                gameId: 42, expectedProcessId: 100,
            });
        });
    });

    describe('commandGetAllGameCacheLastUpdated', () => {
        it('invokeの結果を変換して返す', async () => {
            const mockDate = '2024-06-15T12:00:00Z';
            (invoke as ReturnType<typeof vi.fn>).mockResolvedValue([123, mockDate]);

            const result = await commandGetAllGameCacheLastUpdated();

            expect(result?.id).toBe(123);
            expect(result?.date).toBeInstanceOf(Date);
            expect(result?.date.getTime()).toBe(new Date(mockDate).getTime());
        });

        it('空キャッシュをnullのまま返す', async () => {
            (invoke as ReturnType<typeof vi.fn>).mockResolvedValue(null);

            await expect(commandGetAllGameCacheLastUpdated()).resolves.toBeNull();
        });
    });

    describe('エラーハンドリング', () => {
        it('invokeがエラーを投げた場合、そのエラーが伝播する', async () => {
            (invoke as ReturnType<typeof vi.fn>).mockRejectedValue(
                new Error('Network error')
            );

            await expect(commandGetAppSetting('test')).rejects.toThrow('Network error');
            expect(invoke).toHaveBeenCalledTimes(1);
        });

        it('modules stateの起動時競合だけを再試行する', async () => {
            vi.useFakeTimers();
            const stateError =
                'state not managed for field `modules` on command `get_app_setting`. You must call `.manage()` before using this command';
            (invoke as ReturnType<typeof vi.fn>)
                .mockRejectedValueOnce(stateError)
                .mockResolvedValue('dark');

            const result = commandGetAppSetting('theme');
            await vi.runAllTimersAsync();

            await expect(result).resolves.toBe('dark');
            expect(invoke).toHaveBeenCalledTimes(2);
        });

        it('modules stateが準備されない場合は有限回で元のエラーを返す', async () => {
            vi.useFakeTimers();
            const stateError =
                'state not managed for field `modules` on command `get_app_setting`. You must call `.manage()` before using this command';
            (invoke as ReturnType<typeof vi.fn>).mockRejectedValue(stateError);

            const result = commandGetAppSetting('theme');
            const rejection = expect(result).rejects.toBe(stateError);
            await vi.runAllTimersAsync();

            await rejection;
            expect(invoke).toHaveBeenCalledTimes(MODULES_STATE_MAX_RETRIES + 1);
        });
    });

    describe('commandGetCollectionElementDailyPlayTimes', () => {
        it('日別プレイ時間取得コマンドを正しい引数で呼ぶ', async () => {
            const rows = [
                {
                    collectionElementId: 10,
                    playDate: '2026-05-30',
                    playTimeSeconds: 3600,
                },
            ];
            (invoke as ReturnType<typeof vi.fn>).mockResolvedValue(rows);

            const result = await commandGetCollectionElementDailyPlayTimes(10);

            expect(result).toEqual(rows);
            expect(invoke).toHaveBeenCalledWith(
                'get_collection_element_daily_play_times',
                { collectionElementId: 10 },
            );
        });

        it('全要素の日別プレイ時間を1回のコマンドで取得する', async () => {
            const rows = [
                {
                    collectionElementId: 10,
                    playDate: '2026-05-30',
                    playTimeSeconds: 3600,
                },
                {
                    collectionElementId: 11,
                    playDate: '2026-05-31',
                    playTimeSeconds: 1800,
                },
            ];
            (invoke as ReturnType<typeof vi.fn>).mockResolvedValue(rows);

            const result = await commandGetAllCollectionElementDailyPlayTimes();

            expect(result).toEqual(rows);
            expect(invoke).toHaveBeenCalledOnce();
            expect(invoke).toHaveBeenCalledWith(
                'get_all_collection_element_daily_play_times',
                {},
            );
        });
    });

    describe('commandPlayGame', () => {
        it('引数によって異なる結果を返す', async () => {
            (invoke as ReturnType<typeof vi.fn>).mockImplementation(
                (cmd: string, args: { elementId: number }) => {
                    if (args.elementId === 1) {
                        return Promise.resolve(12345);
                    }
                    return Promise.resolve(null);
                }
            );

            expect(await commandPlayGame(1, false)).toBe(12345);
            expect(await commandPlayGame(999, false)).toBeNull();
        });
    });

    describe('commandDeleteScreenshots', () => {
        it('選択IDを1回のIPCにまとめる', async () => {
            (invoke as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

            await commandDeleteScreenshots([3, 4, 5]);

            expect(invoke).toHaveBeenCalledOnce();
            expect(invoke).toHaveBeenCalledWith('delete_screenshots', {
                screenshotIds: [3, 4, 5],
            });
        });
    });
});
