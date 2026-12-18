"use client";

import { useEffect, useRef, type ReactNode } from "react";
import {useQuery} from "@tanstack/react-query";
import {runtimeModelsOptions} from "@multica/core/runtimes";
import {findModelCapabilityEntry,thinkingLevelRequiredForProvider} from "../components/inspector/model-capability";
import {
  AGENT_DESCRIPTION_MAX_LENGTH,
  agentDescriptionLength,
  applyDraftModelChange,
  applyDraftRuntimeChange,
  type AgentDraft,
} from "@multica/core/agents";
import { useConfigStore } from "@multica/core/config";
import type { MemberWithUser, RuntimeDevice } from "@multica/core/types";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { AvatarUploadControl } from "../../common/avatar-upload-control";
import { useT } from "../../i18n";
import {
  SettingsCard,
  SettingsSection,
} from "../../settings/components/settings-layout";
import { CharCounter } from "../components/char-counter";
import { ServiceTierSettingField } from "../components/inspector/service-tier-setting-field";
import { ThinkingSettingField } from "../components/inspector/thinking-prop-row";
import { ModelDropdown } from "../components/model-dropdown";
import { RuntimePicker } from "../components/runtime-picker";
import { SkillMultiSelect } from "../components/skill-multi-select";
import { ConversationStartersEditor } from "../components/conversation-starters-editor";


