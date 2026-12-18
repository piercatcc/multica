"use client";

import {
  BUILT_IN_THEMES,
  DEFAULT_THEME_ID,
  findBuiltInTheme,
  themeModeVariables,
  useAppearanceStore,
  type Theme,
} from "@multica/core/appearance";
import { useTheme } from "@multica/ui/components/common/theme-provider";
import { useT } from "../../i18n";

export type PreviewMode = "light" | "dark";

/** The mode the app is drawn in right now. */
export function useAppliedMode(): PreviewMode {
  const { resolvedTheme } = useTheme();
  return resolvedTheme === "dark" ? "dark" : "light";
}

/** A theme's name; the built-in ones that have a translated name use it. */
export function useThemeLabel() {
  const { t } = useT("settings");
  return (theme: Theme) =>
    theme.id === "default"
      ? t(($) => $.appearance.theme.default)
      : theme.id === "pop"
        ? t(($) => $.appearance.theme.pop)
        : theme.name;
}

export function useColorThemes(): { themes: readonly Theme[]; selected: Theme } {
  const chosen = useAppearanceStore((s) => s.theme);
  const themes = BUILT_IN_THEMES;
  const selected = themes.find((theme) => theme.id === chosen) ?? findBuiltInTheme(DEFAULT_THEME_ID)!;
  return { themes, selected };
}

type SwatchToken =
  | "app-shell"
  | "page-canvas"
  | "surface-border"
  | "foreground"
  | "brand";
type SwatchTokens = Record<SwatchToken, string>;

/**
 * The tokens a theme swatch needs, as tokens.css sets them for the default
 * theme. A theme only overrides some of them, so swatches start from these.
 */
const THEME_SWATCH_BASE: Record<PreviewMode, SwatchTokens> = {
  light: {
    "app-shell": "oklch(0.964 0.001 286)",
    "page-canvas": "oklch(0.988 0 0)",
    "surface-border": "oklch(0.92 0.004 286)",
    foreground: "oklch(0.141 0.005 286)",
    brand: "oklch(0.561 0.194 256.4)",
  },
  dark: {
    "app-shell": "oklch(0.155 0.005 286)",
    "page-canvas": "oklch(0.18 0.005 286)",
    "surface-border": "oklch(0.3 0.006 286)",
    foreground: "oklch(0.985 0 0)",
    brand: "oklch(0.65 0.16 255)",
  },
};

const swatchCache = new WeakMap<Theme, ReturnType<typeof themeModeVariables>>();

/**
 * Resolves `var()` references a swatch can know without the theme applied:
 * the theme's own variables for the mode and its colour options' defaults.
 */
function resolveSwatchValue(value: string, theme: Theme, variables: Record<string, string>, mode: PreviewMode, depth = 0): string {
  return value.replace(/var\(--([a-z0-9-]+)\)/g, (reference, name: string) => {
    const option = theme.options?.find((o) => o.id === name);
    if (option?.type === "color") return option.default[mode];
    const own = variables[name];
    return own && depth < 4 ? resolveSwatchValue(own, theme, variables, mode, depth + 1) : reference;
  });
}

function swatchTokens(theme: Theme, mode: PreviewMode): SwatchTokens {
  let variables = swatchCache.get(theme);
  if (!variables) {
    variables = themeModeVariables(theme.css);
    swatchCache.set(theme, variables);
  }
  const tokens = { ...THEME_SWATCH_BASE[mode] };
  for (const name of Object.keys(tokens) as (keyof SwatchTokens)[]) {
    const own = variables[mode][name];
    if (own) tokens[name] = resolveSwatchValue(own, theme, variables[mode], mode);
  }
  return tokens;
}

/** A theme in miniature: its frame, page, ink and brand colour. */
export function ThemeSwatch({ theme, mode }: { theme: Theme; mode: PreviewMode }) {
  const tokens = swatchTokens(theme, mode);
  return (
    <span
      aria-hidden="true"
      data-theme-swatch={theme.id}
      data-swatch-mode={mode}
      className="flex h-4 w-6 shrink-0 items-end overflow-hidden rounded-xs p-[2px] ring-1 ring-foreground/10"
      style={{ background: tokens["app-shell"] }}
    >
      <span
        className="flex size-full flex-col justify-center gap-[2px] rounded-[calc(var(--radius-xs)/2)] px-[2px]"
        style={{ background: tokens["page-canvas"], boxShadow: `inset 0 0 0 0.5px ${tokens["surface-border"]}` }}
      >
        <span className="h-[2px] w-3/5 rounded-full" style={{ background: tokens.foreground }} />
        <span className="h-[2px] w-2/5 rounded-full" style={{ background: tokens.brand }} />
      </span>
    </span>
  );
}
