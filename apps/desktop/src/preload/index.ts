import { contextBridge, ipcRenderer } from "electron";
import { electronAPI } from "@electron-toolkit/preload";
import type { RuntimeConfigResult } from "../shared/runtime-config";
import {
  RENDERER_ROUTE_CONTEXT_CHANNEL,
  type RendererRouteContextInput,
} from "../shared/renderer-route-context";
import {
  isNavigationGesture,
  NAVIGATION_GESTURE_CHANNEL,
  type NavigationGesture,
} from "../shared/navigation-gestures";
import {
  readDesktopWindowContext,
  type IssueWindowRequest,
} from "../shared/issue-window";
import {
  AUTH_SESSION_STATE_CHANNEL,
} from "../shared/auth-session";
import {
  CONTEXT_MENU_COMMAND_CHANNEL,
  CONTEXT_MENU_REQUEST_CHANNEL,
  isContextMenuRequest,
  type ContextMenuCommand,
  type ContextMenuRequest,
} from "../shared/context-menu";
import type {
  CodexHookSetting,
  DaemonStatus,
  LocalRuntimeProbe,
  StorageCleanRequest,
  StorageCleanResult,
  StorageFetchResult,
  StorageRevealResult,
} from "../shared/daemon-types";
import {
  APP_CONNECT_CALLBACK_CHANNEL,
  type AppConnectDeepLink,
} from "../shared/app-connect-deep-link";
import {
  MAIN_RENDERER_CHANNEL_STATE_CHANNEL,
  parseTabSelectionShortcutKey,
  TAB_SELECTION_SHORTCUT_CHANNEL,
  WORKSPACE_OPEN_PATH_CHANNEL,
  type MainRendererMessageChannel,
  type TabSelectionShortcutKey,
} from "../shared/main-renderer-messages";
import {
  WINDOW_WORKSPACE_REPORT_CHANNEL,
  type WorkspacePathRequest,
} from "../shared/workspace-window";
import {
  APP_MENU_COMMAND_CHANNEL,
  parseAppMenuCommand,
  type AppMenuCommand,
} from "../shared/app-menu";
import {
  TRAY_ACTIVE_TASKS_REPORT_CHANNEL,
  type TrayActiveTaskSummary,
} from "../shared/daemon-tray";
import {
  WINDOW_FULLSCREEN_CHANGED_CHANNEL,
  WINDOW_FULLSCREEN_GET_CHANNEL,
  WINDOW_THEME_SET_CHANNEL,
  type ThemeMode,
} from "../shared/window-chrome";

// Synchronously fetch app metadata from main at preload time so the renderer
// can pass it into CoreProvider during the initial render — the alternative
// (async ipc.invoke) would race the ApiClient construction in initCore and
// the first few HTTP requests would go out without X-Client-Version/OS.
function fetchAppInfo(): { version: string; os: "macos" | "windows" | "linux" | "unknown" } {
  try {
    const info = ipcRenderer.sendSync("app:get-info") as
      | { version: string; os: "macos" | "windows" | "linux" | "unknown" }
      | undefined;
    if (info && typeof info.version === "string" && typeof info.os === "string") return info;
  } catch {
    // fall through
  }
  // Fallback: derive OS from process.platform; version unknown.
  const p = process.platform;
  const os: "macos" | "windows" | "linux" | "unknown" =
    p === "darwin" ? "macos" : p === "win32" ? "windows" : p === "linux" ? "linux" : "unknown";
  return { version: "unknown", os };
}

