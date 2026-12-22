import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tokens = vi.hoisted(() => ({
  current: null as { accessToken: string; refreshToken: string } | null,
}));
vi.mock("../auth/tokens", () => ({
  readTokens: () => tokens.current,
  clearTokens: () => {
    tokens.current = null;
  },
}));
const refreshTokens = vi.hoisted(() => vi.fn());
vi.mock("../auth/oauth", () => ({ refreshTokens }));

import { AuthError, apiFetch } from "./http";

const fetchMock = vi.fn();
const reply = (status: number) => new Response(null, { status });
const sentToken = (call: number) =>
  fetchMock.mock.calls[call]?.[1].headers.Authorization;

beforeEach(() => {
  tokens.current = { accessToken: "old", refreshToken: "r" };
  refreshTokens.mockReset().mockImplementation(async () => {
    tokens.current = { accessToken: "new", refreshToken: "r2" };
  });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("apiFetch", () => {
  it("sends the token along with the caller's options", async () => {
    fetchMock.mockResolvedValueOnce(reply(200));
    await apiFetch("/x", { method: "PUT", headers: { "X-A": "1" } });
    expect(fetchMock).toHaveBeenCalledWith("/x", {
      method: "PUT",
      headers: { "X-A": "1", Authorization: "Bearer old" },
    });
  });

  it("refreshes once and retries after a 401", async () => {
    fetchMock.mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(200));
    expect((await apiFetch("/x")).status).toBe(200);
    expect(refreshTokens).toHaveBeenCalledExactlyOnceWith("r");
    expect(sentToken(1)).toBe("Bearer new");
  });

  it("signs out when the retry is rejected too", async () => {
    fetchMock.mockImplementation(async () => reply(401));
    await expect(apiFetch("/x")).rejects.toBeInstanceOf(AuthError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tokens.current).toBeNull();
  });

  it("signs out when the refresh fails", async () => {
    fetchMock.mockResolvedValueOnce(reply(401));
    refreshTokens.mockRejectedValueOnce(new Error("revoked"));
    await expect(apiFetch("/x")).rejects.toBeInstanceOf(AuthError);
    expect(tokens.current).toBeNull();
  });

  it("does not try to refresh a guest session", async () => {
    tokens.current = { accessToken: "guest", refreshToken: "" };
    fetchMock.mockResolvedValueOnce(reply(401));
    await expect(apiFetch("/x")).rejects.toThrow("guest session expired");
    expect(refreshTokens).not.toHaveBeenCalled();
  });

  it("rejects without a request when signed out", async () => {
    tokens.current = null;
    await expect(apiFetch("/x")).rejects.toBeInstanceOf(AuthError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
