// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTranslation } from "react-i18next";
import {
  selectCountByStatus,
  selectFilteredTasks,
  useTaskCenterStore,
  type Filter,
} from "@/task-center/store";
import { TaskRow } from "./task-row";
import { EmptyState } from "./empty-state";
import { cn } from "@/lib/utils";

const FILTERS: Filter[] = ["all", "running", "failed", "done"];

export function TaskList() {
  const { t } = useTranslation();
  const tasksMap = useTaskCenterStore((s) => s.tasks);
  const filter = useTaskCenterStore((s) => s.filter);
  const setFilter = useTaskCenterStore((s) => s.setFilter);
  const setSelected = useTaskCenterStore((s) => s.setSelected);
  const selectedTaskKey = useTaskCenterStore((s) => s.selectedTaskKey);

  const counts = useMemo(() => selectCountByStatus({ tasks: tasksMap }), [tasksMap]);
  const tasks = useMemo(() => {
    // Newest first. Prefer `updated_at` so a task that just advanced bubbles
    // up; fall back to `created_at` when updates haven't landed yet. Both
    // are ISO-8601 strings, so lexicographic compare is correct.
    return selectFilteredTasks({ tasks: tasksMap, filter }).sort((a, b) => {
      const ta = a.updated_at || a.created_at || "";
      const tb = b.updated_at || b.created_at || "";
      if (ta === tb) return 0;
      return ta < tb ? 1 : -1;
    });
  }, [tasksMap, filter]);

  const parentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: tasks.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 36,
    overscan: 8,
  });

  return (
    <div className="flex h-full flex-col">
      <div
        role="tablist"
        className="flex shrink-0 items-center gap-1 border-b border-border/40 px-3 py-2"
      >
        {FILTERS.map((f) => (
          <button
            key={f}
            role="tab"
            aria-selected={filter === f}
            type="button"
            onClick={() => setFilter(f)}
            className={cn(
              "rounded px-2 py-1 text-xs font-normal transition-colors",
              filter === f ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50",
            )}
          >
            {t(`taskCenter.panel.filters.${f}`)} {counts[f]}
          </button>
        ))}
      </div>
      <div ref={parentRef} className="flex-1 overflow-auto">
        {tasks.length === 0 ? (
          <EmptyState variant={filter === "all" ? "all" : "filter"} />
        ) : (
          <div style={{ height: rowVirtualizer.getTotalSize(), position: "relative" }}>
            {rowVirtualizer.getVirtualItems().map((vi) => {
              const task = tasks[vi.index];
              return (
                <div
                  key={task.task_key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    height: vi.size,
                    transform: `translateY(${vi.start}px)`,
                  }}
                >
                  <TaskRow
                    task={task}
                    selected={selectedTaskKey === task.task_key}
                    onClick={() => setSelected(task.task_key)}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
