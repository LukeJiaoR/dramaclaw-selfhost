// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useAuthStore } from "@/stores/auth-store";
import {
  backendErrorCodeToastMessage,
  backendErrorToastMessage,
  errorFromBackendBody,
  humanizeTaskError,
} from "@/lib/api-errors";
import { SESSION_EXPIRED_EVENT } from "@/lib/session-expiry";
import { p } from "@/lib/api-path";
import { currentTaskText, isTerminal, taskLogLinesOf } from "@/task-center/derivations";
import { useTaskCenterStore } from "@/task-center/store";
import { INITIAL_STREAM_STATE, type TaskStreamEvent, type TaskStreamState } from "@/types/task";

interface UseTaskStreamOptions {
  taskType: string;
  taskId?: string | null;
  /** Route project id. */
  project: string;
  episode: number;
  beatNum?: number;
  scope?: string;
  enabled?: boolean;
  onComplete?: (result: unknown) => void;
  onError?: (error: string) => void;
  invalidateKeys?: QueryKey[];
  showCompleteToast?: boolean;
}

// The project stream and the per-task stream may finish in either order.
// Defer generic notifications only for runs the project store already knows.
function findCenterTask({ project, taskId, taskType, episode, beatNum, scope }: UseTaskStreamOptions) {
  const center = useTaskCenterStore.getState();
  if (!center.isHydrated || center.projectId !== project) return;
  for (const task of center.tasks.values()) {
    if (taskId) {
      if (task.task_id === taskId) return task;
    } else if (
      task.task_type === taskType &&
      task.episode === episode &&
      (task.beat_num ?? undefined) === beatNum &&
      (task.scope ?? undefined) === scope
    ) return task;
  }
}