function fetchRuntimeConfig(): RuntimeConfigResult {
  try {
    const result = ipcRenderer.sendSync("runtime-config:get") as RuntimeConfigResult | undefined;
    if (result && typeof result === "object" && "ok" in result) return result;
  } catch (err) {
    return {
      ok: false,
      error: {
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
  return { ok: false, error: { message: "Runtime config unavailable" } };
}

const appInfo = fetchAppInfo();
const runtimeConfig = fetchRuntimeConfig();
const windowContext = readDesktopWindowContext(process.argv);

// Read the OS-preferred locale that main injected via additionalArguments.
// Zero IPC, zero blocking — process.argv is populated before preload runs.
function fetchSystemLocale(): string {
  const arg = process.argv.find((a) => a.startsWith("--multica-locale="));
  return arg?.split("=")[1] ?? "en";
}

const systemLocale = fetchSystemLocale();

function subscribeToMainRendererChannel<T>(
  channel: MainRendererMessageChannel,
  callback: (payload: T) => void,
): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) =>
    callback(payload);
  ipcRenderer.on(channel, handler);
  ipcRenderer.send(MAIN_RENDERER_CHANNEL_STATE_CHANNEL, {
    channel,
    ready: true,
  });
  return () => {
    ipcRenderer.removeListener(channel, handler);
    ipcRenderer.send(MAIN_RENDERER_CHANNEL_STATE_CHANNEL, {
      channel,
      ready: false,
    });
  };
}

const desktopAPI = {
  /** App version + normalized OS. Read once at preload time so the renderer
   *  can use it synchronously when initializing the API client. */
  appInfo,
  /** OS-preferred locale (BCP 47), passed from main via additionalArguments.
   *  Used by the renderer's LocaleAdapter as the system-preference signal. */
  systemLocale,
  /** Report the renderer's resolved in-app locale to main so native dialogs
   *  and daemon error messages follow the user's Settings choice. */
  setLocale: (locale: string) => {
    ipcRenderer.send("locale:set", locale);
  },
  /** Subscribe to OS language changes detected after boot. The renderer
   *  decides whether to act (no-op when the user has an explicit Settings
   *  choice). Returns an unsubscribe function. */
  onSystemLocaleChanged: (callback: (locale: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, locale: string) =>
      callback(locale);
    ipcRenderer.on("locale:system-changed", handler);
    return () => {
      ipcRenderer.removeListener("locale:system-changed", handler);
    };
  },
  /** Validated runtime endpoint config, or a blocking config error. */
  runtimeConfig,
  /** Identifies whether this renderer owns the main tabbed window or a
   *  dedicated issue window, parsed from validated launch arguments. */
  windowContext,
  /** Report only the resolved user id (never a token) so main can close
   *  dedicated issue windows that belong to an old account. */
  reportAuthSession: (userId: string | null) =>
    ipcRenderer.send(AUTH_SESSION_STATE_CHANNEL, userId),
  loginLocal: (): Promise<unknown> => ipcRenderer.invoke("auth:local"),
  onIssueOpen: (callback: (url: string) => void) =>
    subscribeToMainRendererChannel("issue:open", callback),
  onAppConnectCallback: (callback: (payload: AppConnectDeepLink) => void) => {
    if (windowContext.kind === "main") {
      return subscribeToMainRendererChannel(
        APP_CONNECT_CALLBACK_CHANNEL,
        callback,
      );
    }
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: AppConnectDeepLink,
    ) => callback(payload);
    ipcRenderer.on(APP_CONNECT_CALLBACK_CHANNEL, handler);
    return () =>
      ipcRenderer.removeListener(APP_CONNECT_CALLBACK_CHANNEL, handler);
  },
  /** Open a URL in the default browser */
  openExternal: (url: string) => ipcRenderer.invoke("shell:openExternal", url),

  /** Download a file by URL through Electron's native download system.
   *  Shows a save dialog and saves to disk. Unlike openExternal, this
   *  avoids browser rendering of HTML files on Linux.
   *  On non-desktop platforms this property is undefined. */
  downloadURL: (url: string) => ipcRenderer.invoke("file:download-url", url),
  /** Toggle immersive mode — hide macOS traffic lights for full-screen modals */
  setImmersiveMode: (immersive: boolean) =>
    ipcRenderer.invoke("window:setImmersive", immersive),
  /**
   * Show a native OS notification. The source workspace and either the inbox
   * selector or chat session are round-tripped on click. Main owns focus
   * gating and deduplication across windows.
   */
  showNotification: (payload: {
    slug: string;
    itemId: string;
    issueKey?: string;
    chatSessionId?: string;
    title: string;
    body: string;
  }) => ipcRenderer.send("notification:show", payload),
  getWindowForeground: (): Promise<boolean> => ipcRenderer.invoke("window:foreground"),
  onWindowForegroundChanged: (callback: (foreground: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, foreground: unknown) => {
      if (typeof foreground === "boolean") callback(foreground);
    };
    ipcRenderer.on("window:foreground-changed", handler);
    return () => ipcRenderer.removeListener("window:foreground-changed", handler);
  },
  /** Whether this window is currently in native OS fullscreen (synchronous). */
  isFullScreen: (): boolean => {
    try {
      return ipcRenderer.sendSync(WINDOW_FULLSCREEN_GET_CHANNEL) === true;
    } catch {
      return false;
    }
  },
  /** Subscribe to native fullscreen transitions for this window. */
  onFullScreenChanged: (callback: (fullScreen: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, fullScreen: unknown) => {
      if (typeof fullScreen === "boolean") callback(fullScreen);
    };
    ipcRenderer.on(WINDOW_FULLSCREEN_CHANGED_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(WINDOW_FULLSCREEN_CHANGED_CHANNEL, handler);
    };
  },
  /** Sync the active theme preference to main for native chrome & cold-start bg. */
  setThemeMode: (mode: ThemeMode) => {
    ipcRenderer.send(WINDOW_THEME_SET_CHANNEL, mode);
  },
  /**
   * Update the OS dock / taskbar unread badge. Pass 0 to clear. Values
   * above 99 render as "99+" (capping is handled in the main process).
   */
  setUnreadBadge: (count: number) =>
    ipcRenderer.send("badge:set", Math.max(0, Math.floor(count))),
  /**
   * Subscribe to inbox/chat navigation from an OS notification click.
   * The existing channel also carries direct chat targets.
   */
  onInboxOpen: (
    callback: (payload: {
      slug: string;
      itemId: string;
      issueKey?: string;
      chatSessionId?: string;
    }) => void,
  ) => subscribeToMainRendererChannel("inbox:open", callback),
  /** Listen for native macOS back/forward swipe gestures. */
  onNavigationGesture: (callback: (gesture: NavigationGesture) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, gesture: unknown) => {
      if (isNavigationGesture(gesture)) callback(gesture);
    };
    ipcRenderer.on(NAVIGATION_GESTURE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(NAVIGATION_GESTURE_CHANNEL, handler);
    };
  },
  /** Listen for right-clicks the page left unhandled, to draw their menu. */
  onContextMenu: (callback: (request: ContextMenuRequest) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, request: unknown) => {
      if (isContextMenuRequest(request)) callback(request);
    };
    ipcRenderer.on(CONTEXT_MENU_REQUEST_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(CONTEXT_MENU_REQUEST_CHANNEL, handler);
    };
  },
  /** Run the item picked in that menu. */
  runContextMenuCommand: (command: ContextMenuCommand) =>
    ipcRenderer.send(CONTEXT_MENU_COMMAND_CHANNEL, command),
  /** Report the renderer's memory-router path for recovery diagnostics. */
  setRendererRouteContext: (context: RendererRouteContextInput) =>
    ipcRenderer.send(RENDERER_ROUTE_CONTEXT_CHANNEL, context),
  /** Open the OS folder picker and return the chosen absolute path. */
  pickDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke("local-directory:pick", defaultPath),
  /** Validate that a path is an existing readable+writable directory. */
  validateLocalDirectory: (path: string) =>
    ipcRenderer.invoke("local-directory:validate", path),
  /** Listen for Cmd/Ctrl+W tab-close requests from the main process.
   *  The renderer should close the active tab; if it was the last tab,
   *  call `closeWindow()` to dismiss the window. Returns an unsubscribe fn. */
  onCloseActiveTab: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on("tab:close-active", handler);
    return () => {
      ipcRenderer.removeListener("tab:close-active", handler);
    };
  },
  /** Listen for Cmd/Ctrl+, requests to open Settings. Only the main window
   *  subscribes — main delivers the chord there even when it was pressed in
   *  an issue window, because Settings is a tab. Returns an unsubscribe fn. */
  onOpenSettings: (callback: () => void) =>
    subscribeToMainRendererChannel("settings:open", () => callback()),
  /** Listen for fixed Cmd/Ctrl+1..9 tab-selection requests. Only the main
   *  window subscribes; main routes requests there from any focused window. */
  onSelectTabShortcut: (
    callback: (key: TabSelectionShortcutKey) => void,
  ) =>
    subscribeToMainRendererChannel<unknown>(
      TAB_SELECTION_SHORTCUT_CHANNEL,
      (payload) => {
        const key = parseTabSelectionShortcutKey(payload);
        if (key !== null) callback(key);
      },
    ),
  /** Ask the main process to close the window (used after closing the last tab). */
  closeWindow: () => ipcRenderer.send("window:close"),
  /** Open a validated issue-detail route in a dedicated native window. */
  openIssueWindow: (request: IssueWindowRequest) =>
    ipcRenderer.invoke("window:open-issue", request),
  /** Tell main which workspace this main window shows (null while none). */
  reportWindowWorkspace: (workspaceSlug: string | null) =>
    ipcRenderer.send(WINDOW_WORKSPACE_REPORT_CHANNEL, workspaceSlug),
  onOpenWorkspacePath: (callback: (request: WorkspacePathRequest) => void) =>
    subscribeToMainRendererChannel<unknown>(
      WORKSPACE_OPEN_PATH_CHANNEL,
      (payload) => {
        const request = payload as Partial<WorkspacePathRequest> | null;
        if (typeof request?.path === "string") {
          callback({ path: request.path, navigate: request.navigate === true });
        }
      },
    ),
  /** Listen for native application menu commands routed from main. */
  onAppMenuCommand: (callback: (command: AppMenuCommand) => void) =>
    subscribeToMainRendererChannel(APP_MENU_COMMAND_CHANNEL, (raw: unknown) => {
      const command = parseAppMenuCommand(raw);
      if (command) callback(command);
    }),
  /** Report currently active local-daemon tasks shown in this window's workspace for the tray menu. */
  reportTrayActiveTasks: (tasks: TrayActiveTaskSummary[]) => {
    ipcRenderer.send(TRAY_ACTIVE_TASKS_REPORT_CHANNEL, tasks);
  },
};

