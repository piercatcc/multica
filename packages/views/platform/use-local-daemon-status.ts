"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useEffect, useState } from "react";

/** Subset of the daemonAPI status shape that the local_directory UI consumes.
 *  Redeclared here so this hook doesn't depend on the desktop preload types. */
export interface LocalDaemonStatus {
  daemonId: string | null;
  deviceName: string | null;
  running: boolean;
  webPicker?: boolean;
}

interface DaemonStatusLike {
  state:
    | "running"
    | "stopped"
    | "starting"
    | "stopping"
    | "installing_cli"
    | "cli_not_found"
    | "auth_expired";
  daemonId?: string;
  deviceName?: string;
}

interface DaemonAPILike {
  getStatus?: () => Promise<DaemonStatusLike>;
  onStatusChange?: (cb: (s: DaemonStatusLike) => void) => () => void;
}

function readDaemonAPI(): DaemonAPILike | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { daemonAPI?: DaemonAPILike }).daemonAPI;
}

function toStatus(s: DaemonStatusLike | undefined): LocalDaemonStatus {
  if (!s) return { daemonId: null, deviceName: null, running: false };
  return {
    daemonId: s.daemonId ?? null,
    deviceName: s.deviceName ?? null,
    running: s.state === "running",
  };
}

/** Desktop pushes status over IPC. Local web resolves this machine through
 * the authenticated personal server, never by guessing from online runtimes. */
export function useLocalDaemonStatus(wsId: string): LocalDaemonStatus {
  const web = useQuery({
    queryKey: ["local-folder-status", wsId],
    enabled: !!wsId && typeof window !== "undefined" && !readDaemonAPI() &&
      ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname),
    queryFn: () => api.localFolderStatus(),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: false,
  });
  const [status, setStatus] = useState<LocalDaemonStatus>(() => ({
    daemonId: null,
    deviceName: null,
    running: false,
  }));

  useEffect(() => {
    const api = readDaemonAPI();
    if (!api) return;
    let cancelled = false;
    if (api.getStatus) {
      api.getStatus().then((s) => {
        if (!cancelled) setStatus(toStatus(s));
      }).catch(() => {
        // Ignore — onStatusChange will populate once the daemon comes up.
      });
    }
    const unsubscribe = api.onStatusChange?.((s) => {
      setStatus(toStatus(s));
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  return web.data ?? status;
}
