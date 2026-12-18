import { Menu, type MenuItemConstructorOptions } from "electron";
import type { AppMenuCommand } from "../shared/app-menu";
import { resolveDialogLocale, type DialogLocale } from "./dialog-locale";

export interface AppMenuCopy {
  about: (appName: string) => string;
  settings: string;
  services: string;
  hide: (appName: string) => string;
  hideOthers: string;
  showAll: string;
  quit: (appName: string) => string;
  file: string;
  newTab: string;
  reopenClosedTab: string;
  newIssue: string;
  newChat: string;
  closeTab: string;
  closeWindow: string;
  edit: string;
  undo: string;
  redo: string;
  cut: string;
  copy: string;
  paste: string;
  pasteAndMatchStyle: string;
  delete: string;
  selectAll: string;
  view: string;
  commandPalette: string;
  findInPage: string;
  toggleSidebar: string;
  toggleRightSidebar: string;
  toggleQuickChat: string;
  actualSize: string;
  zoomIn: string;
  zoomOut: string;
  toggleFullScreen: string;
  toggleDevTools: string;
  go: string;
  back: string;
  forward: string;
  inbox: string;
  myIssues: string;
  allIssues: string;
  projects: string;
  agents: string;
  runtimes: string;
  localDaemonMonitor: string;
  window: string;
  minimize: string;
  zoom: string;
  bringAllToFront: string;
}

const APP_MENU_COPY: Record<DialogLocale, AppMenuCopy> = {
  en: {
    about: (appName) => `About ${appName}`,
    settings: "Settings…",
    services: "Services",
    hide: (appName) => `Hide ${appName}`,
    hideOthers: "Hide Others",
    showAll: "Show All",
    quit: (appName) => `Quit ${appName}`,
    file: "File",
    newTab: "New Tab",
    reopenClosedTab: "Reopen Closed Tab",
    newIssue: "New Issue",
    newChat: "New Chat",
    closeTab: "Close Tab",
    closeWindow: "Close Window",
    edit: "Edit",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    pasteAndMatchStyle: "Paste and Match Style",
    delete: "Delete",
    selectAll: "Select All",
    view: "View",
    commandPalette: "Command Palette…",
    findInPage: "Find…",
    toggleSidebar: "Toggle Sidebar",
    toggleRightSidebar: "Toggle Right Sidebar",
    toggleQuickChat: "Toggle Quick Chat",
    actualSize: "Actual Size",
    zoomIn: "Zoom In",
    zoomOut: "Zoom Out",
    toggleFullScreen: "Toggle Full Screen",
    toggleDevTools: "Toggle Developer Tools",
    go: "Go",
    back: "Back",
    forward: "Forward",
    inbox: "Inbox",
    myIssues: "My Issues",
    allIssues: "All Issues",
    projects: "Projects",
    agents: "Agents",
    runtimes: "Local Runtimes",
    localDaemonMonitor: "Local Daemon Monitor…",
    window: "Window",
    minimize: "Minimize",
    zoom: "Zoom",
    bringAllToFront: "Bring All to Front",
  },
  "zh-Hans": {
    about: (appName) => `关于 ${appName}`,
    settings: "设置…",
    services: "服务",
    hide: (appName) => `隐藏 ${appName}`,
    hideOthers: "隐藏其他",
    showAll: "全部显示",
    quit: (appName) => `退出 ${appName}`,
    file: "文件",
    newTab: "新建标签页",
    reopenClosedTab: "重新打开关闭的标签页",
    newIssue: "新建 Issue",
    newChat: "新建对话",
    closeTab: "关闭标签页",
    closeWindow: "关闭窗口",
    edit: "编辑",
    undo: "撤销",
    redo: "重做",
    cut: "剪切",
    copy: "拷贝",
    paste: "粘贴",
    pasteAndMatchStyle: "粘贴并匹配样式",
    delete: "删除",
    selectAll: "全选",
    view: "显示",
    commandPalette: "命令面板…",
    findInPage: "页内查找…",
    toggleSidebar: "切换侧边栏",
    toggleRightSidebar: "切换右侧属性栏",
    toggleQuickChat: "切换快捷对话",
    actualSize: "实际大小",
    zoomIn: "放大",
    zoomOut: "缩小",
    toggleFullScreen: "切换全屏幕",
    toggleDevTools: "开发者工具",
    go: "前往",
    back: "后退",
    forward: "前进",
    inbox: "收件箱",
    myIssues: "我的 Issues",
    allIssues: "所有 Issues",
    projects: "项目",
    agents: "智能体",
    runtimes: "本地运行时",
    localDaemonMonitor: "本地 Daemon 监控…",
    window: "窗口",
    minimize: "最小化",
    zoom: "缩放",
    bringAllToFront: "前置全部窗口",
  },
};

