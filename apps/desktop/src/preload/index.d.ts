import { ElectronAPI } from "@electron-toolkit/preload";
import type { RuntimeConfigResult } from "../shared/runtime-config";
import type { NavigationGesture } from "../shared/navigation-gestures";
import type { ContextMenuCommand, ContextMenuRequest } from "../shared/context-menu";
import type { RendererRouteContextInput } from "../shared/renderer-route-context";
import type { AppConnectDeepLink } from "../shared/app-connect-deep-link";
import type {
  DesktopWindowContext,
  IssueWindowRequest,
} from "../shared/issue-window";
import type {
  CodexHookSetting,
  DaemonStatus,
  DaemonPrefs,
  LocalRuntimeProbe,
  StorageCleanRequest,
  StorageCleanResult,
  StorageFetchResult,
  StorageRevealResult,
} from "../shared/daemon-types";
import type { TabSelectionShortcutKey } from "../shared/main-renderer-messages";
import type {
  WorkspacePathRequest,
} from "../shared/workspace-window";
import type { AppMenuCommand } from "../shared/app-menu";
import type { TrayActiveTaskSummary } from "../shared/daemon-tray";
import type { ThemeMode } from "../shared/window-chrome";

interface DesktopAPI {
  /** App version + normalized OS, captured synchronously at preload time. */
  appInfo: {
    version: string;
    os: "macos" | "windows" | "linux" | "unknown";
  };
  /** OS-preferred locale (BCP 47) injected by main via additionalArguments. */
  systemLocale: string;
  /** Report the resolved in-app locale to main for native dialogs and daemon errors. */
  setLocale?: (locale: string) => void;
  /** Subscribe to OS language changes detected after boot. Returns an unsubscribe function. */
  onSystemLocaleChanged: (callback: (locale: string) => void) => () => void;
  /** Validated runtime endpoint config, or a blocking config error. */
  runtimeConfig: RuntimeConfigResult;
  /** Main tabbed window or a dedicated issue-only window. */
  windowContext: DesktopWindowContext;
  /** Report the resolved account identity so stale issue windows can close. */
  reportAuthSession: (userId: string | null) => void;
  loginLocal: () => Promise<unknown>;
  /** Listen for issue links from the web once authentication is ready. */
  onIssueOpen: (callback: (url: string) => void) => () => void;
  /** Listen for Connect App OAuth callbacks delivered via deep link. */
  onAppConnectCallback?: (
    callback: (payload: AppConnectDeepLink) => void,
  ) => () => void;
  /** Open a URL in the default browser. */
  openExternal: (url: string) => Promise<void>;
  /** Download a file by URL through Electron's native download system.
   *  Shows a native save dialog. On non-desktop platforms this is undefined. */
  downloadURL: (url: string) => Promise<void>;
  /** Hide macOS traffic lights for full-screen modals; restore when false. */
  setImmersiveMode: (immersive: boolean) => Promise<void>;
  /** Show a native OS notification for an inbox item or chat reply. */
  showNotification: (payload: {
    slug: string;
    itemId: string;
    issueKey?: string;
    chatSessionId?: string;
    title: string;
    body: string;
  }) => void;
  getWindowForeground: () => Promise<boolean>;
  onWindowForegroundChanged: (callback: (foreground: boolean) => void) => () => void;
  /** Whether this window is currently in native OS fullscreen (synchronous). */
  isFullScreen?: () => boolean;
  /** Subscribe to native fullscreen enter/leave events for this window. */
  onFullScreenChanged?: (callback: (fullScreen: boolean) => void) => () => void;
  /** Sync the active theme mode ("light" | "dark" | "system") to main. */
  setThemeMode?: (mode: ThemeMode) => void;
  /** Update the OS dock / taskbar unread badge. Pass 0 to clear. */
  setUnreadBadge: (count: number) => void;
  /** Listen for inbox/chat navigation from notification clicks. Returns an unsubscribe function. */
  onInboxOpen: (
    callback: (payload: {
      slug: string;
      itemId: string;
      issueKey?: string;
      chatSessionId?: string;
    }) => void,
  ) => () => void;
  /** Listen for native macOS back/forward swipe gestures. Returns an unsubscribe function. */
  onNavigationGesture: (callback: (gesture: NavigationGesture) => void) => () => void;
  /** Listen for right-clicks the page left unhandled, to draw their menu. */
  onContextMenu: (callback: (request: ContextMenuRequest) => void) => () => void;
  /** Run the item picked in that menu. */
  runContextMenuCommand: (command: ContextMenuCommand) => void;
  /** Report the renderer's memory-router path for recovery diagnostics. */
  setRendererRouteContext: (context: RendererRouteContextInput) => void;
  /** Open the OS folder picker and return the chosen absolute path.
   *  Used by the Project settings "Add local directory" flow. */
  pickDirectory: (
    defaultPath?: string,
  ) => Promise<{
    ok: boolean;
    path?: string;
    basename?: string;
    reason?: "cancelled" | "no_window" | "error";
    error?: string;
  }>;
  /** Validate that a path is an existing readable+writable directory.
   *  Mirrors the daemon's runtime check so the user sees errors before submit. */
  validateLocalDirectory: (
    path: string,
  ) => Promise<{
    ok: boolean;
    reason?:
      | "not_absolute"
      | "not_found"
      | "not_a_directory"
      | "not_readable"
      | "not_writable"
      | "error";
    error?: string;
    /** Whether the path sits inside a git working tree. Only set when ok=true.
     *  Drives the worktree execution-mode option in the resource UI. */
    is_git_repo?: boolean;
  }>;
  /** Listen for Cmd/Ctrl+W tab-close requests from the main process.
   *  Returns an unsubscribe function. */
  onCloseActiveTab: (callback: () => void) => () => void;
  /** Listen for Cmd/Ctrl+, requests to open Settings, delivered to the main
   *  window whichever window had focus. Returns an unsubscribe function. */
  onOpenSettings: (callback: () => void) => () => void;
  /** Listen for Cmd/Ctrl+1..9 tab-selection requests, delivered to the main
   *  window whichever window had focus. Returns an unsubscribe function. */
  onSelectTabShortcut: (
    callback: (key: TabSelectionShortcutKey) => void,
  ) => () => void;
  /** Ask the main process to close the window. */
  closeWindow: () => void;
  /** Open an issue-detail tab in a dedicated native window. */
  openIssueWindow: (
    request: IssueWindowRequest,
  ) => Promise<{ ok: true } | { ok: false; reason: "invalid_request" }>;
  /** Tell main which workspace this main window shows (null while none). */
  reportWindowWorkspace: (workspaceSlug: string | null) => void;
  onOpenWorkspacePath: (callback: (request: WorkspacePathRequest) => void) => () => void;
  /** Listen for native application menu commands routed from main. */
  onAppMenuCommand?: (callback: (command: AppMenuCommand) => void) => () => void;
  /** Report live local-daemon tasks for this window's workspace to the system tray. */
  reportTrayActiveTasks?: (tasks: TrayActiveTaskSummary[]) => void;
}

