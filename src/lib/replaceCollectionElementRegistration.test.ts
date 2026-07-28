import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(),
  deleteElement: vi.fn(),
  registerDetails: vi.fn(),
}));

vi.mock("@/lib/command", () => ({
  commandDeleteCollectionElement: mocks.deleteElement,
  commandUpsertCollectionElement: mocks.upsert,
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
  });

  it("keeps the old registration until the replacement and its details are saved", async () => {
    let resolveUpsert = () => {};
    let resolveDetails = () => {};
    mocks.upsert.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveUpsert = () => resolve(true);
        }),
    );
    mocks.registerDetails.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDetails = resolve;
        }),
    );
    mocks.deleteElement.mockResolvedValue(undefined);

    const operation = replaceCollectionElementRegistration(1, replacement);
    await vi.waitFor(() => expect(mocks.upsert).toHaveBeenCalledWith(replacement));
    expect(mocks.deleteElement).not.toHaveBeenCalled();

    resolveUpsert();
    await vi.waitFor(() => expect(mocks.registerDetails).toHaveBeenCalledOnce());
    expect(mocks.deleteElement).not.toHaveBeenCalled();

    resolveDetails();
    await operation;
    expect(mocks.deleteElement).toHaveBeenCalledWith(1);
  });

  it("does not delete the old registration when replacement setup fails", async () => {
    const error = new Error("thumbnail write failed");
    mocks.upsert.mockRejectedValue(error);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.registerDetails).not.toHaveBeenCalled();
    expect(mocks.deleteElement).not.toHaveBeenCalled();
  });

  it("keeps the old registration when replacement details fail", async () => {
    const error = new Error("detail database failure");
    mocks.upsert.mockResolvedValue(true);
    mocks.registerDetails.mockRejectedValue(error);
    mocks.deleteElement.mockResolvedValue(undefined);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.deleteElement).toHaveBeenCalledOnce();
    expect(mocks.deleteElement).toHaveBeenCalledWith(2);
  });

  it("does not delete anything when only the path for the same game changes", async () => {
    mocks.upsert.mockResolvedValue(false);
    mocks.registerDetails.mockResolvedValue(undefined);

    await replaceCollectionElementRegistration(2, replacement);

    expect(mocks.deleteElement).not.toHaveBeenCalled();
  });

  it("rolls back a newly created replacement when deleting the old game fails", async () => {
    const error = new Error("old game delete failed");
    mocks.upsert.mockResolvedValue(true);
    mocks.registerDetails.mockResolvedValue(undefined);
    mocks.deleteElement
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.deleteElement.mock.calls).toEqual([[1], [2]]);
  });

  it("does not delete a pre-existing replacement when setup fails", async () => {
    const error = new Error("detail database failure");
    mocks.upsert.mockResolvedValue(false);
    mocks.registerDetails.mockRejectedValue(error);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.deleteElement).not.toHaveBeenCalled();
  });

  it("surfaces both the original and compensating rollback failures", async () => {
    const setupError = new Error("detail database failure");
    const rollbackError = new Error("replacement cleanup failure");
    mocks.upsert.mockResolvedValue(true);
    mocks.registerDetails.mockRejectedValue(setupError);
    mocks.deleteElement.mockRejectedValue(rollbackError);

    const result = replaceCollectionElementRegistration(1, replacement);

    await expect(result).rejects.toMatchObject({
      errors: [setupError, rollbackError],
    });
    expect(mocks.deleteElement).toHaveBeenCalledWith(2);
  });
});
