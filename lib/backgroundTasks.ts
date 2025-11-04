import AsyncStorage from '@react-native-async-storage/async-storage';
import * as BackgroundFetch from 'expo-background-fetch';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import type { DateTriggerInput, NotificationContentInput } from 'expo-notifications';
import { Platform } from 'react-native';

import { ensureNotificationPermissions, REMINDER_CHANNEL_ID } from './notifications';

const STORAGE_KEY = 'schedule.tasks';
const TRACKING_STORAGE_KEY = 'schedule.taskNotificationState';
const BACKGROUND_TASK_NAME = 'schedule-background-fetch';
const FIFTEEN_MINUTES_IN_SECONDS = 15 * 60;

export type SchedulableTask = {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
};

type NotificationRecord = {
  notificationId: string | null;
  scheduledTimestamp: number | null;
  lastTriggeredOn: string | null;
};

type NotificationState = Record<string, NotificationRecord>;

let taskDefined = false;

function parseTimeParts(value: string): { hour: number; minute: number } | null {
  const match = value
    .trim()
    .toUpperCase()
    .match(/^(\d{1,2}):([0-5]\d)\s?(AM|PM)$/);

  if (!match) {
    return null;
  }

  let hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  const period = match[3];

  if (Number.isNaN(hour) || Number.isNaN(minute)) {
    return null;
  }

  hour = hour % 12;
  if (period === 'PM') {
    hour += 12;
  } else if (hour === 12) {
    hour = 0;
  }

  return { hour, minute };
}

function createDateForDay(day: Date, hour: number, minute: number): Date {
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    hour,
    minute,
    0,
    0
  );
}

function computeOccurrenceForDay(time: string, day: Date): Date | null {
  const parts = parseTimeParts(time);
  if (!parts) {
    return null;
  }
  return createDateForDay(day, parts.hour, parts.minute);
}

function computeNextOccurrence(time: string, reference: Date = new Date()): Date | null {
  const parts = parseTimeParts(time);
  if (!parts) {
    return null;
  }

  const candidate = createDateForDay(reference, parts.hour, parts.minute);
  if (candidate.getTime() <= reference.getTime()) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate;
}

function formatDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function buildNotificationContent(task: SchedulableTask): NotificationContentInput {
  const trimmedTitle = task.title.trim() || 'Task';
  return {
    title: `${trimmedTitle} starting now`,
    body: `${task.startTime} - ${task.endTime}`,
    sound: 'default',
    priority: Notifications.AndroidNotificationPriority.HIGH,
    data: {
      taskId: task.id,
      type: 'task-start',
      startTime: task.startTime,
      endTime: task.endTime,
    },
  };
}

function isRecord(value: unknown): value is NotificationRecord {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  const hasNotificationId =
    candidate.notificationId === null || typeof candidate.notificationId === 'string';
  const hasScheduled =
    candidate.scheduledTimestamp === null ||
    typeof candidate.scheduledTimestamp === 'number';
  const hasLastTriggered =
    candidate.lastTriggeredOn === null || typeof candidate.lastTriggeredOn === 'string';

  return hasNotificationId && hasScheduled && hasLastTriggered;
}

async function loadNotificationState(): Promise<NotificationState> {
  try {
    const raw = await AsyncStorage.getItem(TRACKING_STORAGE_KEY);
    if (!raw) {
      return {};
    }

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      return {};
    }

    return Object.entries(parsed).reduce<NotificationState>((acc, [taskId, record]) => {
      if (typeof taskId === 'string' && isRecord(record)) {
        acc[taskId] = {
          notificationId: record.notificationId,
          scheduledTimestamp: record.scheduledTimestamp,
          lastTriggeredOn: record.lastTriggeredOn,
        };
      }
      return acc;
    }, {});
  } catch (error) {
    console.warn('Failed to load task notification state', error);
    return {};
  }
}

