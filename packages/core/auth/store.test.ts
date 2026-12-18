// @vitest-environment node
import { expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { EMPTY_USER } from "../api/schemas";
import { createAuthStore } from "./store";

it("tears down a rejected session once and waits for explicit retry", () => {
  const storage = { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() };
  const api = new ApiClient("http://localhost:8080");
  const onSessionExpired = vi.fn();
  const store = createAuthStore({ storage, api, onSessionExpired });
  api.setToken("old");
  store.getState().setUser({ ...EMPTY_USER, id: "owner" });
  store.getState().sessionExpired();
  store.getState().sessionExpired();
  expect(onSessionExpired).toHaveBeenCalledOnce();
  expect(storage.removeItem).toHaveBeenCalledWith("multica_token");
  expect(api.getToken()).toBeNull();
  expect(store.getState().status).toBe("unauthenticated");
  store.getState().retryAuthentication();
  store.getState().retryAuthentication();
  expect(store.getState().retryGeneration).toBe(1);
});