type DaemonReauthResult =
  | { ok: true }
  | { ok: false; reason: "session_invalid" }
  | { ok: false; reason: "transient"; message: string };

type FocusEnvironmentResult =
  | { ok: true }
  | { ok: false; reason: "gone" | "unsupported" | "unavailable" | "failed"; error?: string };

interface DaemonAPI {
  start: () => Promise<{ success: boolean; error?: string }>;
  stop: () => Promise<{ success: boolean; error?: string }>;
  restart: () => Promise<{ success: boolean; error?: string }>;
  codexHooks: (profile: string, enabled?: boolean) => Promise<CodexHookSetting>;
  getStatus: () => Promise<DaemonStatus>;
  probeRuntimes: () => Promise<LocalRuntimeProbe>;
  getHostName: () => Promise<string>;
  /** Brings forward a desktop app environment the local daemon detected. */
  focusEnvironment: (key: string) => Promise<FocusEnvironmentResult>;
  onStatusChange: (callback: (status: DaemonStatus) => void) => () => void;
  setTargetApiUrl: (url: string) => Promise<void>;
  syncToken: (token: string, userId: string) => Promise<void>;
  clearToken: () => Promise<void>;
  reauthenticate: (
    token: string,
    userId: string,
  ) => Promise<DaemonReauthResult>;
  isCliInstalled: () => Promise<boolean>;
  getPrefs: () => Promise<DaemonPrefs>;
  setPrefs: (prefs: Partial<DaemonPrefs>) => Promise<DaemonPrefs>;
  autoStart: () => Promise<void>;
  retryInstall: () => Promise<void>;
  startLogStream: () => void;
  stopLogStream: () => void;
  onLogLine: (callback: (line: string) => void) => () => void;
  openLogFile: () => Promise<{ success: boolean; error?: string }>;
  getStorage: (opts?: { includeGit?: boolean; refresh?: boolean }) => Promise<StorageFetchResult>;
  cleanStorage: (req: StorageCleanRequest) => Promise<StorageCleanResult>;
  revealStoragePath: (targetPath: string) => Promise<StorageRevealResult>;
}


declare global {
  interface Window {
    electron: ElectronAPI;
    desktopAPI: DesktopAPI;
    daemonAPI: DaemonAPI;
  }
}

export {};
