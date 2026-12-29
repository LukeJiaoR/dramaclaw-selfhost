// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
// Project task reads and per-project completion waiters. TaskCenter owns the SSE connection.

import { TaskCompletionError } from '@/features/canvas/domain/taskCompletionError';
export { TaskCompletionError, isTaskCancelledError } from '@/features/canvas/domain/taskCompletionError';

import { apiCall } from "./client";
import { readUrl } from "@/lib/url-params";
import type { TaskStatus } from "@/task-center/types";

export type { TaskStatus } from "@/task-center/types";

export interface TaskState {
  task_type: string;
  task_key: string;
  project_id?: string;
  username: string;
  project: string;
  episode: number;
  beat_num?: number | null;
  scope?: string | null;
  status: TaskStatus;
  progress?: number | null;
  current_task?: string | null;
  result?: Record<string, unknown> | null;
  error?: string | null;
  logs?: string[];
  created_at?: string;
  updated_at?: string;
  metadata?: Record<string, unknown> | null;
}

export type ProjectTaskQueueKind = "default" | "video" | "world" | "ffmpeg";

export interface ProjectTaskLaneLimits {
  limit: number | null;
  active: number;
  remaining: number | null;
  user_limit: number | null;
  user_active: number;
  user_remaining: number | null;
}

export type ProjectTaskLimits = Record<ProjectTaskQueueKind, ProjectTaskLaneLimits>;

/**
 * The third settle state, alongside completed and failed: the front-end
 * *detached*. It does NOT mean the task failed — it means the server stopped
 * confirming the task is alive (record gone, or the task list unreachable) for
 * a whole idle budget, so this page can no longer follow it.
 *
 * A job the server still reports as submitting/queued/running never lands here,
 * no matter how long it takes (see {@link awaitTaskCompletion}). Callers must
 * therefore treat it as "stopped watching": keep the persisted task handle and
 * `isGenerating`, never write a generation error, never clear the handle — the
 * handle is the only way back to a result the backend may still produce.
 */
export class TaskPollTimeoutError extends Error {
  constructor(
    public readonly taskKey: string,
    /** Total time from the await call to the detach. */
    public readonly waitedMs: number,
    /** How long the server said nothing about this task before we detached. */
    public readonly idleMs: number = waitedMs,
    /** Last non-terminal status seen, or null if the task was never observed. */
    public readonly lastStatus: TaskStatus | null = null,
  ) {
    super("task polling detached: no server activity");
    this.name = "TaskPollTimeoutError";
  }
}

export function isTaskPollTimeoutError(error: unknown): error is TaskPollTimeoutError {
  return error instanceof TaskPollTimeoutError;
}

function resolveTaskProjectId(projectId?: string): string {
  const resolved = (projectId ?? readUrl().project ?? "").trim();
  if (!resolved) {
    throw new Error("project_id is required for task monitoring");
  }
  return resolved;
}

export async function listTasks(projectId?: string): Promise<TaskState[]> {
  const resolved = resolveTaskProjectId(projectId);
  return await apiCall<TaskState[]>(
    `projects/${encodeURIComponent(resolved)}/tasks`,
  );
}

export async function getProjectTaskLimits(projectId: string): Promise<ProjectTaskLimits> {
  const resolved = resolveTaskProjectId(projectId);
  return await apiCall<ProjectTaskLimits>(
    `projects/${encodeURIComponent(resolved)}/tasks/limits`,
  );
}

export async function getTaskByKey(
  task_type: string,
  projectId: string,
  episode: number = 0,
): Promise<TaskState | null> {
  // SuperTale's per-task GET is keyed by (task_type, project_id, episode);
  // for freezone we keep episode=0 and scope-search via the SSE stream
  // for the specific job_id.
  try {
    return await apiCall<TaskState | null>(
      `projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task_type)}/${episode}`,
    );
  } catch {
    return null;
  }
}

interface PendingResolver {
  promise: Promise<TaskState>;
  resolve: (task: TaskState) => void;
  reject: (err: Error) => void;
  startedAt: number;
  /** Idle budget: how long we tolerate hearing *nothing* about this task. */
  budgetMs: number;
  /**
   * Last moment the server confirmed the task exists in a non-terminal state.
   * The deadline hangs off this, not off submit time — a job that spends 10
   * minutes queued and then runs for 28 must not be abandoned at minute 35.
   */
  lastSeenAt: number;
  /** Latest non-terminal status the server reported, for the detach report. */
  lastStatus: TaskStatus | null;
}

