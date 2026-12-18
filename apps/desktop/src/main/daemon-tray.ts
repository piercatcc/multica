import {
  Menu,
  nativeImage,
  Tray,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
} from "electron";
import { join } from "path";
import type { DaemonStatus } from "../shared/daemon-types";
import {
  daemonTaskToTraySummary,
  MAX_TRAY_ACTIVE_TASKS,
  MAX_TRAY_RECENT_TASKS,
  mergeDaemonAndRendererTasks,
  type TrayActiveTaskSummary,
} from "../shared/daemon-tray";
import { resolveDialogLocale, type DialogLocale } from "./dialog-locale";

export interface DaemonTrayCopy {
  header: (deviceName?: string) => string;
  statusRunningActive: (tasks: number, runtimes: number) => string;
  statusRunningIdle: (runtimes: number) => string;
  statusStopped: string;
  statusStarting: string;
  statusStopping: string;
  statusInstallingCli: string;
  statusCliNotFound: string;
  statusRecoveryPaused: string;
  statusAuthExpired: string;
  activeTasksHeading: string;
  activeTasksOpenPrompt: (count: number) => string;
  moreTasks: (count: number) => string;
  recentRuns: string;
  waitingLocalDir: string;
  taskCompleted: string;
  taskFailed: string;
  taskCancelled: string;
  fallbackChatTitle: string;
  fallbackDocTitle: string;
  fallbackAutopilotTitle: string;
  fallbackQuickCreateTitle: string;
  fallbackAgentTitle: string;
  openMultica: string;
  newIssue: string;
  inboxUnread: (count: number) => string;
  viewDaemonLogs: string;
  daemonSettings: string;
  startDaemon: string;
  restartDaemon: string;
  stopDaemon: string;
  signInToReconnect: string;
  managedExternally: string;
  quit: (appName: string) => string;
  tooltip: (appName: string, statusLine: string) => string;
  stopConfirmTitle: string;
  stopConfirmMessage: (count: number) => string;
  stopConfirmDetail: string;
  cancel: string;
  stopConfirmAction: string;
}

