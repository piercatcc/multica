import { create } from "zustand";
import type { User, StorageAdapter } from "../types";
import type { ApiClient, SessionEndReason } from "../api/client";
import { setCurrentWorkspace } from "../platform/workspace-storage";

export interface AuthStoreOptions {
  api: ApiClient;
  storage: StorageAdapter;
  onSessionExpired?: () => void;
}

export type AuthStatus = "authenticating" | "authenticated" | "unauthenticated" | "recovering";

export interface AuthState {
  user: User | null;
  isLoading: boolean;
  status: AuthStatus;
  retryGeneration: number;
  retryAuthentication: () => void;
  sessionExpired: (reason?: SessionEndReason) => void;
  setUser: (user: User) => void;
  refreshMe: () => Promise<void>;
}

export function createAuthStore({ api, storage, onSessionExpired }: AuthStoreOptions) {
  return create<AuthState>((set, get) => ({
    user: null,
    isLoading: true,
    status: "authenticating",
    retryGeneration: 0,

    retryAuthentication: () => {
      if (get().isLoading) return;
      set((state) => ({
        isLoading: true,
        status: "authenticating",
        retryGeneration: state.retryGeneration + 1,
      }));
    },

    sessionExpired: () => {
      if (get().status === "unauthenticated") return;
      storage.removeItem("multica_token");
      api.setToken(null);
      setCurrentWorkspace(null, null);
      set({ user: null, isLoading: false, status: "unauthenticated" });
      onSessionExpired?.();
    },

    setUser: (user) => set({ user, isLoading: false, status: "authenticated" }),

    refreshMe: async () => {
      const user = await api.getMe();
      if (get().status === "authenticated") get().setUser(user);
    },
  }));
}
