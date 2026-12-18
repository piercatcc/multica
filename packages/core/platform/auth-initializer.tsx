"use client";

import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getApi } from "../api";
import {
  ApiError,
  isAccessNotAllowedError,
} from "../api/client";
import { useAuthStore } from "../auth";
import { configStore } from "../config";
import { normalizeCommandURL } from "../runtimes/commands";
import { workspaceListOptions } from "../workspace/queries";
import { createLogger } from "../logger";
import { clearClientSessionData } from "./session-cleanup";
import { defaultStorage } from "./storage";
import type { StorageAdapter } from "../types/storage";

const logger = createLogger("auth");
const RECOVERY_RETRY_DELAYS_MS = [
  1_000,
  2_000,
  4_000,
  8_000,
  16_000,
  30_000,
] as const;

export function AuthInitializer({
  children,
  onLogin,
  desktopLogin,
  storage = defaultStorage,
  cookieAuth,
}: {
  children: ReactNode;
  onLogin?: () => void;
  desktopLogin?: () => Promise<unknown>;
  storage?: StorageAdapter;
  cookieAuth?: boolean;
}) {
  const qc = useQueryClient();
  const retryGeneration = useAuthStore((state) => state.retryGeneration);
  const configLoadedRef = useRef(false);
  const configRequestRef = useRef<Promise<boolean> | null>(null);

  const loadConfig = useCallback((): Promise<boolean> => {
    if (configLoadedRef.current) return Promise.resolve(true);
    if (configRequestRef.current) return configRequestRef.current;

    configStore.getState().setConfigStatus("loading");
    configStore.getState().setDaemonConfigStatus("loading");
    const request = getApi()
      .getConfig()
      .then((cfg) => {
        configStore.getState().setAttachmentPublicUrl(cfg.attachment_public_url);
        if (cfg.cdn_domain) {
          configStore.getState().setCdnConfig({
            cdnDomain: cfg.cdn_domain,
            // Old servers omit this — false keeps the previous behavior.
            cdnSigned: cfg.cdn_signed === true,
          });
        }
        configStore.getState().setAuthConfig({
          // Explicit self-host opt-in; absent/false keeps CLI callbacks loopback-only.
          allowPrivateCliCallback: cfg.allow_private_cli_callback === true,
          // Absent/false on the managed cloud and older servers → section hidden.
          vcsIntegrationAvailable: cfg.vcs_integration_available === true,
        });
        // Legacy servers only publish both URLs for self-host. Explicit unknown
        // or malformed targets stay closed, and absent URLs never imply Cloud.
        const daemonSetupTarget = cfg.daemon_setup_target ?? (
          normalizeCommandURL(cfg.daemon_server_url) && normalizeCommandURL(cfg.daemon_app_url)
            ? "self_host"
            : "unknown"
        );
        configStore.getState().setDaemonConfig({
          daemonServerUrl: cfg.daemon_server_url,
          daemonAppUrl: cfg.daemon_app_url,
          daemonSetupTarget,
        });
        configStore.getState().setFeatureFlags(cfg.feature_flags);
        configStore.getState().setServerVersion(cfg.server_version);
        // Absent on every server that predates the worktree save gate, which
        // is exactly when the client must not offer the mode (#7113).
        configStore
          .getState()
          .setLocalWorktreeSupported(cfg.local_worktree_supported === true);
        // Older agent handlers returned success while silently dropping this
        // additive field, so writes stay disabled unless the server declares
        // the persistence contract explicitly.
        configStore
          .getState()
          .setWebhookPayloadConditionsSupported(
            cfg.webhook_payload_conditions_supported === true,
          );
        configStore
          .getState()
          .setAgentConversationStartersSupported(
            cfg.agent_conversation_starters_supported === true,
          );
        configStore
          .getState()
          .setIssueCreatePropertiesSupported(
            cfg.issue_create_properties_supported === true,
          );
        // Older servers delete a comment's replies with it; promise nothing
        // about replies unless the server declares otherwise.
        configStore
          .getState()
          .setCommentDeleteKeepRepliesSupported(
            cfg.comment_delete_keep_replies_supported === true,
          );
        configLoadedRef.current = true;
        configStore.getState().setConfigStatus("ready");
        return true;
      })
      .catch(() => {
        configStore.getState().setConfigStatus("error");
        configStore.getState().setDaemonConfigStatus("error");
        return false;
      })
      .finally(() => {
        configRequestRef.current = null;
      });
    configRequestRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    // Configuration is optional for startup, but an offline boot must still
    // self-heal once connectivity returns. Keep retries rate-limited at the
    // same 30-second ceiling as auth and accelerate them on `online`.
    let cancelled = false;
    let inFlight = false;
    let retryAfterFlight = false;
    let retryIndex = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const attempt = async () => {
      if (cancelled || configLoadedRef.current) return;
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      if (inFlight) {
        retryAfterFlight = true;
        return;
      }

      inFlight = true;
      const loaded = await loadConfig();
      inFlight = false;
      if (cancelled) return;
      if (loaded) {
        window.removeEventListener("online", retryNow);
        return;
      }
      if (retryAfterFlight) {
        retryAfterFlight = false;
        void attempt();
        return;
      }

      const delay = RECOVERY_RETRY_DELAYS_MS[retryIndex];
      retryIndex = Math.min(
        retryIndex + 1,
        RECOVERY_RETRY_DELAYS_MS.length - 1,
      );
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        void attempt();
      }, delay);
    };

    const retryNow = () => {
      if (cancelled || configLoadedRef.current) return;
      retryIndex = 0;
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      if (inFlight) {
        retryAfterFlight = true;
        return;
      }
      void attempt();
    };

    window.addEventListener("online", retryNow);
    void attempt();

    return () => {
      cancelled = true;
      window.removeEventListener("online", retryNow);
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [loadConfig]);

  // StrictMode replays effects. Reuse the same exchange for a generation and
  // only issue another request after the user explicitly retries.
  const attemptRef = useRef<{
    generation: number;
    result: ReturnType<ReturnType<typeof getApi>["loginLocal"]>;
  } | null>(null);

  useEffect(() => {
    const api = getApi();
    let cancelled = false;
    if (!attemptRef.current || attemptRef.current.generation !== retryGeneration) {
      attemptRef.current = { generation: retryGeneration, result: api.loginLocal(desktopLogin) };
    }
    void attemptRef.current.result.then(({ token, user }) => {
      if (cancelled) return;
      if (cookieAuth) {
        storage.removeItem("multica_token");
      } else {
        storage.setItem("multica_token", token);
        api.setToken(token);
      }
      onLogin?.();
      useAuthStore.getState().setUser(user);
      void qc.fetchQuery(workspaceListOptions()).catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401 || isAccessNotAllowedError(err)) {
          useAuthStore.getState().sessionExpired();
          return;
        }
        logger.error("workspace bootstrap failed", err);
      });
    }).catch(() => {
      if (!cancelled) {
        useAuthStore.setState({ user: null, status: "recovering", isLoading: false });
      }
    });
    return () => { cancelled = true; };
  }, [cookieAuth, desktopLogin, onLogin, qc, retryGeneration, storage]);

  const clearedForThisSession = useRef(false);
  const authStatus = useAuthStore((state) => state.status);
  useEffect(() => {
    if (authStatus === "authenticated") {
      clearedForThisSession.current = false;
      return;
    }
    if (authStatus !== "unauthenticated" || clearedForThisSession.current) {
      return;
    }
    clearedForThisSession.current = true;
    clearClientSessionData(qc, storage);
  }, [authStatus, qc, storage]);

  return <>{children}</>;
}
