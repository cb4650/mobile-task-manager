import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import type { NotificationContentInput, TimeIntervalTriggerInput } from 'expo-notifications';
import { Alert, Platform, Vibration } from 'react-native';

import {
  ALARM_TONES,
  DEFAULT_ALARM_TONE_ID,
  type AlarmToneId,
  startAlarmTone,
  stopAlarmTone,
} from './alarm-tones';
import { ensureNotificationPermissions, ALARM_CHANNEL_ID, REMINDER_CHANNEL_ID } from './notifications';

export type TaskAlertType = 'Notification' | 'Alarm';

export type TaskAlertPayload = {
  id: string;
  title: string;
  startTime: string;
  alertType: TaskAlertType;
  reminders: number[];
  alarmToneId?: AlarmToneId;
};

type TimeoutHandle = ReturnType<typeof setTimeout>;

type ScheduledHandles = {
  timeouts: TimeoutHandle[];
  notifications: string[];
};

const scheduledHandles = new Map<string, ScheduledHandles>();
const toneIds = new Set(ALARM_TONES.map((tone) => tone.id));
const PREFERENCES_STORAGE_KEY = 'settings.preferences';

function parseStartTimeToToday(startTime: string): Date | null {
  const match = startTime
    .trim()
    .toUpperCase()
    .match(/^(\d{1,2}):([0-5]\d)\s?(AM|PM)$/);

  if (!match) {
    return null;
  }

  const [, rawHour, rawMinute, period] = match;
  const hour = Number.parseInt(rawHour, 10);
  const minute = Number.parseInt(rawMinute, 10);
  if (Number.isNaN(hour) || Number.isNaN(minute)) {
    return null;
  }

  const base = new Date();
  base.setSeconds(0, 0);

  let hours24 = hour % 12;
  if (period === 'PM') {
    hours24 += 12;
  } else if (hour === 12) {
    hours24 = 0;
  }

  base.setHours(hours24, minute, 0, 0);
  return base;
}

function computeReminderDate(startTime: string, offsetMinutes: number): Date | null {
  const parsedStart = parseStartTimeToToday(startTime);
  if (!parsedStart) {
    return null;
  }

  const reminderDate = new Date(parsedStart.getTime() - offsetMinutes * 60_000);
  const now = Date.now();

  while (reminderDate.getTime() <= now) {
    reminderDate.setDate(reminderDate.getDate() + 1);
  }

  return reminderDate;
}

function normaliseReminderOffsets(reminders: number[], alertType: TaskAlertType): number[] {
  const filtered = reminders
    .map((value) => Math.round(value))
    .filter((value) => Number.isFinite(value) && value >= 0);

  const unique = Array.from(new Set(filtered)).sort((a, b) => a - b);

  if (alertType === 'Alarm') {
    return [0];
  }

  return unique.length > 0 ? unique : [0];
}

function getOrCreateHandles(taskId: string): ScheduledHandles {
  let entry = scheduledHandles.get(taskId);
  if (!entry) {
    entry = { timeouts: [], notifications: [] };
    scheduledHandles.set(taskId, entry);
  }
  return entry;
}

function registerTimeout(taskId: string, timeoutId: TimeoutHandle) {
  const entry = getOrCreateHandles(taskId);
  entry.timeouts.push(timeoutId);
}

function registerNotification(taskId: string, notificationId: string) {
  const entry = getOrCreateHandles(taskId);
  entry.notifications.push(notificationId);
}

function removeTimeout(taskId: string, timeoutId: TimeoutHandle) {
  const entry = scheduledHandles.get(taskId);
  if (!entry) {
    return;
  }

  entry.timeouts = entry.timeouts.filter((value) => value !== timeoutId);
  if (entry.timeouts.length === 0 && entry.notifications.length === 0) {
    scheduledHandles.delete(taskId);
  }
}

function isAlarmToneId(value: unknown): value is AlarmToneId {
  return typeof value === 'string' && toneIds.has(value as AlarmToneId);
}

async function resolveAlarmToneId(task: TaskAlertPayload): Promise<AlarmToneId> {
  if (isAlarmToneId(task.alarmToneId)) {
    return task.alarmToneId;
  }

  try {
    const stored = await AsyncStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as { selectedTone?: unknown } | null;
      if (parsed && isAlarmToneId(parsed.selectedTone)) {
        return parsed.selectedTone;
      }
    }
  } catch (error) {
    console.warn('Failed to read alarm tone preference', error);
  }

  return DEFAULT_ALARM_TONE_ID;
}

function buildReminderMessage(minutesBefore: number) {
  if (minutesBefore <= 0) {
    return 'is starting now.';
  }

  return `starts in ${minutesBefore} minute${minutesBefore === 1 ? '' : 's'}.`;
}

function createNotificationContent(
  task: TaskAlertPayload,
  minutesBefore: number,
  toneId: AlarmToneId | null
): NotificationContentInput {
  const trimmedTitle = task.title.trim() || 'Scheduled task';

  if (task.alertType === 'Alarm') {
    return {
      title: 'Alarm',
      body: `"${trimmedTitle}" is starting now.`,
      sound: 'default',
      priority: Notifications.AndroidNotificationPriority.MAX,
      data: {
        taskId: task.id,
        alertType: task.alertType,
        toneId: toneId ?? DEFAULT_ALARM_TONE_ID,
      },
    };
  }

  return {
    title: 'Reminder',
    body: `"${trimmedTitle}" ${buildReminderMessage(minutesBefore)}`,
    sound: 'default',
    priority: Notifications.AndroidNotificationPriority.HIGH,
    data: {
      taskId: task.id,
      alertType: task.alertType,
      minutesBefore,
    },
  };
}