async function saveNotificationState(state: NotificationState): Promise<void> {
  try {
    await AsyncStorage.setItem(TRACKING_STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn('Failed to persist task notification state', error);
  }
}

async function cancelNotification(notificationId: string | null): Promise<void> {
  if (!notificationId) {
    return;
  }

  try {
    await Notifications.cancelScheduledNotificationAsync(notificationId);
  } catch (error) {
    console.warn('Failed to cancel scheduled task notification', error);
  }
}

async function readStoredTasks(): Promise<SchedulableTask[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((item) => {
        if (!item || typeof item !== 'object') {
          return null;
        }
        const candidate = item as Record<string, unknown>;
        const id = typeof candidate.id === 'string' ? candidate.id : null;
        const title = typeof candidate.title === 'string' ? candidate.title : '';
        const startTime = typeof candidate.startTime === 'string' ? candidate.startTime : '';
        const endTime = typeof candidate.endTime === 'string' ? candidate.endTime : '';

        if (!id || !startTime || !endTime) {
          return null;
        }

        return {
          id,
          title,
          startTime,
          endTime,
        };
      })
      .filter((item): item is SchedulableTask => item !== null);
  } catch (error) {
    console.warn('Failed to read stored tasks', error);
    return [];
  }
}

async function scheduleNotificationForDate(
  task: SchedulableTask,
  targetDate: Date
): Promise<string> {
  const trigger: DateTriggerInput = {
    type: Notifications.SchedulableTriggerInputTypes.DATE,
    date: targetDate.getTime(),
    ...(Platform.OS === 'android'
      ? {
          channelId: REMINDER_CHANNEL_ID,
        }
      : {}),
  };

  return Notifications.scheduleNotificationAsync({
    content: buildNotificationContent(task),
    trigger,
  });
}

async function ensureTaskDefinition() {
  if (taskDefined) {
    return;
  }

  try {
    TaskManager.defineTask(BACKGROUND_TASK_NAME, async () => {
      const result = await runBackgroundFetch();
      return result;
    });
    taskDefined = true;
  } catch (error) {
    // Suppress duplicate definition errors when Fast Refresh reloads the module.
    const message = error instanceof Error ? error.message : `${error}`;
    if (message.includes('has already been registered')) {
      taskDefined = true;
      return;
    }
    console.warn('Failed to define background task', error);
  }
}

async function runBackgroundFetch(): Promise<BackgroundFetch.BackgroundFetchResult> {
  const tasks = await readStoredTasks();
  const tracking = await loadNotificationState();
  const now = new Date();
  const seenTaskIds = new Set<string>();
  let stateChanged = false;
  let triggeredNotification = false;

  // Clean up entries for tasks that no longer exist.
  for (const [taskId, record] of Object.entries(tracking)) {
    if (record.scheduledTimestamp && record.scheduledTimestamp < now.getTime() - 48 * 60 * 60 * 1000) {
      // Drop stale timestamps beyond two days to keep the state lean.
      record.scheduledTimestamp = null;
      stateChanged = true;
    }
  }

  const permissions = await Notifications.getPermissionsAsync();
  const canNotify =
    permissions.granted ||
    permissions.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL ||
    permissions.ios?.status === Notifications.IosAuthorizationStatus.AUTHORIZED;

  for (const task of tasks) {
    seenTaskIds.add(task.id);
    const record = tracking[task.id] ?? {
      notificationId: null,
      scheduledTimestamp: null,
      lastTriggeredOn: null,
    };

    const todayOccurrence = computeOccurrenceForDay(task.startTime, now);
    const nextOccurrence = computeNextOccurrence(task.startTime, now);

    if (!todayOccurrence || !nextOccurrence) {
      if (record.notificationId) {
        await cancelNotification(record.notificationId);
        stateChanged = true;
      }
      delete tracking[task.id];
      continue;
    }

    // Mark notifications that should already have fired as delivered.
    if (
      record.scheduledTimestamp &&
      record.scheduledTimestamp <= now.getTime()
    ) {
      const deliveredKey = formatDayKey(new Date(record.scheduledTimestamp));
      if (record.lastTriggeredOn !== deliveredKey) {
        record.lastTriggeredOn = deliveredKey;
        stateChanged = true;
      }
      if (record.scheduledTimestamp <= now.getTime()) {
        record.notificationId = null;
        record.scheduledTimestamp = null;
        stateChanged = true;
      }
    }

    if (canNotify && now.getTime() >= todayOccurrence.getTime()) {
      const todayKey = formatDayKey(todayOccurrence);
      if (record.lastTriggeredOn !== todayKey) {
        try {
          await Notifications.scheduleNotificationAsync({
            content: buildNotificationContent(task),
            trigger: null,
          });
          record.lastTriggeredOn = todayKey;
          triggeredNotification = true;
          stateChanged = true;
        } catch (error) {
          console.warn('Failed to deliver immediate task notification', error);
        }
      }
    }

    if (canNotify) {
      const targetDate =
        now.getTime() >= todayOccurrence.getTime() ? nextOccurrence : todayOccurrence;
      const targetTimestamp = targetDate.getTime();

      if (record.notificationId && record.scheduledTimestamp !== targetTimestamp) {
        await cancelNotification(record.notificationId);
        record.notificationId = null;
        record.scheduledTimestamp = null;
        stateChanged = true;
      }

      if (!record.notificationId) {
        try {
          const notificationId = await scheduleNotificationForDate(task, targetDate);
          record.notificationId = notificationId;
          record.scheduledTimestamp = targetTimestamp;
          stateChanged = true;
        } catch (error) {
          console.warn('Failed to schedule task notification', error);
        }
      }
    }

    tracking[task.id] = record;
  }

  for (const [taskId, record] of Object.entries(tracking)) {
    if (!seenTaskIds.has(taskId)) {
      await cancelNotification(record.notificationId);
      delete tracking[taskId];
      stateChanged = true;
    }
  }

  if (stateChanged) {
    await saveNotificationState(tracking);
  }

  if (triggeredNotification || stateChanged) {
    return BackgroundFetch.BackgroundFetchResult.NewData;
  }

  return BackgroundFetch.BackgroundFetchResult.NoData;
}