export function AgentConfigurationPanel({
  draft,
  onChange,
  onAutomaticChange = onChange,
  runtimes,
  runtimesLoading,
  members,
  currentUserId,
  nameError,
  onNameChange,
  compact = false,
  onRuntimeSelect,
  runtimeSwitchPending = false,
  runtimeSwitchInFlight = false,
  runtimeSummary,
}: {
  draft: AgentDraft;
  onChange: (draft: AgentDraft) => void;
  /** Value cleanup without user interaction, such as an unsupported model. */
  onAutomaticChange?: (draft: AgentDraft) => void;
  runtimes: RuntimeDevice[];
  runtimesLoading: boolean;
  members: MemberWithUser[];
  currentUserId: string | null;
  nameError: string | null;
  onNameChange: (name: string) => void;
  compact?: boolean;
  /** Builder sessions rebind the server-side carrier instead of only editing
   *  the draft. Absent for the plain create flows, where the draft is the only
   *  state that exists. */
  onRuntimeSelect?: (runtimeId: string) => void;
  /** A builder reply is in flight, so the server would refuse the rebind. */
  runtimeSwitchPending?: boolean;
  /** A rebind request is in flight. */
  runtimeSwitchInFlight?: boolean;
  /** Replaces the runtime picker when the runtime was chosen in an earlier
   *  step and changing it means going back there. */
  runtimeSummary?: ReactNode;
}) {
  const { t } = useT("agents");
  const conversationStartersSupported = useConfigStore(
    (state) => state.agentConversationStartersSupported,
  );
  const selectedRuntime =
    runtimes.find((runtime) => runtime.id === draft.runtimeId) ?? null;
  const set = <K extends keyof AgentDraft>(key: K, value: AgentDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const runtimeLocked = runtimeSwitchPending || runtimeSwitchInFlight;
  const handleRuntimeSelect = (id: string) => {
    if (id === draft.runtimeId) return;
    if (onRuntimeSelect) {
      onRuntimeSelect(id);
      return;
    }
    // Model is per-runtime; clear it — and the per-model thinking / speed
    // overrides — on runtime change so the new runtime resolves its own
    // defaults instead of stale values.
    onChange(applyDraftRuntimeChange(draft, id));
  };

  return (
    <div className={cn("space-y-8", compact && "space-y-6")}>
      <SettingsSection
        title={t(($) => $.creation_studio.sections.identity)}
      >
        <SettingsCard>
          <DraftFieldRow
            compact={compact}
            label={t(($) => $.create_dialog.avatar.change_aria)}
          >
            <div className={cn(!compact && "sm:flex sm:justify-end")}>
              <AvatarUploadControl
                variant="agent"
                value={draft.avatarUrl ?? draft.defaultAvatarUrl ?? null}
                name={draft.name}
                size={compact ? 52 : 56}
                onUploaded={(url) => set("avatarUrl", url)}
                onEmojiSelected={(value) => set("avatarUrl", value)}
                onClear={draft.avatarUrl ? () => set("avatarUrl", null) : undefined}
              />
            </div>
          </DraftFieldRow>
          <AgentNameField
            compact={compact}
            name={draft.name}
            error={nameError}
            onChange={onNameChange}
          />
          <DraftFieldRow
            compact={compact}
            align="start"
            label={t(($) => $.create_dialog.description_label)}
            htmlFor="agent-create-description"
          >
            <div>
              <Textarea
                id="agent-create-description"
                name="agent-description"
                autoComplete="off"
                aria-label={t(($) => $.create_dialog.description_label)}
                value={draft.description}
                onChange={(event) => set("description", event.target.value)}
                placeholder={t(($) => $.create_dialog.description_placeholder)}
                rows={compact ? 3 : 4}
                // The create API rejects >255 code points with a 400. No
                // maxLength (UTF-16 units, wrong for emoji): the counter shows
                // the limit and Create stays disabled past it, matching the
                // settings page.
                className="resize-y"
              />
              <CharCounter
                length={agentDescriptionLength(draft.description)}
                max={AGENT_DESCRIPTION_MAX_LENGTH}
              />
            </div>
          </DraftFieldRow>
          {conversationStartersSupported ? (
            <DraftFieldRow
              compact={compact}
              align="start"
              label={t(($) => $.conversation_starters.label)}
              description={t(($) => $.conversation_starters.create_hint)}
            >
              <ConversationStartersEditor
                value={draft.conversationStarters}
                onChange={(value) => set("conversationStarters", value)}
              />
            </DraftFieldRow>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t(($) => $.creation_studio.sections.behavior)}
      >
        <SettingsCard>
          <DraftFieldRow
            compact
            label={t(($) => $.create_dialog.instructions.label)}
            htmlFor="agent-create-instructions"
          >
            <Textarea
              id="agent-create-instructions"
              name="agent-instructions"
              autoComplete="off"
              aria-label={t(($) => $.create_dialog.instructions.label)}
              value={draft.instructions}
              onChange={(event) => set("instructions", event.target.value)}
              placeholder={t(
                ($) => $.create_dialog.instructions.editor_placeholder,
              )}
              rows={compact ? 9 : 12}
              className="min-h-44 resize-y font-mono text-label leading-6"
            />
          </DraftFieldRow>
            <div className="px-4 py-4">
              <SkillMultiSelect
                selectedIds={draft.skillIds}
                onChange={(ids) => set("skillIds", ids)}
              />
            </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t(($) => $.creation_studio.sections.execution)}
        description={t(($) => $.creation_studio.sections.execution_hint)}
      >
        <SettingsCard>
          <div
            className={cn("grid gap-4 px-4 py-4", !compact && "sm:grid-cols-2")}
          >
            <div className="min-w-0">
              {runtimeSummary ?? (
              <RuntimePicker
                runtimes={runtimes}
                runtimesLoading={runtimesLoading}
                members={members}
                currentUserId={currentUserId}
                selectedRuntimeId={draft.runtimeId}
                onSelect={handleRuntimeSelect}
                disabled={runtimeLocked}
                autoSelect={!onRuntimeSelect}
              />
              )}
              {/* A silently greyed-out picker is the worst version of this: the
                  user reaches for it exactly when the current runtime has gone
                  wrong, so say what unblocks it instead of just refusing. */}
              {runtimeSwitchPending && (
                <p className="mt-1.5 text-caption text-muted-foreground">
                  {t(($) => $.creation_studio.builder.switch_runtime_pending)}
                </p>
              )}
            </div>
              <ModelDropdown
                runtimeId={selectedRuntime?.id ?? null}
                runtimeOnline={selectedRuntime?.status === "online"}
                value={draft.model}
                onChange={(value) =>
                  onChange(applyDraftModelChange(draft, value))
                }
                onAutomaticChange={(value) =>
                  onAutomaticChange(applyDraftModelChange(draft, value))
                }
                // A successful switch clears the model, so an edit made while the
                // rebind is in flight would be silently discarded.
                disabled={!selectedRuntime || runtimeSwitchInFlight}
              />
          </div>
          {/* Both fields fail closed: they render only when the exact selected
              model's live catalog advertises the capability (or a value is
              already set and needs clearing), so an offline runtime, a failed
              discovery or an empty model shows nothing instead of an input
              that cannot be honoured. */}
          <AgentExecutionOverrides
            draft={draft}
            runtime={selectedRuntime}
            disabled={runtimeLocked}
            onChange={onChange}
          />
        </SettingsCard>
      </SettingsSection>

    </div>
  );
}

export function AgentNameField({
  name,
  error,
  onChange,
  compact = false,
}: {
  name: string;
  error: string | null;
  onChange: (name: string) => void;
  compact?: boolean;
}) {
  const { t } = useT("agents");
  const errorId = "agent-create-name-error";
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!error) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [error]);

  return (
    <DraftFieldRow
      compact={compact}
      label={t(($) => $.create_dialog.name_label)}
      htmlFor="agent-create-name"
    >
      <div className="space-y-1.5">
        <Input
          ref={inputRef}
          id="agent-create-name"
          name="agent-name"
          autoComplete="off"
          aria-label={t(($) => $.create_dialog.name_label)}
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          value={name}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t(($) => $.create_dialog.name_placeholder)}
        />
        {error ? (
          <p id={errorId} className="text-caption text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </DraftFieldRow>
  );
}

