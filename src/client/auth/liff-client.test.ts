import liff from "@line/liff";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLiffClient } from "./liff-client";

// The real wrapper around the SDK, with the SDK replaced.
vi.mock("@line/liff", () => ({
  default: {
    init: vi.fn(),
    isLoggedIn: vi.fn(),
    isApiAvailable: vi.fn(),
    shareTargetPicker: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    getIDToken: vi.fn(),
    getFriendship: vi.fn(),
  },
}));
const sdk = vi.mocked(liff, true);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("canShare", () => {
  it("is true inside LINE, logged in, with the picker available", () => {
    sdk.isLoggedIn.mockReturnValue(true);
    sdk.isApiAvailable.mockReturnValue(true);
    expect(createLiffClient().canShare()).toBe(true);
    expect(sdk.isApiAvailable).toHaveBeenCalledWith("shareTargetPicker");
  });

  it("is false when the picker is not available (an ordinary browser, or switched off)", () => {
    sdk.isLoggedIn.mockReturnValue(true);
    sdk.isApiAvailable.mockReturnValue(false);
    expect(createLiffClient().canShare()).toBe(false);
  });

  it("is false when not logged in, without asking about the API", () => {
    sdk.isLoggedIn.mockReturnValue(false);
    expect(createLiffClient().canShare()).toBe(false);
    expect(sdk.isApiAvailable).not.toHaveBeenCalled();
  });

  it("is false, not an error, if the SDK throws (for example before init)", () => {
    sdk.isLoggedIn.mockImplementation(() => {
      throw new Error("LIFF has not been initialized");
    });
    expect(createLiffClient().canShare()).toBe(false);
  });
});

describe("share", () => {
  it("sends the text as one text message", async () => {
    sdk.shareTargetPicker.mockResolvedValue({ status: "success" });
    await createLiffClient().share("こんにちは https://example");
    expect(sdk.shareTargetPicker).toHaveBeenCalledWith([
      { type: "text", text: "こんにちは https://example" },
    ]);
  });

  it("is 'sent' when LINE says success", async () => {
    sdk.shareTargetPicker.mockResolvedValue({ status: "success" });
    expect(await createLiffClient().share("x")).toBe("sent");
  });

  it("is 'cancelled' when the picker was closed without sending (it resolves with nothing)", async () => {
    sdk.shareTargetPicker.mockResolvedValue(undefined);
    expect(await createLiffClient().share("x")).toBe("cancelled");
  });

  it("is 'cancelled' for any answer that is not success", async () => {
    sdk.shareTargetPicker.mockResolvedValue({ status: "something-else" } as never);
    expect(await createLiffClient().share("x")).toBe("cancelled");
  });

  it("lets a failure through, for the screen to explain", async () => {
    sdk.shareTargetPicker.mockRejectedValue(new Error("UNAUTHORIZED"));
    await expect(createLiffClient().share("x")).rejects.toThrow("UNAUTHORIZED");
  });
});

describe("init", () => {
  it("starts LIFF once however many times it is asked (React runs effects twice in development)", async () => {
    sdk.init.mockResolvedValue(undefined);
    const client = createLiffClient();
    await Promise.all([client.init("id"), client.init("id")]);
    await client.init("id");
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init).toHaveBeenCalledWith({ liffId: "id" });
  });
});
