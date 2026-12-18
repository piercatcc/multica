import { afterEach, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { configStore } from "@multica/core/config";
import { CONNECTED_APPS_FLAG } from "@multica/core/feature-flags";
import { useConnectedAppsAvailable } from "./use-connected-apps-available";

afterEach(() => configStore.getState().setFeatureFlags({}));

it("follows the server flag without requesting an external catalog", () => {
  const { result } = renderHook(() => useConnectedAppsAvailable());
  expect(result.current).toBe(false);
  configStore.getState().setFeatureFlags({ [CONNECTED_APPS_FLAG]: true });
  expect(renderHook(() => useConnectedAppsAvailable()).result.current).toBe(true);
});
