"use client";

import {
  type AgentAvailability,
} from "@multica/core/agents";
import { runtimeDisplayLabel } from "@multica/core/runtimes";
import type { AgentListFilters } from "@multica/core/agents/stores";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { FILTER_ITEM_CLASS, HoverCheck } from "../../common/hover-check";
import { CollectionFilterButton } from "../../layout/collection-page";
import { availabilityConfig } from "../presence";
import { useT } from "../../i18n";
import type { AgentListRow } from "./agents-page";

const AVAILABILITY_VALUES: AgentAvailability[] = [
  "online",
  "unstable",
  "offline",
];

export function countActiveFilterDimensions(
  filters: AgentListFilters,
): number {
  let count = 0;
  if (filters.availability.length > 0) count++;
  if (filters.runtimes.length > 0) count++;
  if (filters.models.length > 0) count++;
  return count;
}


function CountBadge({ value }: { value: number }) {
  return (
    <span className="ml-auto pl-3 text-caption text-muted-foreground">{value}</span>
  );
}

function SubTriggerCount({ value }: { value: number }) {
  if (value === 0) return null;
  return <span className="text-caption font-medium text-primary">{value}</span>;
}

/** The header's filter icon and the per-dimension filter menu it opens. */
export function AgentListFilterMenu({
  filters,
  onToggleFilter,
  allRows,
}: {
  filters: AgentListFilters;
  onToggleFilter: (key: keyof AgentListFilters, value: string) => void;
  /** Rows within the current scope, unfiltered — filter option lists and
   *  counts derive from this set. */
  allRows: AgentListRow[];
}) {
  const { t } = useT("agents");

  // Option lists with counts, derived from the scope's unfiltered rows so
  // toggling one dimension doesn't make the others' options vanish.
  const availabilityCounts = new Map<string, number>();
  const runtimeOptions = new Map<string, { name: string; count: number }>();
  for (const row of allRows) {
    if (row.presence) {
      availabilityCounts.set(
        row.presence.availability,
        (availabilityCounts.get(row.presence.availability) ?? 0) + 1,
      );
    }
    const rt = row.runtime;
    if (rt) {
      const entry = runtimeOptions.get(rt.id);
      if (entry) entry.count += 1;
      else runtimeOptions.set(rt.id, { name: runtimeDisplayLabel(rt), count: 1 });
    }
  }

  const modelCounts = new Map<string, number>();
  for (const row of allRows) {
    const model = row.agent.model;
    if (model) modelCounts.set(model, (modelCounts.get(model) ?? 0) + 1);
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <CollectionFilterButton count={countActiveFilterDimensions(filters)} />
        }
      />
      <DropdownMenuContent align="start" className="w-auto">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <span className="flex-1">
              {t(($) => $.toolbar.section_availability)}
            </span>
            <SubTriggerCount value={filters.availability.length} />
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-auto min-w-44">
            {AVAILABILITY_VALUES.map((value) => {
              const visual = availabilityConfig[value];
              return (
                <DropdownMenuCheckboxItem
                  key={value}
                  checked={filters.availability.includes(value)}
                  onCheckedChange={() => onToggleFilter("availability", value)}
                  className={FILTER_ITEM_CLASS}
                >
                  <HoverCheck checked={filters.availability.includes(value)} />
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${visual.dotClass}`}
                  />
                  {t(($) => $.availability[value])}
                  <CountBadge value={availabilityCounts.get(value) ?? 0} />
                </DropdownMenuCheckboxItem>
              );
            })}
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <span className="flex-1">
              {t(($) => $.toolbar.section_runtime)}
            </span>
            <SubTriggerCount value={filters.runtimes.length} />
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-72 w-auto min-w-48 overflow-y-auto">
            {[...runtimeOptions.entries()].map(([id, { name, count }]) => (
              <DropdownMenuCheckboxItem
                key={id}
                checked={filters.runtimes.includes(id)}
                onCheckedChange={() => onToggleFilter("runtimes", id)}
                className={FILTER_ITEM_CLASS}
              >
                <HoverCheck checked={filters.runtimes.includes(id)} />
                <span className="min-w-0 truncate">{name}</span>
                <CountBadge value={count} />
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        {/* Model — runtime-native model id (categorical column → filter) */}
        {modelCounts.size > 0 && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <span className="flex-1">
                {t(($) => $.toolbar.section_model)}
              </span>
              <SubTriggerCount value={filters.models.length} />
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 w-auto min-w-44 overflow-y-auto">
              {[...modelCounts.entries()].map(([model, count]) => (
                <DropdownMenuCheckboxItem
                  key={model}
                  checked={filters.models.includes(model)}
                  onCheckedChange={() => onToggleFilter("models", model)}
                  className={FILTER_ITEM_CLASS}
                >
                  <HoverCheck checked={filters.models.includes(model)} />
                  <span className="min-w-0 truncate">{model}</span>
                  <CountBadge value={count} />
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