export function getAppMenuCopy(locale: string): AppMenuCopy {
  return APP_MENU_COPY[resolveDialogLocale(locale)];
}

export interface BuildApplicationMenuOptions {
  platform: NodeJS.Platform;
  appName: string;
  locale: string;
  isDev: boolean;
  onCommand: (command: AppMenuCommand) => void;
  onOpenSettings: () => void;
  onCloseTab: () => void;
  onZoom: (action: "in" | "out" | "reset") => void;
}

/**
 * Builds the native OS application menu template.
 *
 * Shortcut ownership avoids double-firing:
 * - Main-owned shortcuts (Cmd/Ctrl+T, Shift+Cmd/Ctrl+T, Cmd/Ctrl+W,
 *   Cmd/Ctrl+,, Zoom) are intercepted in `before-input-event`
 *   with `preventDefault()` while keeping visible menu accelerators.
 * - Renderer-owned customizable shortcuts (Cmd/Ctrl+K, Cmd/Ctrl+F, Cmd/Ctrl+B,
 *   Cmd/Ctrl+/, Cmd/Ctrl+J, Shift+Cmd/Ctrl+J, Cmd/Ctrl+[/]) pass
 *   `registerAccelerator: false` so macOS displays the keycap without
 *   intercepting keyboard input or overriding user keybindings.
 * - Electron's default Reload / Force Reload roles are deliberately omitted to
 *   match `keyboard-shortcuts.ts`, which blocks Cmd/Ctrl+R and F5.
 */