export function useTaskStream(options: UseTaskStreamOptions): TaskStreamState {
  const {
    taskType,
    taskId,
    project,
    episode,
    beatNum,
    scope,
    enabled = true,
  } = options;

  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Cookie-backed auth: the SPA does not persist a raw credential. Gate
  // on `username` (set once /auth/login succeeds) to know we're logged in;
  // the EventSource connection carries the HttpOnly cookie automatically
  // when opened with `withCredentials: true`.
  const username = useAuthStore((s) => s.username);
  const eventSourceRef = useRef<EventSource | null>(null);

  // Updating callbacks or notification preferences should keep the connection open.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Key the last event by subscription. On a project or run change the new
  // consumer must see idle immediately, even before the effect reconnects.
  const subscription = useMemo(() => {
    const params = new URLSearchParams();
    if (beatNum !== undefined) params.set("beat_num", String(beatNum));
    if (scope) params.set("scope", scope);
    const qs = params.toString();

    const base = p`/api/v1/projects/${project}/tasks/${taskType}/${episode}/stream`;
    const url = qs ? `${base}?${qs}` : base;
    return { url, username, taskId };
  }, [project, taskType, episode, beatNum, scope, username, taskId]);
  const [latest, setLatest] = useState<{
    source: typeof subscription;
    state: TaskStreamState;
  } | null>(null);

  const cleanup = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  const taskErrorMessage = useCallback(
    (data: Pick<TaskStreamEvent, "error" | "error_code">, fallback: string) => {
      const message = data.error || fallback;
      const localized = backendErrorCodeToastMessage(data.error_code, message, t);
      if (localized) return localized;
      const status = data.error_code === "INSUFFICIENT_CREDITS" ? 402 : 409;
      const parsed = data.error_code
        ? errorFromBackendBody(
            status,
            {
              ok: false,
              error: message,
              data: { error_code: data.error_code },
            },
            message,
          )
        : null;
      if (parsed) return backendErrorToastMessage(parsed, t);
      return humanizeTaskError(message, t);
    },
    [t],
  );

  useEffect(() => {
    if (!enabled || !subscription.username) {
      cleanup();
      return;
    }

    const es = new EventSource(subscription.url, { withCredentials: true });
    eventSourceRef.current = es;
    // A caller without a run id may start while the same slot still holds
    // the previous result. That historical row cannot notify for this run.
    const initial = subscription.taskId ? undefined : findCenterTask(optionsRef.current);
    const previousId = initial && isTerminal(initial) ? initial.task_id : null;

    const handleEvent = (e: MessageEvent) => {
      if (eventSourceRef.current !== es) return;
      try {
        const data: TaskStreamEvent = JSON.parse(e.data);
        const currentTask = currentTaskText(data, t);
        const state: TaskStreamState = {
          status: data.status,
          progress: data.progress ?? 0,
          currentTask,
          result: data.result ?? null,
          error: data.error ?? null,
          logs: taskLogLinesOf(data, t),
        };
        setLatest({ source: subscription, state });

        if (!isTerminal(data)) return;
        cleanup();
        const current = optionsRef.current;
        const tracked = findCenterTask(current);
        const centerNotifies = tracked && tracked.task_id !== previousId;
        if (data.status === "completed") {
          current.invalidateKeys?.forEach((queryKey) => queryClient.invalidateQueries({ queryKey }));
          if (current.showCompleteToast !== false && !centerNotifies) {
            // 用本地化后的那份，不是 data.current_task —— run_core 收尾时固定写
            // current_task="完成"，直接回显就是英文界面里的一处中文。currentTaskText
            // 已经把这个终态哨兵换成了状态词条；它为空（后端没给文案）时也要走词条，
            // 硬编码的 "Task completed" 在中文界面同样是错的。
            toast.success(currentTask || t("taskCenter.status.completed"));
          }
          current.onComplete?.(data.result);
        } else {
          const cancelled = data.status === "cancelled";
          const message = taskErrorMessage(data, cancelled ? "Task cancelled" : "Task failed");
          if (cancelled || !centerNotifies) toast.error(message);
          current.onError?.(message);
        }
      } catch {
        // Ignore parse errors
      }
    };

    es.addEventListener("submitting", handleEvent);
    es.addEventListener("queued", handleEvent);
    es.addEventListener("pending", handleEvent);
    es.addEventListener("starting", handleEvent);
    es.addEventListener("running", handleEvent);
    es.addEventListener("completed", handleEvent);
    es.addEventListener("failed", handleEvent);
    es.addEventListener("cancelled", handleEvent);

    // Backend emits a named `error` event with `{error: "Task not found"}`
    // when the stream's (type, project, episode, beat_num, scope) lookup
    // can't find a matching row. Previously this was unhandled, so the
    // EventSource would silently auto-reconnect in a tight loop against
    // a missing task — callers' `invalidateKeys` would never fire.
    // Treat it as a terminal failure so the UI unsticks.
    es.addEventListener("error", (e: MessageEvent) => {
      if (eventSourceRef.current !== es) return;
      try {
        const data = JSON.parse(e.data);
        const msg = data?.error || "Task not found";
        setLatest((prev) => ({
          source: subscription,
          state: {
            ...(prev?.source === subscription ? prev.state : INITIAL_STREAM_STATE),
            status: "failed",
            error: msg,
          },
        }));
        cleanup();
        const message = taskErrorMessage(
          { error: msg, error_code: data?.error_code },
          "Task not found",
        );
        toast.error(message);
        optionsRef.current.onError?.(message);
      } catch {
        // Not a structured error event — likely just a plain network
        // error. Leave the default auto-reconnect behavior.
      }
    });

    return cleanup;
  }, [enabled, subscription, cleanup, queryClient, taskErrorMessage]);

  // Browser lifecycle teardown: fetch abort controllers do not affect
  // EventSource, so close the stream explicitly before region changes and as
  // soon as any HTTP client confirms that the session has expired.
  useEffect(() => {
    window.addEventListener("region-switch", cleanup);
    window.addEventListener(SESSION_EXPIRED_EVENT, cleanup);
    return () => {
      window.removeEventListener("region-switch", cleanup);
      window.removeEventListener(SESSION_EXPIRED_EVENT, cleanup);
    };
  }, [cleanup]);

  return latest?.source === subscription ? latest.state : INITIAL_STREAM_STATE;
}