type TaskStateEvent = Omit<TaskState, "result"> & {
  result?: unknown | null;
};

interface ProjectMonitor {
  pending: Map<string, PendingResolver>;
  reload?: () => Promise<void>;
  fallback: boolean;
  timer: number | null;
  inFlight: boolean;
}

const DEFAULT_POLL_INTERVAL_MS = 4000;
const POLLING_FALLBACK_INTERVAL_MS = 5000;
export const DEFAULT_MAX_POLL_MS = 20 * 60 * 1000;

/**
 * Idle budget for jobs whose backend ceiling is 30 minutes — video generation
 * (`NEWAPI_VIDEO_HTTP_TIMEOUT_SECONDS`, `_run_video_subprocess(timeout=30 * 60)`,
 * the `max_polls=360 * 5s` loop in `generators/video_generator.py`), image
 * generation (`NEWAPI_IMAGE_HTTP_TIMEOUT_SECONDS`), the ffmpeg renders behind
 * compose/erase/upscale (`freezone/jobs.py` `_run_cmd(timeout=1800)`),
 * `stage_asset_tasks` and image-to-3GS.
 *
 * This is how long the task may stay *unheard-of* before we detach, not a cap
 * on how long it may run: the clock restarts on every queued/running sighting.
 * Sized past the backend ceiling so that even a job whose only trace is its
 * start and end records is still being followed when the end record lands.
 */
export const LONG_JOB_MAX_POLL_MS = 35 * 60 * 1000;

/**
 * Task types whose backend ceiling comfortably fits the default budget: audio
 * speech / music (900s, `freezone/audio_node.py`), text translate and video
 * story analysis (300s) and reverse prompt (180s) in `freezone/vision_gateway.py`.
 * Everything else — known heavy types and any type added later — gets
 * {@link LONG_JOB_MAX_POLL_MS}: over-waiting merely delays a safety net, while
 * under-waiting reports a running job as failed.
 */
const SHORT_TASK_TYPES = new Set([
  "freezone_audio_speech",
  "freezone_audio_eleven_music",
  "freezone_text_generate",
  "freezone_text_translate",
  "freezone_analyze_video_story",
  "freezone_image_reverse_prompt",
]);

export function pollTimeoutForTaskType(taskType: string | null | undefined): number {
  if (taskType && SHORT_TASK_TYPES.has(taskType)) {
    return DEFAULT_MAX_POLL_MS;
  }
  return LONG_JOB_MAX_POLL_MS;
}

const monitors = new Map<string, ProjectMonitor>();

function monitorFor(projectId: string): ProjectMonitor {
  let monitor = monitors.get(projectId);
  if (!monitor) {
    monitor = { pending: new Map(), fallback: false, timer: null, inFlight: false };
    monitors.set(projectId, monitor);
  }
  return monitor;
}

/** One timer per project, shared by canvas waiters and TaskCenter during an SSE outage. */
function schedule(projectId: string, monitor: ProjectMonitor): void {
  if (monitors.get(projectId) !== monitor) return;
  if (!monitor.pending.size && !monitor.fallback) {
    if (monitor.timer !== null) window.clearTimeout(monitor.timer);
    monitor.timer = null;
    if (!monitor.reload) monitors.delete(projectId);
    return;
  }
  if (monitor.timer !== null || monitor.inFlight) return;

  monitor.timer = window.setTimeout(async () => {
    monitor.timer = null;
    monitor.inFlight = true;
    try {
      if (monitor.reload) {
        // Keep the task list, query cache and canvas waiters on the same snapshot.
        await monitor.reload();
      } else {
        const tasks = await listTasks(projectId);
        if (monitors.get(projectId) === monitor && !monitor.reload) {
          publishTaskSnapshot(tasks, projectId);
        }
      }
    } catch {
      // Missing task rows and an unreachable server both consume the idle budget.
    } finally {
      monitor.inFlight = false;
      const now = Date.now();
      for (const [key, pending] of monitor.pending) {
        if (now - pending.lastSeenAt <= pending.budgetMs) continue;
        monitor.pending.delete(key);
        pending.reject(
          new TaskPollTimeoutError(
            key,
            now - pending.startedAt,
            now - pending.lastSeenAt,
            pending.lastStatus,
          ),
        );
      }
      schedule(projectId, monitor);
    }
  }, monitor.pending.size ? DEFAULT_POLL_INTERVAL_MS : POLLING_FALLBACK_INTERVAL_MS);
}