const DAEMON_TRAY_COPY: Record<DialogLocale, DaemonTrayCopy> = {
  en: {
    header: (device) => (device ? `Local Daemon · ${device}` : "Local Daemon"),
    statusRunningActive: (tasks, runtimes) =>
      `Running · ${tasks} active ${tasks === 1 ? "task" : "tasks"}${runtimes > 0 ? ` · ${runtimes} ${runtimes === 1 ? "runtime" : "runtimes"}` : ""}`,
    statusRunningIdle: (runtimes) =>
      runtimes > 0
        ? `Running · Idle · ${runtimes} ${runtimes === 1 ? "runtime" : "runtimes"}`
        : "Running · Idle",
    statusStopped: "Stopped · This device is offline",
    statusStarting: "Starting local daemon…",
    statusStopping: "Stopping local daemon…",
    statusInstallingCli: "Setting up local runtime…",
    statusCliNotFound: "Runtime setup failed",
    statusRecoveryPaused: "Recovery paused · Start manually to retry",
    statusAuthExpired: "Sign-in expired · Sign in to reconnect",
    activeTasksHeading: "Active Tasks",
    activeTasksOpenPrompt: (count) =>
      `${count} active ${count === 1 ? "task" : "tasks"} — Open Multica to view`,
    moreTasks: (count) => `+${count} more active…`,
    recentRuns: "Recent Runs",
    waitingLocalDir: "Waiting for local directory",
    taskCompleted: "Completed",
    taskFailed: "Failed",
    taskCancelled: "Cancelled",
    fallbackChatTitle: "Chat session",
    fallbackDocTitle: "Doc discussion",
    fallbackAutopilotTitle: "Autopilot run",
    fallbackQuickCreateTitle: "Creating issue",
    fallbackAgentTitle: "Agent run",
    openMultica: "Open Multica",
    newIssue: "New Issue…",
    inboxUnread: (count) => `Inbox (${count} unread)`,
    viewDaemonLogs: "View Daemon Logs…",
    daemonSettings: "Daemon Settings…",
    startDaemon: "Start Local Daemon",
    restartDaemon: "Restart Local Daemon",
    stopDaemon: "Stop Local Daemon",
    signInToReconnect: "Sign In to Reconnect…",
    managedExternally: "Managed externally (e.g. WSL2)",
    quit: (appName) => `Quit ${appName}`,
    tooltip: (appName, statusLine) => `${appName} — ${statusLine}`,
    stopConfirmTitle: "Stop Local Daemon",
    stopConfirmMessage: (count) =>
      `${count} ${count === 1 ? "task is" : "tasks are"} currently running on this device.`,
    stopConfirmDetail: "Stopping the local daemon now will interrupt active runs.",
    cancel: "Cancel",
    stopConfirmAction: "Stop Daemon",
  },
  "zh-Hans": {
    header: (device) => (device ? `本地 Daemon · ${device}` : "本地 Daemon"),
    statusRunningActive: (tasks, runtimes) =>
      `运行中 · ${tasks} 个任务进行中${runtimes > 0 ? ` · ${runtimes} 个运行时` : ""}`,
    statusRunningIdle: (runtimes) =>
      runtimes > 0 ? `运行中 · 空闲 · ${runtimes} 个运行时` : "运行中 · 空闲",
    statusStopped: "已停止 · 本机离线",
    statusStarting: "正在启动本地 Daemon…",
    statusStopping: "正在停止本地 Daemon…",
    statusInstallingCli: "正在准备本地运行时…",
    statusCliNotFound: "运行时安装失败",
    statusRecoveryPaused: "自动恢复已暂停 · 请手动启动",
    statusAuthExpired: "登录已过期 · 请重新登录",
    activeTasksHeading: "活跃任务",
    activeTasksOpenPrompt: (count) => `${count} 个任务运行中 — 打开 Multica 查看`,
    moreTasks: (count) => `还有 ${count} 个活跃任务…`,
    recentRuns: "最近运行",
    waitingLocalDir: "等待本地目录",
    taskCompleted: "已完成",
    taskFailed: "失败",
    taskCancelled: "已取消",
    fallbackChatTitle: "对话会话",
    fallbackDocTitle: "文档讨论",
    fallbackAutopilotTitle: "Autopilot 运行",
    fallbackQuickCreateTitle: "正在创建 Issue",
    fallbackAgentTitle: "智能体运行",
    openMultica: "打开 Multica",
    newIssue: "新建 Issue…",
    inboxUnread: (count) => `收件箱（${count} 条未读）`,
    viewDaemonLogs: "查看 Daemon 日志…",
    daemonSettings: "Daemon 设置…",
    startDaemon: "启动本地 Daemon",
    restartDaemon: "重启本地 Daemon",
    stopDaemon: "停止本地 Daemon",
    signInToReconnect: "重新登录以恢复连接…",
    managedExternally: "由外部环境托管（如 WSL2）",
    quit: (appName) => `退出 ${appName}`,
    tooltip: (appName, statusLine) => `${appName} — ${statusLine}`,
    stopConfirmTitle: "停止本地 Daemon",
    stopConfirmMessage: (count) => `当前有 ${count} 个任务正在此设备上运行。`,
    stopConfirmDetail: "立即停止本地 Daemon 会中断这些正在运行的任务。",
    cancel: "取消",
    stopConfirmAction: "仍然停止",
  },
};

export function getDaemonTrayCopy(locale: string): DaemonTrayCopy {
  return DAEMON_TRAY_COPY[resolveDialogLocale(locale)];
}