/**
 * Per-model execution overrides (thinking level + Codex speed) for the create
 * flow. Capability comes from the exact selected model's live catalog on the
 * selected runtime, so nothing renders while that cannot be resolved — an
 * offline runtime, failed discovery, or an empty "use the runtime default"
 * model. That is the same fail-closed rule the settings page follows, and it is
 * why no value can be sent that the daemon would refuse to honour.
 */
export function AgentExecutionOverrides({
  draft,
  runtime,
  disabled = false,
  onChange,
}: {
  draft: AgentDraft;
  runtime: RuntimeDevice | null;
  disabled?: boolean;
  onChange: (draft: AgentDraft) => void;
}) {
  const { t } = useT("agents");
  const runtimeOnline = runtime?.status === "online";
  const modelsQuery = useQuery(runtimeModelsOptions(runtimeOnline && thinkingLevelRequiredForProvider(runtime?.provider ?? "") ? runtime?.id ?? null : null));
  useEffect(() => {
    if (disabled || !thinkingLevelRequiredForProvider(runtime?.provider ?? "")) return;
    if (draft.thinkingLevel || !draft.model || !modelsQuery.isSuccess || !modelsQuery.data?.supported) return;
    const entry = findModelCapabilityEntry(modelsQuery.data.models, draft.model, runtime?.provider ?? "");
    const level = entry?.thinking?.default_level ?? entry?.thinking?.supported_levels[0]?.value;
    if (level) onChange({ ...draft, thinkingLevel: level });
  }, [disabled, draft, modelsQuery.data, modelsQuery.isSuccess, onChange, runtime?.provider]);

  return (
    <>
      <ThinkingSettingField
        label={t(($) => $.creation_studio.thinking_label)}
        runtimeId={runtime?.id ?? null}
        runtimeOnline={runtimeOnline}
        provider={runtime?.provider ?? ""}
        model={draft.model}
        value={draft.thinkingLevel}
        canEdit={!disabled}
        onChange={(thinkingLevel) => onChange({ ...draft, thinkingLevel })}
      />
      <ServiceTierSettingField
        label={t(($) => $.creation_studio.speed_label)}
        runtimeId={runtime?.id ?? null}
        runtimeOnline={runtimeOnline}
        provider={runtime?.provider ?? ""}
        model={draft.model}
        value={draft.serviceTier}
        canEdit={!disabled}
        onChange={(serviceTier) => onChange({ ...draft, serviceTier })}
      />
    </>
  );
}

function DraftFieldRow({
  label,
  description,
  children,
  compact = false,
  align = "center",
  htmlFor,
}: {
  label: string;
  description?: string;
  children: ReactNode;
  compact?: boolean;
  align?: "center" | "start";
  htmlFor?: string;
}) {
  return (
    <div
      className={cn(
        "gap-3 px-4 py-4",
        compact
          ? "flex flex-col"
          : "grid sm:grid-cols-[minmax(0,1fr)_minmax(280px,1.2fr)] sm:gap-8",
        !compact && (align === "center" ? "sm:items-center" : "sm:items-start"),
      )}
    >
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-body font-medium">
            {label}
          </label>
        ) : (
          <div className="text-body font-medium">{label}</div>
        )}
        {description ? (
          <p className="mt-0.5 text-caption leading-5 text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