/** Keep standalone polling available when the user leaves a canvas with pending work. */
export function attachTaskCenter(projectId: string, reload: () => Promise<void>) {
  const monitor = monitorFor(projectId);
  monitor.reload = reload;
  monitor.fallback = false;
  const setPolling = (enabled: boolean) => {
    if (monitor.reload !== reload) return;
    monitor.fallback = enabled;
    schedule(projectId, monitor);
  };
  return {
    startPolling: () => setPolling(true),
    stopPolling: () => setPolling(false),
    close: () => {
      if (monitor.reload !== reload) return;
      monitor.reload = undefined;
      monitor.fallback = false;
      schedule(projectId, monitor);
    },
  };
}

export function publishTaskState(task: TaskStateEvent, projectId = task.project_id): void {
  if (!projectId || (task.project_id && task.project_id !== projectId)) return;
  const monitor = monitors.get(projectId);
  const pending = monitor?.pending.get(task.task_key);
  if (!monitor || !pending) return;
  if (task.status === "completed") {
    pending.resolve(task as TaskState);
  } else if (task.status === "failed" || task.status === "cancelled") {
    pending.reject(new TaskCompletionError(task.error ?? `task ${task.status}`, task.status, task.task_key));
  } else {
    // A visible queued/running task stays attached, even during a long queue.
    pending.lastSeenAt = Date.now();
    pending.lastStatus = task.status;
    return;
  }
  monitor.pending.delete(task.task_key);
  schedule(projectId, monitor);
}

export function publishTaskSnapshot(tasks: TaskStateEvent[], projectId?: string): void {
  if (projectId && !monitors.get(projectId)?.pending.size) return;
  for (const task of tasks) publishTaskState(task, projectId);
}

/**
 * Await a freezone job by task key.
 *
 * The budget is an **idle** budget, not a deadline: it only runs while the
 * server says nothing about the task. Every observation of submitting / queued
 * / running (via SSE or the shared poller) restarts it, so a job that queues
 * for 10 minutes and then renders for 28 is followed to the end. Pass the
 * submission's `task_type` to size the budget after that job's backend ceiling
 * ({@link pollTimeoutForTaskType}); `timeoutMs` overrides it outright.
 *
 * Rejects with {@link TaskPollTimeoutError} only when the task goes unheard-of
 * for a whole budget — a detach, not a failure.
 */
export function awaitTaskCompletion(
  taskKey: string,
  projectId: string,
  options?: { timeoutMs?: number; taskType?: string | null },
): Promise<TaskState> {
  const resolved = resolveTaskProjectId(projectId);
  const monitor = monitorFor(resolved);
  const existing = monitor.pending.get(taskKey);
  if (existing) {
    return existing.promise;
  }
  const startedAt = Date.now();
  const budgetMs =
    options?.timeoutMs ??
    (options && "taskType" in options
      ? pollTimeoutForTaskType(options.taskType)
      : DEFAULT_MAX_POLL_MS);
  let resolveTask!: (task: TaskState) => void;
  let rejectTask!: (error: Error) => void;
  const promise = new Promise<TaskState>((resolve, reject) => {
    resolveTask = resolve;
    rejectTask = reject;
  });
  monitor.pending.set(taskKey, {
    promise,
    resolve: resolveTask,
    reject: rejectTask,
    startedAt,
    budgetMs,
    lastSeenAt: startedAt,
    lastStatus: null,
  });
  schedule(resolved, monitor);
  return promise;
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    for (const monitor of monitors.values()) {
      if (monitor.timer !== null) window.clearTimeout(monitor.timer);
      for (const pending of monitor.pending.values()) {
        pending.reject(new Error("task monitor reloaded"));
      }
    }
    monitors.clear();
  });
}