type DaemonReauthResult =
  | { ok: true }
  | { ok: false; reason: "session_invalid" }
  | { ok: false; reason: "transient"; message: string };

type FocusEnvironmentResult =
  | { ok: true }
  | { ok: false; reason: "gone" | "unsupported" | "unavailable" | "failed"; error?: string };

const daemonAPI = {
  start: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("daemon:start"),
  stop: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("daemon:stop"),
  restart: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("daemon:restart"),
  codexHooks: (profile: string, enabled?: boolean): Promise<CodexHookSetting> =>
    ipcRenderer.invoke("daemon:codex-hooks", profile, enabled),
  getStatus: (): Promise<DaemonStatus> =>
    ipcRenderer.invoke("daemon:get-status"),
  probeRuntimes: (): Promise<LocalRuntimeProbe> =>
    ipcRenderer.invoke("daemon:probe-runtimes"),
  getHostName: (): Promise<string> =>
    ipcRenderer.invoke("daemon:get-host-name"),
  focusEnvironment: (key: string): Promise<FocusEnvironmentResult> =>
    ipcRenderer.invoke("daemon:focus-environment", key),
  onStatusChange: (callback: (status: DaemonStatus) => void) => {
    const handler = (_: unknown, status: DaemonStatus) => callback(status);
    ipcRenderer.on("daemon:status", handler);
    return () => ipcRenderer.removeListener("daemon:status", handler);
  },
  setTargetApiUrl: (url: string): Promise<void> =>
    ipcRenderer.invoke("daemon:set-target-api-url", url),
  syncToken: (token: string, userId: string): Promise<void> =>
    ipcRenderer.invoke("daemon:sync-token", token, userId),
  clearToken: (): Promise<void> =>
    ipcRenderer.invoke("daemon:clear-token"),
  reauthenticate: (
    token: string,
    userId: string,
  ): Promise<DaemonReauthResult> =>
    ipcRenderer.invoke("daemon:reauthenticate", token, userId),
  isCliInstalled: (): Promise<boolean> =>
    ipcRenderer.invoke("daemon:is-cli-installed"),
  getPrefs: (): Promise<{ autoStart: boolean; autoStop: boolean }> =>
    ipcRenderer.invoke("daemon:get-prefs"),
  setPrefs: (prefs: Partial<{ autoStart: boolean; autoStop: boolean }>): Promise<{ autoStart: boolean; autoStop: boolean }> =>
    ipcRenderer.invoke("daemon:set-prefs", prefs),
  autoStart: (): Promise<void> =>
    ipcRenderer.invoke("daemon:auto-start"),
  retryInstall: (): Promise<void> =>
    ipcRenderer.invoke("daemon:retry-install"),
  startLogStream: () => ipcRenderer.send("daemon:start-log-stream"),
  stopLogStream: () => ipcRenderer.send("daemon:stop-log-stream"),
  onLogLine: (callback: (line: string) => void) => {
    const handler = (_: unknown, line: string) => callback(line);
    ipcRenderer.on("daemon:log-line", handler);
    return () => ipcRenderer.removeListener("daemon:log-line", handler);
  },
  openLogFile: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("daemon:open-log-file"),
  getStorage: (opts?: { includeGit?: boolean; refresh?: boolean }): Promise<StorageFetchResult> =>
    ipcRenderer.invoke("daemon:get-storage", opts),
  cleanStorage: (req: StorageCleanRequest): Promise<StorageCleanResult> =>
    ipcRenderer.invoke("daemon:clean-storage", req),
  revealStoragePath: (targetPath: string): Promise<StorageRevealResult> =>
    ipcRenderer.invoke("daemon:reveal-storage-path", targetPath),
};

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld("electron", electronAPI);
  contextBridge.exposeInMainWorld("desktopAPI", desktopAPI);
  contextBridge.exposeInMainWorld("daemonAPI", daemonAPI);
} else {
  // @ts-expect-error - fallback for non-isolated context
  window.electron = electronAPI;
  // @ts-expect-error - fallback for non-isolated context
  window.desktopAPI = desktopAPI;
  // @ts-expect-error - fallback for non-isolated context
  window.daemonAPI = daemonAPI;
}