export function buildApplicationMenuTemplate(
  options: BuildApplicationMenuOptions,
): MenuItemConstructorOptions[] {
  const {
    platform,
    appName,
    locale,
    isDev,
    onCommand,
    onOpenSettings,
    onCloseTab,
    onZoom,
  } = options;

  const isMac = platform === "darwin";
  const copy = getAppMenuCopy(locale);


  const viewSubmenu: MenuItemConstructorOptions[] = [
    {
      label: copy.commandPalette,
      accelerator: "CmdOrCtrl+K",
      registerAccelerator: false,
      click: () => onCommand("open-command-palette"),
    },
    {
      label: copy.findInPage,
      accelerator: "CmdOrCtrl+F",
      registerAccelerator: false,
      click: () => onCommand("find-in-page"),
    },
    { type: "separator" },
    {
      label: copy.toggleSidebar,
      accelerator: "CmdOrCtrl+B",
      registerAccelerator: false,
      click: () => onCommand("toggle-sidebar"),
    },
    {
      label: copy.toggleRightSidebar,
      accelerator: "CmdOrCtrl+/",
      registerAccelerator: false,
      click: () => onCommand("toggle-right-sidebar"),
    },
    {
      label: copy.toggleQuickChat,
      accelerator: "CmdOrCtrl+J",
      registerAccelerator: false,
      click: () => onCommand("toggle-chat"),
    },
    { type: "separator" },
    {
      label: copy.actualSize,
      accelerator: "CmdOrCtrl+0",
      click: () => onZoom("reset"),
    },
    {
      label: copy.zoomIn,
      accelerator: "CmdOrCtrl+Plus",
      click: () => onZoom("in"),
    },
    {
      label: copy.zoomOut,
      accelerator: "CmdOrCtrl+-",
      click: () => onZoom("out"),
    },
    { type: "separator" },
    { role: "togglefullscreen", label: copy.toggleFullScreen },
  ];

  if (isDev) {
    viewSubmenu.push(
      { type: "separator" },
      { role: "toggleDevTools", label: copy.toggleDevTools },
    );
  }

  const fileSubmenu: MenuItemConstructorOptions[] = [
    {
      label: copy.newTab,
      accelerator: "CmdOrCtrl+T",
      click: () => onCommand("new-tab"),
    },
    {
      label: copy.reopenClosedTab,
      accelerator: "CmdOrCtrl+Shift+T",
      click: () => onCommand("reopen-closed-tab"),
    },
    { type: "separator" },
    {
      label: copy.newIssue,
      click: () => onCommand("new-issue"),
    },
    {
      label: copy.newChat,
      accelerator: "CmdOrCtrl+Shift+J",
      registerAccelerator: false,
      click: () => onCommand("new-chat"),
    },
    { type: "separator" },
    {
      label: copy.closeTab,
      accelerator: "CmdOrCtrl+W",
      click: () => onCloseTab(),
    },
    {
      role: "close",
      label: copy.closeWindow,
      accelerator: "CmdOrCtrl+Shift+W",
    },
  ];

  if (!isMac) {
    fileSubmenu.push(
      { type: "separator" },
      {
        label: copy.settings,
        accelerator: "CmdOrCtrl+,",
        click: () => onOpenSettings(),
      },
      { type: "separator" },
      { role: "quit", label: copy.quit(appName) },
    );
  }

  const editSubmenu: MenuItemConstructorOptions[] = [
    { role: "undo", label: copy.undo },
    { role: "redo", label: copy.redo },
    { type: "separator" },
    { role: "cut", label: copy.cut },
    { role: "copy", label: copy.copy },
    { role: "paste", label: copy.paste },
    ...(isMac
      ? ([
          { role: "pasteAndMatchStyle", label: copy.pasteAndMatchStyle },
          { role: "delete", label: copy.delete },
          { role: "selectAll", label: copy.selectAll },
        ] satisfies MenuItemConstructorOptions[])
      : ([
          { role: "delete", label: copy.delete },
          { type: "separator" },
          { role: "selectAll", label: copy.selectAll },
        ] satisfies MenuItemConstructorOptions[])),
  ];

  const goSubmenu: MenuItemConstructorOptions[] = [
    {
      label: copy.back,
      accelerator: "CmdOrCtrl+[",
      registerAccelerator: false,
      click: () => onCommand("go-back"),
    },
    {
      label: copy.forward,
      accelerator: "CmdOrCtrl+]",
      registerAccelerator: false,
      click: () => onCommand("go-forward"),
    },
    { type: "separator" },
    { label: copy.inbox, click: () => onCommand("go-inbox") },
    { label: copy.myIssues, click: () => onCommand("go-my-issues") },
    { label: copy.allIssues, click: () => onCommand("go-issues") },
    { label: copy.projects, click: () => onCommand("go-projects") },
    { label: copy.agents, click: () => onCommand("go-agents") },
    { label: copy.runtimes, click: () => onCommand("go-runtimes") },
    { type: "separator" },
    {
      label: copy.localDaemonMonitor,
      click: () => onCommand("open-daemon-panel"),
    },
  ];

  const windowSubmenu: MenuItemConstructorOptions[] = isMac
    ? [
        { role: "minimize", label: copy.minimize },
        { role: "zoom", label: copy.zoom },
        { type: "separator" },
        { role: "front", label: copy.bringAllToFront },
      ]
    : [{ role: "minimize", label: copy.minimize }];


  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push({
      role: "appMenu",
      label: appName,
      submenu: [
        { role: "about", label: copy.about(appName) },
        { type: "separator" },
        {
          label: copy.settings,
          accelerator: "CmdOrCtrl+,",
          click: () => onOpenSettings(),
        },
        { type: "separator" },
        { role: "services", label: copy.services },
        { type: "separator" },
        { role: "hide", label: copy.hide(appName) },
        { role: "hideOthers", label: copy.hideOthers },
        { role: "unhide", label: copy.showAll },
        { type: "separator" },
        { role: "quit", label: copy.quit(appName) },
      ],
    });
  }

  template.push(
    { role: "fileMenu", label: copy.file, submenu: fileSubmenu },
    { role: "editMenu", label: copy.edit, submenu: editSubmenu },
    { role: "viewMenu", label: copy.view, submenu: viewSubmenu },
    { label: copy.go, submenu: goSubmenu },
    { role: "windowMenu", label: copy.window, submenu: windowSubmenu },
    ...(!isMac ? [{ role: "about" as const, label: copy.about(appName) }] : []),
  );

  return template;
}

export interface ApplicationMenuController {
  rebuild: () => void;
  setLocale: (locale: string) => void;
}

export function setupApplicationMenu(options: {
  platform?: NodeJS.Platform;
  appName: string;
  initialLocale: string;
  isDev: boolean;
  onCommand: (command: AppMenuCommand) => void;
  onOpenSettings: () => void;
  onCloseTab: () => void;
  onZoom: (action: "in" | "out" | "reset") => void;
}): ApplicationMenuController {
  const platform = options.platform ?? process.platform;
  let locale = options.initialLocale;

  const rebuild = () => {
    const template = buildApplicationMenuTemplate({
      platform,
      appName: options.appName,
      locale,
      isDev: options.isDev,
      onCommand: options.onCommand,
      onOpenSettings: options.onOpenSettings,
      onCloseTab: options.onCloseTab,
      onZoom: options.onZoom,
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  };

  rebuild();

  return {
    rebuild,
    setLocale(nextLocale: string) {
      if (resolveDialogLocale(nextLocale) === resolveDialogLocale(locale)) return;
      locale = nextLocale;
      rebuild();
    },
  };
}