export async function registerBackgroundTask(): Promise<void> {
  await ensureTaskDefinition();

  const status = await BackgroundFetch.getStatusAsync();
  if (status === BackgroundFetch.BackgroundFetchStatus.Restricted) {
    console.warn('Background fetch is restricted on this device.');
  } else if (status === BackgroundFetch.BackgroundFetchStatus.Denied) {
    console.warn('Background fetch is denied. Consider enabling it in settings.');
  }

  const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_TASK_NAME);
  if (isRegistered) {
    return;
  }

  try {
    await BackgroundFetch.registerTaskAsync(BACKGROUND_TASK_NAME, {
      minimumInterval: FIFTEEN_MINUTES_IN_SECONDS,
      stopOnTerminate: false,
      startOnBoot: true,
    });
  } catch (error) {
    console.warn('Failed to register task scheduler background fetch', error);
  }
}

export async function scheduleTaskNotification(task: SchedulableTask): Promise<void> {
  const permissionGranted = await ensureNotificationPermissions();
  const tracking = await loadNotificationState();
  const existing = tracking[task.id];

  if (existing && existing.notificationId) {
    await cancelNotification(existing.notificationId);
    existing.notificationId = null;
    existing.scheduledTimestamp = null;
  }

  if (!permissionGranted) {
    tracking[task.id] = existing ?? {
      notificationId: null,
      scheduledTimestamp: null,
      lastTriggeredOn: null,
    };
    await saveNotificationState(tracking);
    return;
  }

  const nextOccurrence = computeNextOccurrence(task.startTime);
  if (!nextOccurrence) {
    if (existing) {
      delete tracking[task.id];
      await saveNotificationState(tracking);
    }
    return;
  }

  try {
    const notificationId = await scheduleNotificationForDate(task, nextOccurrence);
    tracking[task.id] = {
      notificationId,
      scheduledTimestamp: nextOccurrence.getTime(),
      lastTriggeredOn: existing?.lastTriggeredOn ?? null,
    };
    await saveNotificationState(tracking);
  } catch (error) {
    console.warn('Failed to schedule task start notification', error);
  }
}

export async function cancelScheduledTaskNotification(taskId: string): Promise<void> {
  const tracking = await loadNotificationState();
  const record = tracking[taskId];
  if (!record) {
    return;
  }

  await cancelNotification(record.notificationId);
  delete tracking[taskId];
  await saveNotificationState(tracking);
}
