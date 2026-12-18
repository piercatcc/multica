// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuItemConstructorOptions } from "electron";

const electronMock = vi.hoisted(() => ({
  buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => ({
    template,
  })),
  setApplicationMenu: vi.fn(),
}));

vi.mock("electron", () => ({
  Menu: {
    buildFromTemplate: electronMock.buildFromTemplate,
    setApplicationMenu: electronMock.setApplicationMenu,
  },
}));

import {
  buildApplicationMenuTemplate,
  setupApplicationMenu,
  type BuildApplicationMenuOptions,
} from "./app-menu";

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  const out: MenuItemConstructorOptions[] = [];
  for (const item of items) {
    out.push(item);
    if (Array.isArray(item.submenu)) {
      out.push(...flatten(item.submenu));
    }
  }
  return out;
}

function makeOptions(
  overrides: Partial<BuildApplicationMenuOptions> = {},
): BuildApplicationMenuOptions {
  return {
    platform: "darwin",
    appName: "Multica",
    locale: "en",
    isDev: false,
    onCommand: vi.fn(),
    onOpenSettings: vi.fn(),
    onCloseTab: vi.fn(),
    onZoom: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  electronMock.buildFromTemplate.mockClear();
  electronMock.setApplicationMenu.mockClear();
});

describe("buildApplicationMenuTemplate", () => {
  it("omits Electron default Reload and DevTools in production builds", () => {
    const template = buildApplicationMenuTemplate(makeOptions({ isDev: false }));
    const all = flatten(template);

    expect(
      all.some((i) => i.role === "reload" || i.role === "forceReload"),
    ).toBe(false);
    expect(
      all.some(
        (i) =>
          typeof i.accelerator === "string" &&
          i.accelerator.toLowerCase().includes("+r"),
      ),
    ).toBe(false);
    expect(all.some((i) => i.role === "toggleDevTools")).toBe(false);
  });

  it("includes Toggle Developer Tools only in dev", () => {
    const template = buildApplicationMenuTemplate(
      makeOptions({
        isDev: true,
      }),
    );
    const all = flatten(template);

    expect(all.some((i) => i.role === "toggleDevTools")).toBe(true);
  });

  it("wires tab, window, settings, update, and non-double-firing renderer shortcuts", () => {
    const opts = makeOptions({ platform: "darwin", locale: "en" });
    const template = buildApplicationMenuTemplate(opts);
    const all = flatten(template);

    const newTab = all.find((i) => i.accelerator === "CmdOrCtrl+T");
    const reopen = all.find((i) => i.accelerator === "CmdOrCtrl+Shift+T");
    const newWindow = all.find((i) => i.accelerator === "CmdOrCtrl+Shift+N");
    const settings = all.find((i) => i.accelerator === "CmdOrCtrl+,");
    const palette = all.find((i) => i.accelerator === "CmdOrCtrl+K");
    const sidebar = all.find((i) => i.accelerator === "CmdOrCtrl+B");
    const updates = all.find((i) => i.label === "Check for Updates…");

    expect(newTab).toBeDefined();
    expect(reopen).toBeDefined();
    expect(newWindow).toBeUndefined();
    expect(settings).toBeDefined();
    expect(palette?.registerAccelerator).toBe(false);
    expect(sidebar?.registerAccelerator).toBe(false);
    expect(updates).toBeUndefined();

    newTab?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    reopen?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    settings?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    palette?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);

    expect(opts.onCommand).toHaveBeenCalledWith("new-tab");
    expect(opts.onCommand).toHaveBeenCalledWith("reopen-closed-tab");
    expect(opts.onCommand).toHaveBeenCalledWith("open-command-palette");
    expect(opts.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("omits macOS appMenu on Windows/Linux and keeps Settings accessible", () => {
    const template = buildApplicationMenuTemplate(
      makeOptions({ platform: "win32", locale: "zh-Hans" }),
    );
    expect(template.some((i) => i.role === "appMenu")).toBe(false);
    const all = flatten(template);
    expect(all.some((i) => i.label === "设置…" && i.accelerator === "CmdOrCtrl+,")).toBe(true);
    expect(all.some((i) => i.label === "检查更新…")).toBe(false);
  });
});

describe("setupApplicationMenu", () => {
  it("rebuilds when locale changes", () => {
    const controller = setupApplicationMenu({
      platform: "darwin",
      appName: "Multica",
      initialLocale: "en",
      isDev: false,
      onCommand: vi.fn(),
      onOpenSettings: vi.fn(),
      onCloseTab: vi.fn(),
      onZoom: vi.fn(),
    });

    expect(electronMock.setApplicationMenu).toHaveBeenCalledTimes(1);

    // Same resolved locale is a no-op.
    controller.setLocale("en-US");
    expect(electronMock.setApplicationMenu).toHaveBeenCalledTimes(1);

    controller.setLocale("zh-Hans");
    expect(electronMock.setApplicationMenu).toHaveBeenCalledTimes(2);

  });
});
