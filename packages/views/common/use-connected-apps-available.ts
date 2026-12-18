"use client";

import { useFeatureEnabled } from "@multica/core/config";
import { CONNECTED_APPS_FLAG } from "@multica/core/feature-flags";

export function useConnectedAppsAvailable(): boolean {
  return useFeatureEnabled(CONNECTED_APPS_FLAG, false);
}