export function stopDaemonConfirmationOptions(
  locale: string,
  activeCount: number,
): MessageBoxOptions {
  const copy = getDaemonTrayCopy(locale);
  return {
    type: "warning",
    title: copy.stopConfirmTitle,
    message: copy.stopConfirmMessage(activeCount),
    detail: copy.stopConfirmDetail,
    buttons: [copy.cancel, copy.stopConfirmAction],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

export type TrayIconAssetName =
  | "trayTemplate.png"
  | "trayMutedTemplate.png"
  | "trayDark.png"
  | "trayMutedDark.png"
  | "trayAlertLight.png"
  | "trayAlertDark.png";

export interface TrayVisualState {
  iconFile: TrayIconAssetName;
  isTemplate: boolean;
  /** Shown beside the macOS menu bar icon via `tray.setTitle`. Empty when idle or non-macOS. */
  title: string;
  activeCount: number;
}

function resolveEffectiveActiveCount(
  status: DaemonStatus,
  activeTasks: readonly TrayActiveTaskSummary[],
): number {
  if (status.state !== "running") return 0;
  // `/health` active_task_count is authoritative for the local daemon. When it
  // explicitly reports 0 (idle), do not let a lagging renderer task snapshot
  // inflate the tray badge or show stale entries.
  if (
    typeof status.activeTaskCount === "number" &&
    Number.isFinite(status.activeTaskCount) &&
    status.activeTaskCount >= 0
  ) {
    return Math.floor(status.activeTaskCount);
  }
  return activeTasks.length;
}

export function resolveTrayVisualState(
  status: DaemonStatus,
  activeTasks: readonly TrayActiveTaskSummary[],
  platform: NodeJS.Platform,
  isDark: boolean,
  showTaskCount = false,
): TrayVisualState {
  const activeCount = resolveEffectiveActiveCount(status, activeTasks);
  const isMac = platform === "darwin";

  if (
    status.state === "auth_expired" ||
    status.state === "cli_not_found" ||
    status.state === "recovery_paused"
  ) {
    return {
      iconFile: isDark ? "trayAlertDark.png" : "trayAlertLight.png",
      isTemplate: false,
      title: "",
      activeCount: 0,
    };
  }

  if (status.state === "running") {
    return {
      iconFile: isMac
        ? "trayTemplate.png"
        : isDark
          ? "trayDark.png"
          : "trayTemplate.png",
      isTemplate: isMac,
      title: isMac && showTaskCount && activeCount > 0 ? String(activeCount) : "",
      activeCount,
    };
  }

  return {
    iconFile: isMac
      ? "trayMutedTemplate.png"
      : isDark
        ? "trayMutedDark.png"
        : "trayMutedTemplate.png",
    isTemplate: isMac,
    title: "",
    activeCount: 0,
  };
}

export function formatDaemonStatusLine(
  status: DaemonStatus,
  activeCount: number,
  copy: DaemonTrayCopy,
): string {
  const runtimeCount = status.agents?.length ?? 0;
  switch (status.state) {
    case "running":
      return activeCount > 0
        ? copy.statusRunningActive(activeCount, runtimeCount)
        : copy.statusRunningIdle(runtimeCount);
    case "stopped":
      return copy.statusStopped;
    case "starting":
      return copy.statusStarting;
    case "stopping":
      return copy.statusStopping;
    case "installing_cli":
      return copy.statusInstallingCli;
    case "cli_not_found":
      return copy.statusCliNotFound;
    case "recovery_paused":
      return copy.statusRecoveryPaused;
    case "auth_expired":
      return copy.statusAuthExpired;
  }
}

export function formatCompactDuration(durationMs?: number): string {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) {
    return "";
  }
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const m = Math.floor(totalSeconds / 60);
  const remS = totalSeconds % 60;
  if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

function resolveTaskFallbackTitle(
  task: TrayActiveTaskSummary,
  copy: DaemonTrayCopy,
): string {
  if (task.title) return task.title;
  switch (task.kind) {
    case "chat":
      return copy.fallbackChatTitle;
    case "doc":
      return copy.fallbackDocTitle;
    case "autopilot":
      return copy.fallbackAutopilotTitle;
    case "quick_create":
      return copy.fallbackQuickCreateTitle;
    default:
      return task.identifier || copy.fallbackAgentTitle;
  }
}

export function formatTrayTaskHeadline(
  task: TrayActiveTaskSummary,
  copy: DaemonTrayCopy,
): string {
  const resolvedTitle = resolveTaskFallbackTitle(task, copy);
  const headline = task.identifier
    ? resolvedTitle.startsWith(task.identifier)
      ? resolvedTitle
      : `${task.identifier} · ${resolvedTitle}`
    : resolvedTitle;
  return headline.length > 44 ? `${headline.slice(0, 43)}…` : headline;
}

export function formatActiveTaskSublabel(
  task: TrayActiveTaskSummary,
  copy: DaemonTrayCopy,
): string {
  const parts: string[] = [task.agentName];
  if (task.provider) parts.push(task.provider);
  if (task.phase === "waiting_local_directory") parts.push(copy.waitingLocalDir);
  return parts.join(" · ");
}

export function formatRecentTaskSublabel(
  task: TrayActiveTaskSummary,
  copy: DaemonTrayCopy,
): string {
  const parts: string[] = [task.agentName];
  if (task.phase === "failed") {
    parts.push(copy.taskFailed);
  } else if (task.phase === "cancelled") {
    parts.push(copy.taskCancelled);
  } else {
    parts.push(copy.taskCompleted);
  }
  const duration = formatCompactDuration(task.durationMs);
  if (duration) parts.push(duration);
  return parts.join(" · ");
}

function sectionHeaderItem(
  label: string,
  platform: NodeJS.Platform,
): MenuItemConstructorOptions {
  return platform === "darwin"
    ? { type: "header", label }
    : { label, enabled: false };
}

export interface BuildDaemonTrayMenuOptions {
  platform?: NodeJS.Platform;
  appName: string;
  locale: string;
  status: DaemonStatus;
  activeTasks: readonly TrayActiveTaskSummary[];
  recentTasks?: readonly TrayActiveTaskSummary[];
  unreadInboxCount?: number;
  onFocusApp: () => void;
  onNewIssue: () => void;
  onOpenInbox: () => void;
  onOpenTask: (task: TrayActiveTaskSummary) => void;
  onOpenDaemonLogs: () => void;
  onOpenDaemonSettings: () => void;
  onStartDaemon: () => void;
  onRestartDaemon: () => void;
  onStopDaemon: (activeCount: number) => void;
  onQuit: () => void;
}

export function buildDaemonTrayMenuTemplate(
  options: BuildDaemonTrayMenuOptions,
): MenuItemConstructorOptions[] {
  const {
    platform = process.platform,
    appName,
    locale,
    status,
    activeTasks,
    recentTasks = [],
    unreadInboxCount = 0,
    onFocusApp,
    onNewIssue,
    onOpenInbox,
    onOpenTask,
    onOpenDaemonLogs,
    onOpenDaemonSettings,
    onStartDaemon,
    onRestartDaemon,
    onStopDaemon,
    onQuit,
  } = options;

  const isMac = platform === "darwin";
  const copy = getDaemonTrayCopy(locale);
  const activeCount = resolveEffectiveActiveCount(status, activeTasks);
  const statusLine = formatDaemonStatusLine(status, activeCount, copy);

  // 1. Status header
  const items: MenuItemConstructorOptions[] = [
    sectionHeaderItem(copy.header(status.deviceName), platform),
    { label: statusLine, enabled: false },
  ];

  if (status.state === "auth_expired") {
    items.push({ label: copy.signInToReconnect, click: () => onFocusApp() });
  }

  // 2. Active tasks + Recent runs submenu
  const hasActiveSection = status.state === "running" && activeCount > 0;
  const visibleRecent = recentTasks.slice(0, MAX_TRAY_RECENT_TASKS);
  if (hasActiveSection || visibleRecent.length > 0) {
    items.push({ type: "separator" });
    if (hasActiveSection) {
      if (activeTasks.length > 0) {
        items.push(sectionHeaderItem(copy.activeTasksHeading, platform));
        const visible = activeTasks.slice(0, MAX_TRAY_ACTIVE_TASKS);
        for (const task of visible) {
          const headline = formatTrayTaskHeadline(task, copy);
          const sublabel = formatActiveTaskSublabel(task, copy);
          items.push({
            label: isMac ? headline : `${headline}  (${sublabel})`,
            ...(isMac ? { sublabel } : {}),
            click: () => onOpenTask(task),
          });
        }
        const hiddenCount = Math.max(
          activeTasks.length - visible.length,
          activeCount - visible.length,
        );
        if (hiddenCount > 0) {
          items.push({
            label: copy.moreTasks(hiddenCount),
            click: () => onOpenDaemonLogs(),
          });
        }
      } else {
        items.push({
          label: copy.activeTasksOpenPrompt(activeCount),
          click: () => onFocusApp(),
        });
      }
    }

    if (visibleRecent.length > 0) {
      items.push({
        label: copy.recentRuns,
        submenu: visibleRecent.map((task) => {
          const headline = formatTrayTaskHeadline(task, copy);
          const sublabel = formatRecentTaskSublabel(task, copy);
          return {
            label: isMac ? headline : `${headline}  (${sublabel})`,
            ...(isMac ? { sublabel } : {}),
            click: () => onOpenTask(task),
          };
        }),
      });
    }
  }

  // 3. Quick shortcuts
  items.push(
    { type: "separator" },
    { label: copy.openMultica, click: () => onFocusApp() },
    { label: copy.newIssue, click: () => onNewIssue() },
  );
  if (status.state !== "auth_expired" && unreadInboxCount > 0) {
    items.push({
      label: copy.inboxUnread(unreadInboxCount),
      click: () => onOpenInbox(),
    });
  }

  // 4. Local daemon controls
  items.push(
    { type: "separator" },
    { label: copy.viewDaemonLogs, click: () => onOpenDaemonLogs() },
    { label: copy.daemonSettings, click: () => onOpenDaemonSettings() },
  );
  if (status.externallyManaged) {
    items.push({ label: copy.managedExternally, enabled: false });
  } else if (status.state === "running") {
    items.push(
      { label: copy.restartDaemon, click: () => onRestartDaemon() },
      { label: copy.stopDaemon, click: () => onStopDaemon(activeCount) },
    );
  } else if (
    status.state === "stopped" ||
    status.state === "recovery_paused" ||
    status.state === "cli_not_found"
  ) {
    items.push({ label: copy.startDaemon, click: () => onStartDaemon() });
  } else if (status.state !== "auth_expired") {
    // starting / stopping / installing_cli
    items.push({ label: statusLine, enabled: false });
  }

  // 5. Updates + Quit
  items.push(
    { type: "separator" },
    { label: copy.quit(appName), click: () => onQuit() },
  );

  return items;
}

export interface DaemonTrayController {
  setStatus: (status: DaemonStatus) => void;
  setActiveTasksForWindow: (windowId: number, tasks: TrayActiveTaskSummary[]) => void;
  clearWindowTasks: (windowId: number) => void;
  setLocale: (locale: string) => void;
  setDark: (isDark: boolean) => void;
  setShowTaskCount: (show: boolean) => void;
  setUnreadInboxCount: (count: number) => void;
  destroy: () => void;
}

const TRAY_ICONS_DIR = join(__dirname, "../../resources/tray").replace(
  "app.asar",
  "app.asar.unpacked",
);

export function setupDaemonTray(options: {
  platform?: NodeJS.Platform;
  appName: string;
  initialLocale: string;
  initialIsDark: boolean;
  initialShowTaskCount?: boolean;
  onFocusApp: () => void;
  onNewIssue: () => void;
  onOpenInbox: () => void;
  onOpenTask: (task: TrayActiveTaskSummary) => void;
  onOpenDaemonLogs: () => void;
  onOpenDaemonSettings: () => void;
  onStartDaemon: () => void;
  onRestartDaemon: () => void;
  onStopDaemon: (activeCount: number) => void;
  onQuit: () => void;
}): DaemonTrayController {
  const platform = options.platform ?? process.platform;
  let locale = options.initialLocale;
  let isDark = options.initialIsDark;
  let showTaskCount = options.initialShowTaskCount ?? false;
  let unreadInboxCount = 0;
  let status: DaemonStatus = { state: "installing_cli" };
  const tasksByWindow = new Map<number, TrayActiveTaskSummary[]>();
  let destroyed = false;

  const iconCache = new Map<string, Electron.NativeImage>();
  const loadIcon = (
    asset: TrayIconAssetName,
    isTemplate: boolean,
  ): Electron.NativeImage => {
    const key = `${asset}:${isTemplate ? "t" : "n"}`;
    const cached = iconCache.get(key);
    if (cached) return cached;
    const img = nativeImage.createFromPath(join(TRAY_ICONS_DIR, asset));
    if (platform === "darwin") {
      img.setTemplateImage(isTemplate);
    }
    iconCache.set(key, img);
    return img;
  };

  const mergedRendererTasks = (): TrayActiveTaskSummary[] => {
    const seen = new Set<string>();
    const out: TrayActiveTaskSummary[] = [];
    for (const list of tasksByWindow.values()) {
      for (const item of list) {
        if (seen.has(item.taskId)) continue;
        seen.add(item.taskId);
        out.push(item);
      }
    }
    return out;
  };

  const resolvedActiveTasks = (): TrayActiveTaskSummary[] => {
    if (status.state !== "running") return [];
    const merged = mergeDaemonAndRendererTasks(
      status.activeTasks,
      mergedRendererTasks(),
    );
    const effectiveCount = resolveEffectiveActiveCount(status, merged);
    if (effectiveCount === 0) return [];
    return merged;
  };

  const resolvedRecentTasks = (): TrayActiveTaskSummary[] =>
    (status.recentTasks ?? []).map(daemonTaskToTraySummary);

  const initialVisual = resolveTrayVisualState(
    status,
    [],
    platform,
    isDark,
    showTaskCount,
  );
  const tray = new Tray(loadIcon(initialVisual.iconFile, initialVisual.isTemplate));

  if (platform !== "darwin") {
    // Windows/Linux: left-click focuses the main window; right-click opens
    // the native context menu via setContextMenu.
    // On macOS, leaving no custom click listener lets `setContextMenu` bind
    // directly to `NSStatusItem.menu` for native highlight, scrubbing, and
    // zero Dock / activation-policy side effects.
    tray.on("click", () => options.onFocusApp());
  }

  let lastIconKey = `${initialVisual.iconFile}:${initialVisual.isTemplate}`;
  let lastTitle = "";
  let lastTooltip = "";
  let lastMenuSignature = "";

  const computeMenuSignature = (
    activeCount: number,
    activeTasks: readonly TrayActiveTaskSummary[],
    recentTasks: readonly TrayActiveTaskSummary[],
  ): string =>
    JSON.stringify({
      locale: resolveDialogLocale(locale),
      state: status.state,
      deviceName: status.deviceName ?? "",
      externallyManaged: status.externallyManaged === true,
      runtimeCount: status.agents?.length ?? 0,
      activeCount,
      unreadInboxCount,
      activeTasks: activeTasks.slice(0, MAX_TRAY_ACTIVE_TASKS).map((t) => [
        t.taskId,
        t.identifier ?? "",
        t.title,
        t.agentName,
        t.provider ?? "",
        t.phase ?? "",
        t.kind ?? "",
        t.workspaceSlug,
        t.path,
      ]),
      recentTasks: recentTasks.slice(0, MAX_TRAY_RECENT_TASKS).map((t) => [
        t.taskId,
        t.identifier ?? "",
        t.title,
        t.agentName,
        t.phase ?? "",
        t.kind ?? "",
        t.durationMs ?? 0,
        t.workspaceSlug,
        t.path,
      ]),
    });

  const refresh = () => {
    if (destroyed || tray.isDestroyed()) return;
    const tasks = resolvedActiveTasks();
    const recentTasks = resolvedRecentTasks();
    const visual = resolveTrayVisualState(
      status,
      tasks,
      platform,
      isDark,
      showTaskCount,
    );
    const iconKey = `${visual.iconFile}:${visual.isTemplate}`;
    if (iconKey !== lastIconKey) {
      lastIconKey = iconKey;
      tray.setImage(loadIcon(visual.iconFile, visual.isTemplate));
    }
    if (platform === "darwin" && visual.title !== lastTitle) {
      lastTitle = visual.title;
      tray.setTitle(visual.title, { fontType: "monospacedDigit" });
    }
    const copy = getDaemonTrayCopy(locale);
    const statusLine = formatDaemonStatusLine(status, visual.activeCount, copy);
    const nextTooltip = copy.tooltip(options.appName, statusLine);
    if (nextTooltip !== lastTooltip) {
      lastTooltip = nextTooltip;
      tray.setToolTip(nextTooltip);
    }

    const menuSignature = computeMenuSignature(
      visual.activeCount,
      tasks,
      recentTasks,
    );
    if (menuSignature !== lastMenuSignature) {
      lastMenuSignature = menuSignature;
      tray.setContextMenu(
        Menu.buildFromTemplate(
          buildDaemonTrayMenuTemplate({
            platform,
            appName: options.appName,
            locale,
            status,
            activeTasks: tasks,
            recentTasks,
            unreadInboxCount,
            onFocusApp: options.onFocusApp,
            onNewIssue: options.onNewIssue,
            onOpenInbox: options.onOpenInbox,
            onOpenTask: options.onOpenTask,
            onOpenDaemonLogs: options.onOpenDaemonLogs,
            onOpenDaemonSettings: options.onOpenDaemonSettings,
            onStartDaemon: options.onStartDaemon,
            onRestartDaemon: options.onRestartDaemon,
            onStopDaemon: options.onStopDaemon,
            onQuit: options.onQuit,
          }),
        ),
      );
    }
  };

  refresh();

  return {
    setStatus(nextStatus: DaemonStatus) {
      status = nextStatus;
      refresh();
    },
    setActiveTasksForWindow(windowId: number, tasks: TrayActiveTaskSummary[]) {
      if (tasks.length === 0) {
        if (!tasksByWindow.has(windowId)) return;
        tasksByWindow.delete(windowId);
      } else {
        tasksByWindow.set(windowId, tasks);
      }
      refresh();
    },
    clearWindowTasks(windowId: number) {
      if (!tasksByWindow.delete(windowId)) return;
      refresh();
    },
    setLocale(nextLocale: string) {
      if (resolveDialogLocale(nextLocale) === resolveDialogLocale(locale)) return;
      locale = nextLocale;
      refresh();
    },
    setDark(nextIsDark: boolean) {
      if (nextIsDark === isDark) return;
      isDark = nextIsDark;
      refresh();
    },
    setShowTaskCount(nextShow: boolean) {
      if (nextShow === showTaskCount) return;
      showTaskCount = nextShow;
      refresh();
    },
    setUnreadInboxCount(nextCount: number) {
      const normalized =
        typeof nextCount === "number" && Number.isFinite(nextCount)
          ? Math.max(0, Math.floor(nextCount))
          : 0;
      if (normalized === unreadInboxCount) return;
      unreadInboxCount = normalized;
      refresh();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (!tray.isDestroyed()) {
        tray.destroy();
      }
    },
  };
}