function triggerFallbackReminderAlert(task: TaskAlertPayload, minutesBefore: number) {
  const trimmedTitle = task.title.trim() || 'Scheduled task';
  Alert.alert('Reminder', `"${trimmedTitle}" ${buildReminderMessage(minutesBefore)}`);
}

async function triggerAlarm(task: TaskAlertPayload) {
  const title = task.title.trim() || 'Scheduled task';
  const vibrationPattern =
    Platform.OS === 'ios' ? [0, 800, 600, 800, 600, 800] : [0, 800, 400, 800, 400, 800];
  const toneId = await resolveAlarmToneId(task);

  const stopAlarm = async () => {
    Vibration.cancel();
    await stopAlarmTone().catch(() => null);
  };

  try {
    Vibration.vibrate(vibrationPattern, true);
    await startAlarmTone(toneId);
  } catch (error) {
    console.warn('Failed to start alarm tone playback', error);
  }

  let autoStopId: TimeoutHandle | null = null;
  const handleStop = () => {
    if (autoStopId) {
      clearTimeout(autoStopId);
      autoStopId = null;
    }
    void stopAlarm();
  };

  Alert.alert(
    'Alarm',
    `"${title}" is starting now.`,
    [
      {
        text: 'Stop',
        style: 'destructive',
        onPress: handleStop,
      },
    ],
    { cancelable: false }
  );

  autoStopId = setTimeout(handleStop, 30_000);
}

async function scheduleNotification(
  task: TaskAlertPayload,
  minutesBefore: number,
  toneId: AlarmToneId | null,
  delayMs: number
) {
  const seconds = Math.max(1, Math.ceil(delayMs / 1000));
  const trigger: TimeIntervalTriggerInput = {
    seconds,
    repeats: false,
    ...(Platform.OS === 'android'
      ? {
          channelId: task.alertType === 'Alarm' ? ALARM_CHANNEL_ID : REMINDER_CHANNEL_ID,
        }
      : {}),
  };

  try {
    const notificationId = await Notifications.scheduleNotificationAsync({
      content: createNotificationContent(task, minutesBefore, toneId),
      trigger,
    });
    registerNotification(task.id, notificationId);
  } catch (error) {
    console.warn('Failed to schedule notification', error);
  }
}

export async function scheduleTaskAlerts(task: TaskAlertPayload): Promise<void> {
  await cancelTaskAlerts(task.id);

  const offsets = normaliseReminderOffsets(task.reminders, task.alertType);
  if (offsets.length === 0) {
    return;
  }

  const hasNotificationPermission = await ensureNotificationPermissions();

  for (const offset of offsets) {
    const target = computeReminderDate(task.startTime, offset);
    if (!target) {
      continue;
    }

    const delay = target.getTime() - Date.now();
    if (delay <= 0) {
      continue;
    }

    if (hasNotificationPermission) {
      const toneForNotification = task.alertType === 'Alarm' ? await resolveAlarmToneId(task) : null;
      await scheduleNotification(task, offset, toneForNotification, delay);
    }

    if (task.alertType === 'Alarm') {
      const timeoutId = setTimeout(() => {
        removeTimeout(task.id, timeoutId);
        void triggerAlarm(task);
      }, delay);
      registerTimeout(task.id, timeoutId);
    } else if (!hasNotificationPermission) {
      const timeoutId = setTimeout(() => {
        removeTimeout(task.id, timeoutId);
        triggerFallbackReminderAlert(task, offset);
      }, delay);
      registerTimeout(task.id, timeoutId);
    }
  }
}

export async function cancelTaskAlerts(taskId: string): Promise<void> {
  const entry = scheduledHandles.get(taskId);
  if (!entry) {
    return;
  }

  entry.timeouts.forEach((timeoutId) => {
    clearTimeout(timeoutId);
  });

  await Promise.all(
    entry.notifications.map((notificationId) =>
      Notifications.cancelScheduledNotificationAsync(notificationId).catch((error) => {
        console.warn('Failed to cancel scheduled notification', error);
      })
    )
  );

  scheduledHandles.delete(taskId);
  Vibration.cancel();
  await stopAlarmTone().catch(() => null);
}

export async function cancelAllTaskAlerts(): Promise<void> {
  const cancellations: Promise<void>[] = [];

  scheduledHandles.forEach((entry, taskId) => {
    entry.timeouts.forEach((timeoutId) => {
      clearTimeout(timeoutId);
    });

    entry.notifications.forEach((notificationId) => {
      cancellations.push(
        Notifications.cancelScheduledNotificationAsync(notificationId).catch((error) => {
          console.warn('Failed to cancel scheduled notification', error);
        })
      );
    });
    scheduledHandles.delete(taskId);
  });

  if (cancellations.length > 0) {
    await Promise.all(cancellations);
  }

  Vibration.cancel();
  await stopAlarmTone().catch(() => null);
}
