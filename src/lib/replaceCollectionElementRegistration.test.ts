import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  finalize: vi.fn(),
  getStatus: vi.fn(),
  rollback: vi.fn(),
  registerDetails: vi.fn(),
}));

vi.mock("@/lib/command", () => ({
  commandPrepareCollectionElementReplacement: mocks.prepare,
  commandFinalizeCollectionElementReplacement: mocks.finalize,
  commandGetCollectionElementReplacementStatus: mocks.getStatus,
  commandRollbackCollectionElementReplacement: mocks.rollback,
}));

vi.mock("@/lib/registerCollectionElementDetails", () => ({
  registerCollectionElementDetails: mocks.registerDetails,
}));

import { replaceCollectionElementRegistration } from "./replaceCollectionElementRegistration";

const replacement = {
  exePath: "C:\\games\\new.exe",
  lnkPath: null,
  gameCache: {
    id: 2,
    gamename: "new game",
    thumbnailUrl: "https://example.invalid/new.png",
  },
};

describe("replaceCollectionElementRegistration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prepare.mockResolvedValue("replacement-operation");
    mocks.finalize.mockResolvedValue(true);
    mocks.getStatus.mockResolvedValue("pending");
    mocks.rollback.mockResolvedValue(true);
  });

  it("keeps the old registration until the replacement and its details are saved", async () => {
    let resolvePrepare = () => {};
    let resolveDetails = () => {};
    mocks.prepare.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolvePrepare = () => resolve("replacement-operation");
        }),
    );
    mocks.registerDetails.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDetails = resolve;
        }),
    );

    const operation = replaceCollectionElementRegistration(1, replacement);
    await vi.waitFor(() =>
      expect(mocks.prepare).toHaveBeenCalledWith(1, replacement),
    );
    expect(mocks.finalize).not.toHaveBeenCalled();

    resolvePrepare();
    await vi.waitFor(() => expect(mocks.registerDetails).toHaveBeenCalledOnce());
    expect(mocks.registerDetails).toHaveBeenCalledWith({
      operationId: "replacement-operation",
      targetId: 2,
    });
    expect(mocks.finalize).not.toHaveBeenCalled();

    resolveDetails();
    await operation;
    expect(mocks.finalize).toHaveBeenCalledWith("replacement-operation");
    expect(mocks.rollback).not.toHaveBeenCalled();
  });

  it("does not delete the old registration when replacement setup fails", async () => {
    const error = new Error("thumbnail write failed");
    mocks.prepare.mockRejectedValue(error);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.registerDetails).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.rollback).not.toHaveBeenCalled();
  });

  it("keeps the old registration when replacement details fail", async () => {
    const error = new Error("detail database failure");
    mocks.registerDetails.mockRejectedValue(error);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.rollback).toHaveBeenCalledWith("replacement-operation");
  });

  it("does not delete anything when only the path for the same game changes", async () => {
    mocks.registerDetails.mockResolvedValue(undefined);

    await replaceCollectionElementRegistration(2, replacement);

    expect(mocks.finalize).toHaveBeenCalledWith("replacement-operation");
    expect(mocks.rollback).not.toHaveBeenCalled();
  });

  it("rolls back a newly created replacement when deleting the old game fails", async () => {
    const error = new Error("old game delete failed");
    mocks.registerDetails.mockResolvedValue(undefined);
    mocks.finalize.mockRejectedValue(error);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.rollback).toHaveBeenCalledWith("replacement-operation");
  });

  it("treats a lost finalize response as success when the durable status is committed", async () => {
    mocks.registerDetails.mockResolvedValue(undefined);
    mocks.finalize.mockRejectedValue(new Error("IPC response lost"));
    mocks.getStatus.mockResolvedValue("committed");

    await expect(
      replaceCollectionElementRegistration(1, replacement),
    ).resolves.toBeUndefined();

    expect(mocks.getStatus).toHaveBeenCalledWith("replacement-operation");
    expect(mocks.rollback).not.toHaveBeenCalled();
  });

  it("does not delete a pre-existing replacement when setup fails", async () => {
    const error = new Error("detail database failure");
    mocks.registerDetails.mockRejectedValue(error);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.rollback).toHaveBeenCalledWith("replacement-operation");
  });

  it("surfaces both the original and compensating rollback failures", async () => {
    const setupError = new Error("detail database failure");
    const rollbackError = new Error("replacement cleanup failure");
    mocks.registerDetails.mockRejectedValue(setupError);
    mocks.rollback.mockRejectedValue(rollbackError);

    const result = replaceCollectionElementRegistration(1, replacement);

    await expect(result).rejects.toMatchObject({
      errors: [setupError, rollbackError],
    });
    expect(mocks.rollback).toHaveBeenCalledWith("replacement-operation");
  });
});
