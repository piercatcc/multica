"use client";

import { useCallback, type ReactNode } from "react";
import { ChevronRight, Settings2 } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import type {
  Agent,
  AgentRuntime,
  MemberWithUser,
} from "@multica/core/types";
import {
  type AgentPresenceDetail,
  summarizeActivityWindow,
  useWorkspaceActivityMap,
} from "@multica/core/agents";
import { useFeatureEnabled } from "@multica/core/config";
import { CONNECTED_APPS_FLAG } from "@multica/core/feature-flags";
import { useWorkspaceId } from "@multica/core/hooks";
import { providerDisplayName } from "@multica/core/runtimes";
import { ActorAvatar } from "../../common/actor-avatar";
import { ObjectPanelSection, ObjectProperty } from "../../layout/object-page";
import { ProviderLogo } from "../../runtimes/components/provider-logo";
import { useLocale, useT } from "../../i18n";
import { AgentAppsProperty } from "./agent-apps-property";
import { AgentPresenceIndicator } from "./agent-presence-indicator";
import { ModelPicker } from "./inspector/model-picker";
import { RuntimePicker } from "./inspector/runtime-picker";
import { ThinkingPropRow } from "./inspector/thinking-prop-row";
import { useExecutionControls } from "./inspector/use-execution-controls";
import { AgentPerformanceSummary, SuccessRate } from "./tabs/activity-tab";

/**
 * The agent page's right panel: what it is and where it runs, with the
 * runtime, model, and thinking level editable in place.
 */
export function AgentPropertiesPanel({
  agent,
  runtime,
  runtimes,
  presence,
  owner,
  members,
  currentUserId,
  canEdit,
  onUpdate,
  onOpenSettings,
}: {
  agent: Agent;
  runtime: AgentRuntime | null;
  runtimes: AgentRuntime[];
  presence: AgentPresenceDetail | null;
  owner: MemberWithUser | null;
  members: MemberWithUser[];
  currentUserId: string | null;
  canEdit: boolean;
  onUpdate: (id: string, data: Record<string, unknown>) => Promise<void>;
  onOpenSettings: () => void;
}) {
  const { t } = useT("agents");
  const { t: tl } = useT("layout");
  const { t: tr } = useT("runtimes");
  const locale = useLocale();
  const wsId = useWorkspaceId();
  const update = useCallback(
    (data: Record<string, unknown>) => onUpdate(agent.id, data),
    [agent.id, onUpdate],
  );
  const {
    canDiscoverRuntimeModels,
    runtimeOptions,
    changeModel,
    changeRuntime,
  } = useExecutionControls({ agent, runtime, runtimes, currentUserId, update });

  const appsEnabled = useFeatureEnabled(CONNECTED_APPS_FLAG, false);
  const { byAgent: activityMap } = useWorkspaceActivityMap(wsId);
  const week = summarizeActivityWindow(activityMap.get(agent.id), 7);

  return (
    <div className="space-y-4">
      <ObjectPanelSection title={tl(($) => $.object_page.properties)}>
        <ObjectProperty label={t(($) => $.panel.status)}>
          <Value>
            <AgentPresenceIndicator detail={presence} hideCounts />
          </Value>
        </ObjectProperty>

        <ObjectProperty label={t(($) => $.inspector.prop_owner)}>
          <Value>
            {owner ? (
              <>
                <ActorAvatar actorType="member" actorId={owner.user_id} size="xs" />
                <span className="truncate">{owner.name}</span>
              </>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </Value>
        </ObjectProperty>

        <ObjectProperty label={t(($) => $.inspector.prop_runtime)}>
          <RuntimePicker
            value={agent.runtime_id}
            runtimes={runtimeOptions}
            members={members}
            currentUserId={currentUserId}
            canEdit={canEdit}
            onChange={changeRuntime}
          />
        </ObjectProperty>

        <ObjectProperty label={tr(($) => $.page.columns.harness)}>
          <Value>
            {runtime ? (
              <>
                <ProviderLogo provider={runtime.provider} className="size-3.5 shrink-0" />
                <span className="truncate">{providerDisplayName(runtime.provider)}</span>
              </>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </Value>
        </ObjectProperty>

            <ObjectProperty label={t(($) => $.inspector.prop_model)}>
              <ModelPicker
                runtimeId={agent.runtime_id}
                runtimeOnline={canDiscoverRuntimeModels}
                value={agent.model ?? ""}
                canEdit={canEdit}
                onChange={changeModel}
              />
            </ObjectProperty>
            <ThinkingPropRow
              runtimeId={agent.runtime_id}
              runtimeOnline={canDiscoverRuntimeModels}
              provider={runtime?.provider ?? ""}
              model={agent.model ?? ""}
              value={agent.thinking_level ?? ""}
              canEdit={canEdit}
              onChange={(thinkingLevel) => update({ thinking_level: thinkingLevel })}
            />

        {appsEnabled && <AgentAppsProperty agent={agent} />}

        <ObjectProperty label={t(($) => $.panel.runs_7d)}>
          <Value>
            <span className="tabular-nums">{week.totalRuns}</span>
            {week.totalRuns > 0 ? (
              <>
                <span className="text-faint-foreground" aria-hidden="true">·</span>
                <SuccessRate rate={week.successRate} labelled />
              </>
            ) : null}
          </Value>
        </ObjectProperty>

        <ObjectProperty label={t(($) => $.inspector.prop_created)}>
          <Value>
            <span className="truncate tabular-nums">
              {new Date(agent.created_at).toLocaleDateString(locale, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })}
            </span>
          </Value>
        </ObjectProperty>
      </ObjectPanelSection>

      <div className="border-t pt-3">
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start gap-2 px-2"
          onClick={onOpenSettings}
        >
          <Settings2 className="text-muted-foreground" />
          {t(($) => $.panel.all_settings)}
          <ChevronRight className="ml-auto text-faint-foreground" />
        </Button>
      </div>

      <ObjectPanelSection
        title={t(($) => $.tab_body.activity.section_last_30d)}
        defaultOpen={false}
      >
        <div className="py-1">
          <AgentPerformanceSummary agent={agent} />
        </div>
      </ObjectPanelSection>
    </div>
  );
}

/** A read-only value, inset to line up with the pickers' chip text. */
function Value({ children }: { children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 px-1.5">{children}</span>
  );
}
