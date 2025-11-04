import AsyncStorage from '@react-native-async-storage/async-storage';
import DateTimePicker, {
  DateTimePickerAndroid,
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import { useFocusEffect } from '@react-navigation/native';
import * as Notifications from 'expo-notifications';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { LiveTaskNotification } from '@/components/live-task-notification';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useThemeColor } from '@/hooks/use-theme-color';
import {
  cancelScheduledTaskNotification,
  registerBackgroundTask,
  scheduleTaskNotification,
} from '@/lib/backgroundTasks';
import {
  ensureNotificationPermissions,
  LIVE_TASK_CHANNEL_ID,
} from '@/lib/notifications';
import { cancelAllTaskAlerts, cancelTaskAlerts, scheduleTaskAlerts } from '@/lib/task-alerts';

type AlertType = 'Notification' | 'Alarm';

type Task = {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  alertType: AlertType;
  reminders: number[];
};

type TaskDraft = {
  id?: string;
  title: string;
  startTime: string;
  endTime: string;
  alertType: AlertType;
  reminders: number[];
};

const STORAGE_KEY = 'schedule.tasks';
const SETTINGS_STORAGE_KEY = 'settings.alertType';
const FALLBACK_ALERT_TYPE: AlertType = 'Notification';
const LIVE_NOTIFICATION_REQUEST_ID = 'live-task-status';

const defaultTasks: Task[] = [
  {
    id: 'sleep',
    title: 'Sleep',
    startTime: '10:00 PM',
    endTime: '6:00 AM',
    alertType: 'Alarm',
    reminders: [30],
  },
  {
    id: 'wake',
    title: 'Wake Up',
    startTime: '6:00 AM',
    endTime: '6:15 AM',
    alertType: 'Notification',
    reminders: [0],
  },
];

const emptyDraft: TaskDraft = {
  title: '',
  startTime: '',
  endTime: '',
  alertType: FALLBACK_ALERT_TYPE,
  reminders: [],
};

const timePattern = /^(0?[1-9]|1[0-2]):([0-5]\d)\s?(AM|PM)$/i;

function isAlertType(value: unknown): value is AlertType {
  return value === 'Notification' || value === 'Alarm';
}

function normalizeTime(value: string) {
  const trimmed = value.trim().toUpperCase();
  const match = trimmed.match(/^(\d{1,2}):([0-5]\d)\s?(AM|PM)$/);

  if (!match) {
    return trimmed;
  }

  let hour = parseInt(match[1], 10);
  const minute = match[2];
  const period = match[3];

  if (Number.isNaN(hour) || hour <= 0) {
    hour = 12;
  } else if (hour > 12) {
    hour = ((hour - 1) % 12) + 1;
  }

  return `${hour}:${minute} ${period}`;
}

function convert24HourTo12Hour(value: string) {
  const trimmed = value.trim();
  const match = trimmed.match(/^([01]\d|2[0-3]):([0-5]\d)$/);

  if (!match) {
    return normalizeTime(trimmed);
  }

  const hour24 = parseInt(match[1], 10);
  const minute = match[2];
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 || 12;

  return `${hour12}:${minute} ${period}`;
}

function isValidTime(value: string) {
  return timePattern.test(value.trim());
}

function createId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseTimeString(value: string) {
  const base = new Date();
  base.setSeconds(0, 0);

  const match = value.trim().toUpperCase().match(/^(\d{1,2}):([0-5]\d)\s?(AM|PM)$/);
  if (!match) {
    return base;
  }

  const hour = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  const period = match[3] === 'PM' ? 'PM' : 'AM';

  let hours24 = hour % 12;
  if (period === 'PM') {
    hours24 += 12;
  } else if (hour === 12) {
    hours24 = 0;
  }

  base.setHours(hours24, minutes, 0, 0);
  return base;
}

function getTimeSortValue(value: string) {
  const match = value.trim().toUpperCase().match(/^(\d{1,2}):([0-5]\d)\s?(AM|PM)$/);
  if (!match) {
    return Number.POSITIVE_INFINITY;
  }

  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  const period = match[3];

  let hours24 = hours % 12;
  if (period === 'PM') {
    hours24 += 12;
  } else if (hours === 12) {
    hours24 = 0;
  }

  return hours24 * 60 + minutes;
}

function sortTasksByStartTime(list: Task[]) {
  return [...list].sort((a, b) => {
    const aValue = getTimeSortValue(a.startTime);
    const bValue = getTimeSortValue(b.startTime);

    if (aValue === bValue) {
      return a.title.localeCompare(b.title);
    }

    return aValue - bValue;
  });
}

function formatTimeFromDate(date: Date) {
  const hours24 = date.getHours();
  const minutes = date.getMinutes();
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hour12 = hours24 % 12 || 12;
  const paddedMinutes = minutes.toString().padStart(2, '0');

  return `${hour12}:${paddedMinutes} ${period}`;
}

type TaskWindow = {
  start: Date;
  end: Date;
};

type LiveTaskState =
  | { status: 'none' }
  | {
      status: 'active' | 'upcoming';
      task: Task;
      window: TaskWindow;
      totalMs: number;
      elapsedMs: number;
      remainingMs: number;
      availableMs: number;
      progress: number;
    };

function resolveTaskWindow(task: Task, reference: Date): TaskWindow | null {
  if (!task.startTime || !task.endTime) {
    return null;
  }

  const start = parseTimeString(task.startTime);
  const end = parseTimeString(task.endTime);

  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
    return null;
  }

  const windowStart = new Date(start);
  const windowEnd = new Date(end);
  const crossesMidnight = windowEnd <= windowStart;

  if (crossesMidnight) {
    const referenceMinutes = reference.getHours() * 60 + reference.getMinutes();
    const endMinutes = windowEnd.getHours() * 60 + windowEnd.getMinutes();

    if (referenceMinutes < endMinutes) {
      windowStart.setDate(windowStart.getDate() - 1);
    } else {
      windowEnd.setDate(windowEnd.getDate() + 1);
    }
  }

  if (windowEnd <= windowStart) {
    windowEnd.setDate(windowEnd.getDate() + 1);
  }

  while (windowEnd <= reference) {
    windowStart.setDate(windowStart.getDate() + 1);
    windowEnd.setDate(windowEnd.getDate() + 1);
  }

  return { start: windowStart, end: windowEnd };
}

function formatDurationShort(ms: number) {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }

  if (minutes > 0) {
    return `${minutes}m`;
  }

  const seconds = Math.max(0, Math.floor((ms % 60000) / 1000));
  return `${seconds}s`;
}

function formatDurationClock(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const paddedMinutes = minutes.toString().padStart(hours > 0 ? 2 : 1, '0');
  const paddedSeconds = seconds.toString().padStart(2, '0');

  if (hours > 0) {
    return `${hours}:${paddedMinutes}:${paddedSeconds}`;
  }

  return `${minutes}:${paddedSeconds}`;
}

function formatNotificationTime(value: Date) {
  return value.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function computeLiveTaskState(tasks: Task[], reference: Date): LiveTaskState {
  if (tasks.length === 0) {
    return { status: 'none' };
  }

  let activeCandidate: LiveTaskState | null = null;
  let upcomingCandidate: LiveTaskState | null = null;

  tasks.forEach((task) => {
    const window = resolveTaskWindow(task, reference);
    if (!window) {
      return;
    }

    const totalMs = window.end.getTime() - window.start.getTime();
    if (totalMs <= 0) {
      return;
    }

    const elapsedMs = Math.max(0, reference.getTime() - window.start.getTime());
    const remainingMs = Math.max(0, window.end.getTime() - reference.getTime());
    const progress = Math.min(1, Math.max(0, elapsedMs / totalMs));
    const isActive = window.start.getTime() <= reference.getTime() && reference.getTime() < window.end.getTime();

    const nextState: LiveTaskState = {
      status: isActive ? 'active' : 'upcoming',
      task,
      window,
      totalMs,
      elapsedMs,
      remainingMs,
      availableMs: isActive ? remainingMs : window.start.getTime() - reference.getTime(),
      progress,
    };

    if (isActive) {
      if (!activeCandidate || nextState.window.start < activeCandidate.window.start) {
        activeCandidate = nextState;
      }
    } else {
      if (!upcomingCandidate || nextState.window.start < upcomingCandidate.window.start) {
        upcomingCandidate = nextState;
      }
    }
  });

  return activeCandidate ?? upcomingCandidate ?? { status: 'none' };
}

function normalizeTask(draft: TaskDraft, defaultAlertType: AlertType = FALLBACK_ALERT_TYPE): Task {
  const title = draft.title.trim();
  const startTime = normalizeTime(draft.startTime);
  const endTime = normalizeTime(draft.endTime);
  const alertType = isAlertType(draft.alertType) ? draft.alertType : defaultAlertType;
  const reminders = Array.from(
    new Set(
      (draft.reminders ?? [])
        .map((value) => Math.round(value))
        .filter((value) => Number.isFinite(value) && value >= 0)
    )
  ).sort((a, b) => a - b);

  return {
    id: draft.id ?? createId(),
    title,
    startTime,
    endTime,
    alertType,
    reminders,
  };
}

function parseReminderValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const normalized = Math.round(value);
    return normalized >= 0 ? normalized : null;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized.includes('at start')) {
      return 0;
    }

    const match = normalized.match(/(-?\d+)/);
    if (!match) {
      return null;
    }
    const parsed = Number.parseInt(match[1], 10);
    return Number.isNaN(parsed) || parsed < 0 ? null : parsed;
  }

  return null;
}

function coerceTask(entry: unknown, defaultAlertType: AlertType): Task | null {
  if (!entry || typeof entry !== 'object') {
    return null;
  }

  const source = entry as Record<string, unknown>;

  const title = typeof source.title === 'string' ? source.title.trim() : '';
  if (!title) {
    return null;
  }

  const id = typeof source.id === 'string' ? source.id : createId();
  const rawStart = typeof source.startTime === 'string' ? source.startTime : '';
  const rawEnd = typeof source.endTime === 'string' ? source.endTime : '';

  const startTime = rawStart
    ? isValidTime(rawStart)
      ? normalizeTime(rawStart)
      : convert24HourTo12Hour(rawStart)
    : '';
  const endTime = rawEnd
    ? isValidTime(rawEnd)
      ? normalizeTime(rawEnd)
      : convert24HourTo12Hour(rawEnd)
    : '';

  let reminders: number[] = [];
  if (Array.isArray((source as { reminders?: unknown }).reminders)) {
    reminders = ((source as { reminders?: unknown }).reminders as unknown[])
      .map((item) => parseReminderValue(item))
      .filter((value): value is number => value !== null);
  } else if (typeof (source as { reminder?: unknown }).reminder !== 'undefined') {
    const parsed = parseReminderValue((source as { reminder?: unknown }).reminder);
    reminders = parsed !== null ? [parsed] : [];
  }

  const normalizedReminders = Array.from(new Set(reminders)).sort((a, b) => a - b);

  const alertCandidate = source.alertType;
  const alertType = isAlertType(alertCandidate) ? alertCandidate : defaultAlertType;

  return {
    id,
    title,
    startTime,
    endTime,
    alertType,
    reminders: normalizedReminders,
  };
}

function formatReminder(value: number) {
  if (value === 0) {
    return 'At start';
  }

  if (value === 1) {
    return '1 minute before';
  }

  return `${value} minutes before`;
}

function TaskEditor({
  visible,
  draft,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  draft: TaskDraft | null;
  onCancel: () => void;
  onSubmit: (task: TaskDraft) => void;
}) {
  const surface = useThemeColor({}, 'surface');
  const border = useThemeColor({}, 'border');
  const muted = useThemeColor({}, 'icon');
  const accent = useThemeColor({}, 'tint');
  const text = useThemeColor({}, 'text');
  const accentMuted = useThemeColor({}, 'accentMuted');

  const [localTask, setLocalTask] = useState<TaskDraft>(draft ? { ...draft } : { ...emptyDraft });
  const [error, setError] = useState<string | null>(null);
  const [newReminder, setNewReminder] = useState('');
  const [timePickerState, setTimePickerState] = useState<{ field: 'start' | 'end'; value: Date } | null>(null);

  useEffect(() => {
    if (visible) {
      setLocalTask(draft ? { ...draft } : { ...emptyDraft });
      setError(null);
      setNewReminder('');
      setTimePickerState(null);
    }
  }, [draft, visible]);

  const handleChange = useCallback((field: keyof TaskDraft, value: string) => {
    setLocalTask((prev) => ({
      ...prev,
      [field]: value,
    }));
  }, []);

  const applyTimeToField = useCallback(
    (field: 'start' | 'end', date: Date) => {
      const formatted = formatTimeFromDate(date);
      setLocalTask((prev) => ({
        ...prev,
        ...(field === 'start' ? { startTime: formatted } : { endTime: formatted }),
      }));
      setError(null);
    },
    []
  );

  const openTimePicker = useCallback(
    (field: 'start' | 'end') => {
      setError(null);
      const currentValue = field === 'start' ? localTask.startTime : localTask.endTime;
      const fallback = field === 'start' ? '9:00 AM' : '5:00 PM';
      const initial = parseTimeString(currentValue || fallback);

      if (Platform.OS === 'android') {
        DateTimePickerAndroid.open({
          value: initial,
          mode: 'time',
          is24Hour: false,
          onChange: (event, selectedDate) => {
            if (event.type === 'dismissed' || !selectedDate) {
              return;
            }
            applyTimeToField(field, selectedDate);
          },
        });
        return;
      }

      setTimePickerState({ field, value: initial });
    },
    [applyTimeToField, localTask.endTime, localTask.startTime]
  );

  const closeTimePicker = useCallback(() => {
    setTimePickerState(null);
  }, []);

  const handlePickerChange = useCallback(
    (_event: DateTimePickerEvent, date?: Date) => {
      if (!date) {
        return;
      }

      setTimePickerState((prev) => (prev ? { ...prev, value: new Date(date) } : prev));
    },
    []
  );

  const confirmTimePicker = useCallback(() => {
    if (!timePickerState) {
      return;
    }

    applyTimeToField(timePickerState.field, timePickerState.value);
    setTimePickerState(null);
  }, [applyTimeToField, timePickerState]);

  const handleAddReminder = useCallback(() => {
    const trimmed = newReminder.trim();
    if (!trimmed) {
      return;
    }

    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isNaN(parsed) || parsed < 0) {
      setError('Reminders must be numeric minutes (0 or higher).');
      return;
    }

    setLocalTask((prev) => {
      if (prev.reminders.includes(parsed)) {
        setError('Reminder already added.');
        return prev;
      }

      setError(null);
      return {
        ...prev,
        reminders: [...prev.reminders, parsed].sort((a, b) => a - b),
      };
    });

    setNewReminder('');
  }, [newReminder, setError]);

  const handleRemoveReminder = useCallback((index: number) => {
    setLocalTask((prev) => ({
      ...prev,
      reminders: prev.reminders.filter((_, idx) => idx !== index),
    }));
  }, []);

  const handleSave = useCallback(() => {
    if (!localTask.title.trim()) {
      setError('Give the task a name.');
      return;
    }

    if (!isValidTime(localTask.startTime)) {
      setError('Pick a start time.');
      return;
    }

    if (!isValidTime(localTask.endTime)) {
      setError('Pick an end time.');
      return;
    }

    if (!isAlertType(localTask.alertType)) {
      setError('Choose how you want to be alerted.');
      return;
    }

    setError(null);
    onSubmit(localTask);
  }, [localTask, onSubmit]);

  return (
    <>
      <Modal visible={visible} animationType="slide" transparent onRequestClose={onCancel}>
        <View style={styles.modalBackdrop}>
          <KeyboardAvoidingView
            style={styles.modalWrapper}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <View style={[styles.modalContent, { backgroundColor: surface }]}>
              <ThemedText type="subtitle" style={styles.modalTitle}>
                {draft?.id ? 'Edit task' : 'New task'}
              </ThemedText>

            <View style={styles.modalFieldGroup}>
              <ThemedText style={styles.inputLabel}>Task name</ThemedText>
              <TextInput
                style={[styles.input, { borderColor: border, color: text }]}
                placeholder="What needs to happen?"
                placeholderTextColor={muted}
                value={localTask.title}
                onChangeText={(value) => handleChange('title', value)}
                autoFocus
              />
            </View>

            <View style={styles.modalFieldRow}>
              <View style={styles.modalField}>
                <ThemedText style={styles.inputLabel}>Start</ThemedText>
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => openTimePicker('start')}
                  style={[
                    styles.input,
                    styles.timeInput,
                    { borderColor: border, backgroundColor: surface },
                  ]}>
                  <ThemedText
                    style={[
                      styles.timeValue,
                      { color: localTask.startTime ? text : muted },
                    ]}>
                    {localTask.startTime || 'Select time'}
                  </ThemedText>
                </TouchableOpacity>
              </View>
              <View style={styles.modalField}>
                <ThemedText style={styles.inputLabel}>End</ThemedText>
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => openTimePicker('end')}
                  style={[
                    styles.input,
                    styles.timeInput,
                    { borderColor: border, backgroundColor: surface },
                  ]}>
                  <ThemedText
                    style={[
                      styles.timeValue,
                      { color: localTask.endTime ? text : muted },
                    ]}>
                    {localTask.endTime || 'Select time'}
                  </ThemedText>
                </TouchableOpacity>
              </View>
            </View>

            <View style={styles.modalFieldGroup}>
              <ThemedText style={styles.inputLabel}>Alert type</ThemedText>
              <View style={styles.alertOptionRow}>
                {(['Notification', 'Alarm'] as AlertType[]).map((option) => {
                  const isActive = localTask.alertType === option;
                  return (
                    <TouchableOpacity
                      key={option}
                      onPress={() => handleChange('alertType', option)}
                      style={[
                        styles.alertOption,
                        {
                          borderColor: isActive ? accent : border,
                          backgroundColor: isActive ? accentMuted : surface,
                        },
                      ]}>
                      <ThemedText
                        type="defaultSemiBold"
                        style={[
                          styles.alertOptionLabel,
                          { color: isActive ? accent : text },
                        ]}>
                        {option}
                      </ThemedText>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <View style={styles.modalFieldGroup}>
              <ThemedText style={styles.inputLabel}>Reminders</ThemedText>
              <ThemedText style={[styles.helperText, { color: muted }]}>
                Add the moments you want nudges before the task starts.
              </ThemedText>
              <View style={styles.reminderInputRow}>
                <TextInput
                  style={[styles.input, styles.reminderInput, { borderColor: border, color: text }]}
                  placeholder="Minutes before start"
                  placeholderTextColor={muted}
                  value={newReminder}
                  onChangeText={(value) => setNewReminder(value.replace(/[^0-9]/g, ''))}
                  keyboardType="number-pad"
                />
                <TouchableOpacity
                  onPress={handleAddReminder}
                  disabled={!newReminder.trim()}
                  style={[
                    styles.reminderAddButton,
                    {
                      backgroundColor: newReminder.trim() ? accent : 'transparent',
                      borderColor: newReminder.trim() ? accent : border,
                    },
                  ]}>
                  <ThemedText
                    type="defaultSemiBold"
                    style={[
                      styles.reminderAddButtonLabel,
                      { color: newReminder.trim() ? '#fff' : muted },
                    ]}>
                    Add
                  </ThemedText>
                </TouchableOpacity>
              </View>

              {localTask.reminders.length > 0 ? (
                <View style={styles.reminderList}>
                  {localTask.reminders.map((reminder, index) => (
                    <View
                      key={`${reminder}-${index}`}
                      style={[styles.reminderRow, { borderColor: border }]}>
                      <ThemedText style={styles.reminderLabel}>
                        {formatReminder(reminder)}
                      </ThemedText>
                      <TouchableOpacity onPress={() => handleRemoveReminder(index)}>
                        <ThemedText style={[styles.reminderRemove, { color: accent }]}>
                          Remove
                        </ThemedText>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              ) : (
                <ThemedText style={[styles.helperText, { color: muted }]}>
                  No reminders yet.
                </ThemedText>
              )}
            </View>

            {error ? (
              <ThemedText style={[styles.errorText, { color: accent }]}>{error}</ThemedText>
            ) : null}

              <View style={styles.modalActions}>
                <TouchableOpacity
                  onPress={onCancel}
                  style={[styles.secondaryButton, { borderColor: border }]}>
                  <ThemedText style={[styles.secondaryButtonLabel, { color: muted }]}>
                    Cancel
                  </ThemedText>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleSave}
                  style={[styles.primaryButton, { backgroundColor: accent }]}>
                  <ThemedText type="defaultSemiBold" style={styles.primaryButtonLabel}>
                    Save
                  </ThemedText>
                </TouchableOpacity>
              </View>
            </View>
          </KeyboardAvoidingView>

          {Platform.OS === 'ios' && timePickerState ? (
            <View style={styles.pickerBackdrop} pointerEvents="auto">
              <View style={[styles.pickerCard, { backgroundColor: surface, borderColor: border }]}>
                <ThemedText type="subtitle" style={styles.pickerTitle}>
                  {timePickerState.field === 'start' ? 'Start time' : 'End time'}
                </ThemedText>
                <DateTimePicker
                  value={timePickerState.value}
                  mode="time"
                  display="spinner"
                  onChange={handlePickerChange}
                  minuteInterval={5}
                  is24Hour={false}
                />
                <View style={styles.pickerActions}>
                  <TouchableOpacity
                    onPress={closeTimePicker}
                    style={[styles.secondaryButton, styles.pickerActionButton, { borderColor: border }]}>
                    <ThemedText style={[styles.secondaryButtonLabel, { color: muted }]}>
                      Cancel
                    </ThemedText>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={confirmTimePicker}
                    style={[styles.primaryButton, styles.pickerActionButton, { backgroundColor: accent }]}>
                    <ThemedText type="defaultSemiBold" style={styles.primaryButtonLabel}>
                      Set
                    </ThemedText>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          ) : null}
        </View>
      </Modal>
    </>
  );
}

function LiveTaskPanel({ state }: { state: LiveTaskState }) {
  const surface = useThemeColor({}, 'surface');
  const border = useThemeColor({}, 'border');
  const accent = useThemeColor({}, 'tint');
  const muted = useThemeColor({}, 'icon');
  const accentMuted = useThemeColor({}, 'accentMuted');
  const text = useThemeColor({}, 'text');
  const track = useThemeColor({}, 'surfaceSubtle');

  if (state.status === 'none') {
    return (
      <View style={[styles.liveCard, { backgroundColor: surface, borderColor: border }]}>
        <ThemedText type="defaultSemiBold" style={styles.liveTitle}>
          No live tasks
        </ThemedText>
        <ThemedText style={[styles.liveHelper, { color: muted }]}>
          Your next scheduled block will appear here.
        </ThemedText>
      </View>
    );
  }

  const statusLabel = state.status === 'active' ? 'In progress' : 'Next task';
  const availableLabel = state.status === 'active' ? 'Time remaining' : 'Starts in';
  const availableValue = formatDurationShort(state.availableMs);
  const elapsedLabel = formatDurationClock(state.elapsedMs);
  const totalLabel = formatDurationClock(state.totalMs);
  const progressPercentage = Number.isFinite(state.progress)
    ? Math.min(100, Math.max(0, state.progress * 100))
    : 0;
  const progressWidth = progressPercentage <= 0 ? 0 : `${progressPercentage}%`;
  const taskTitle = state.task.title.trim() || 'Scheduled task';

  return (
    <View style={[styles.liveCard, { backgroundColor: surface, borderColor: border }]}>
      <View style={styles.liveHeader}>
        <View style={[styles.liveStatusBadge, { backgroundColor: accentMuted }]}>
          <ThemedText style={[styles.liveStatusText, { color: accent }]}>{statusLabel}</ThemedText>
        </View>
        <ThemedText style={[styles.liveTimeRange, { color: muted }]}>
          {state.task.startTime} • {state.task.endTime}
        </ThemedText>
      </View>
      <ThemedText type="subtitle" style={styles.liveTitle}>
        {taskTitle}
      </ThemedText>
      <View
        style={[
          styles.liveProgressTrack,
          { borderColor: border, backgroundColor: track },
        ]}>
        <View
          style={[
            styles.liveProgressFill,
            { backgroundColor: accent, width: progressWidth },
          ]}
        />
      </View>
      <View style={styles.liveProgressMeta}>
        <ThemedText style={[styles.liveProgressLabel, { color: muted }]}>
          Elapsed {elapsedLabel}
        </ThemedText>
        <ThemedText style={[styles.liveProgressLabel, { color: muted }]}>
          Total {totalLabel}
        </ThemedText>
      </View>
      <View style={styles.liveAvailabilityRow}>
        <ThemedText style={[styles.liveAvailabilityLabel, { color: muted }]}>
          {availableLabel}
        </ThemedText>
        <ThemedText style={[styles.liveAvailabilityValue, { color: text }]}>
          {availableValue}
        </ThemedText>
      </View>
    </View>
  );
}

function TaskCard({
  task,
  isLast,
  onEdit,
  onDelete,
}: {
  task: Task;
  isLast: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const surface = useThemeColor({}, 'surface');
  const border = useThemeColor({}, 'border');
  const muted = useThemeColor({}, 'icon');
  const accent = useThemeColor({}, 'tint');
  const connector = useThemeColor({}, 'surfaceSubtle');
  const accentMuted = useThemeColor({}, 'accentMuted');

  return (
    <View style={styles.timelineItem}>
      <View style={styles.timelineLeft}>
        <ThemedText style={styles.timelineTime}>{task.startTime}</ThemedText>
        <ThemedText style={[styles.timelineDuration, { color: muted }]}>
          {task.endTime ? `to ${task.endTime}` : ''}
        </ThemedText>
      </View>

      <View style={styles.timelineContentWrapper}>
        <View style={[styles.connector, { backgroundColor: accent }]} />
        {!isLast ? (
          <View style={[styles.connectorLine, { backgroundColor: connector }]} />
        ) : null}

        <View style={[styles.timelineContent, { backgroundColor: surface, borderColor: border }]}>
          <View style={styles.timelineHeader}>
            <ThemedText type="defaultSemiBold" style={styles.timelineTitle}>
              {task.title}
            </ThemedText>
            <View style={styles.taskActions}>
              <TouchableOpacity onPress={onEdit} style={styles.linkButton}>
                <ThemedText style={[styles.linkLabel, { color: accent }]}>Edit</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity onPress={onDelete} style={styles.linkButton}>
                <ThemedText style={[styles.linkLabel, { color: muted }]}>Delete</ThemedText>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.timelineMetaRow}>
            <ThemedText style={[styles.metaLabel, { color: muted }]}>Alert</ThemedText>
            <ThemedText style={styles.metaValue}>{task.alertType}</ThemedText>
          </View>

          <View style={styles.timelineMetaStack}>
            <ThemedText style={[styles.metaLabel, { color: muted }]}>Reminders</ThemedText>
            {task.reminders.length > 0 ? (
              <View style={styles.reminderChipRow}>
                {task.reminders.map((reminder, index) => (
                  <View
                    key={`${task.id}-reminder-${index}`}
                    style={[
                      styles.reminderChip,
                      { backgroundColor: accentMuted, borderColor: accentMuted },
                    ]}>
                    <ThemedText style={[styles.reminderChipLabel, { color: accent }]}>
                      {formatReminder(reminder)}
                    </ThemedText>
                  </View>
                ))}
              </View>
            ) : (
              <ThemedText style={styles.metaValue}>—</ThemedText>
            )}
          </View>
        </View>
      </View>
    </View>
  );
}

export default function ScheduleScreen() {
  const background = useThemeColor({}, 'background');
  const accent = useThemeColor({}, 'tint');
  const muted = useThemeColor({}, 'icon');
  const border = useThemeColor({}, 'border');
  const surface = useThemeColor({}, 'surface');
  const timelineConnector = useThemeColor({}, 'surfaceSubtle');

  const [tasks, setTasks] = useState<Task[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [editorDraft, setEditorDraft] = useState<TaskDraft | null>(null);
  const [editorVisible, setEditorVisible] = useState(false);
  const [defaultAlertType, setDefaultAlertType] = useState<AlertType>(FALLBACK_ALERT_TYPE);
  const [now, setNow] = useState(() => new Date());
  const scheduledTaskSignatures = useRef<Map<string, string>>(new Map());
  const notificationSignatures = useRef<Map<string, string>>(new Map());
  const backgroundRegisteredRef = useRef(false);
  const liveNotificationSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    const intervalId = setInterval(() => {
      setNow(new Date());
    }, 1000);

    return () => {
      clearInterval(intervalId);
    };
  }, []);

  useEffect(() => {
    let isMounted = true;

    (async () => {
      try {
        const [storedAlert, rawTasks] = await Promise.all([
          AsyncStorage.getItem(SETTINGS_STORAGE_KEY),
          AsyncStorage.getItem(STORAGE_KEY),
        ]);

        if (!isMounted) {
          return;
        }

        const resolvedAlertType =
          storedAlert && isAlertType(storedAlert) ? storedAlert : FALLBACK_ALERT_TYPE;
        setDefaultAlertType(resolvedAlertType);

        if (rawTasks) {
          try {
            const parsed = JSON.parse(rawTasks);

            if (Array.isArray(parsed)) {
              const normalized = parsed
                .map((item) => coerceTask(item, resolvedAlertType))
                .filter((item): item is Task => item !== null);

              setTasks(sortTasksByStartTime(normalized.length > 0 ? normalized : defaultTasks));
            } else {
              setTasks(sortTasksByStartTime(defaultTasks));
            }
          } catch (error) {
            console.warn('Failed to parse stored schedule', error);
            setTasks(sortTasksByStartTime(defaultTasks));
          }
        } else {
          setTasks(sortTasksByStartTime(defaultTasks));
        }
      } catch (error) {
        console.warn('Failed to load schedule from storage', error);
        if (isMounted) {
          setTasks(sortTasksByStartTime(defaultTasks));
        }
      } finally {
        if (isMounted) {
          setIsLoaded(true);
        }
      }
    })();

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (!isLoaded || backgroundRegisteredRef.current) {
      return;
    }

    let isCancelled = false;

    (async () => {
      try {
        await registerBackgroundTask();
        if (!isCancelled) {
          backgroundRegisteredRef.current = true;
        }
      } catch (error) {
        console.warn('Failed to register background task after tasks loaded', error);
      }
    })();

    return () => {
      isCancelled = true;
    };
  }, [isLoaded]);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }

    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(tasks)).catch((error) => {
      console.warn('Failed to persist schedule', error);
    });
  }, [tasks, isLoaded]);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }

    const nextSignatures = new Map<string, string>();

    tasks.forEach((task) => {
      const signature = `${task.alertType}|${task.startTime}|${task.reminders.join(',')}`;
      nextSignatures.set(task.id, signature);

      const previousSignature = scheduledTaskSignatures.current.get(task.id);

      if (task.alertType === 'Notification' || task.alertType === 'Alarm') {
        if (previousSignature !== signature) {
          void scheduleTaskAlerts(task);
        }
      } else if (previousSignature) {
        void cancelTaskAlerts(task.id);
      }
    });

    scheduledTaskSignatures.current.forEach((_signature, taskId) => {
      if (!nextSignatures.has(taskId)) {
        void cancelTaskAlerts(taskId);
      }
    });

    scheduledTaskSignatures.current = nextSignatures;
  }, [tasks, isLoaded]);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }

    const nextSignatures = new Map<string, string>();

    tasks.forEach((task) => {
      if (!task.startTime || !task.endTime) {
        return;
      }

      const signature = `${task.title}|${task.startTime}|${task.endTime}`;
      nextSignatures.set(task.id, signature);

      const previousSignature = notificationSignatures.current.get(task.id);
      if (previousSignature !== signature) {
        void scheduleTaskNotification({
          id: task.id,
          title: task.title,
          startTime: task.startTime,
          endTime: task.endTime,
        });
      }
    });

    notificationSignatures.current.forEach((_signature, taskId) => {
      if (!nextSignatures.has(taskId)) {
        void cancelScheduledTaskNotification(taskId);
      }
    });

    notificationSignatures.current = nextSignatures;
  }, [tasks, isLoaded]);

  useEffect(() => {
    return () => {
      void cancelAllTaskAlerts();
      scheduledTaskSignatures.current.clear();
      notificationSignatures.current.clear();
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      let isActive = true;

      const refreshDefaultAlertType = async () => {
        try {
          const storedAlert = await AsyncStorage.getItem(SETTINGS_STORAGE_KEY);

          if (!isActive) {
            return;
          }

          if (storedAlert && isAlertType(storedAlert)) {
            setDefaultAlertType(storedAlert);
          } else {
            setDefaultAlertType(FALLBACK_ALERT_TYPE);
          }
        } catch (error) {
          console.warn('Failed to refresh alert type preference', error);
        }
      };

      refreshDefaultAlertType();

      return () => {
        isActive = false;
      };
    }, [])
  );

  const openCreateTask = useCallback(() => {
    setEditorDraft({ ...emptyDraft, alertType: defaultAlertType });
    setEditorVisible(true);
  }, [defaultAlertType]);

  const openEditTask = useCallback((task: Task) => {
    setEditorDraft({
      id: task.id,
      title: task.title,
      startTime: task.startTime,
      endTime: task.endTime,
      alertType: task.alertType,
      reminders: [...task.reminders],
    });
    setEditorVisible(true);
  }, []);

  const closeEditor = useCallback(() => {
    setEditorVisible(false);
    setEditorDraft(null);
  }, []);

  const handleSubmitTask = useCallback(
    (draft: TaskDraft) => {
      const normalized = normalizeTask(draft, defaultAlertType);

      setTasks((prev) => {
        const exists = prev.some((item) => item.id === normalized.id);
        const updated = exists
          ? prev.map((item) => (item.id === normalized.id ? normalized : item))
          : [...prev, normalized];

        return sortTasksByStartTime(updated);
      });

      closeEditor();
    },
    [closeEditor, defaultAlertType]
  );

  const handleDeleteTask = useCallback((task: Task) => {
    Alert.alert('Delete task', `Remove “${task.title}” from your schedule?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void cancelTaskAlerts(task.id);
          scheduledTaskSignatures.current.delete(task.id);
          setTasks((prev) =>
            sortTasksByStartTime(prev.filter((item) => item.id !== task.id))
          );
        },
      },
    ]);
  }, []);

  const liveTask = useMemo(() => computeLiveTaskState(tasks, now), [tasks, now]);
  const activeTaskId = liveTask.status === 'active' ? liveTask.task.id : null;
  const activeTaskTitle = liveTask.status === 'active' ? liveTask.task.title : null;
  const activeWindowStartMs =
    liveTask.status === 'active' ? liveTask.window.start.getTime() : null;
  const activeWindowEndMs =
    liveTask.status === 'active' ? liveTask.window.end.getTime() : null;
  const liveNotificationMinuteTick =
    liveTask.status === 'active' ? Math.floor(now.getTime() / 60000) : null;

  useEffect(() => {
    const clearLiveNotification = async () => {
      try {
        await Notifications.dismissNotificationAsync(LIVE_NOTIFICATION_REQUEST_ID);
      } catch {
        // ignore missing notifications
      }

      try {
        await Notifications.cancelScheduledNotificationAsync(LIVE_NOTIFICATION_REQUEST_ID);
      } catch {
        // ignore missing schedules
      }
    };

    if (
      !isLoaded ||
      !activeTaskId ||
      !activeTaskTitle ||
      activeWindowStartMs === null ||
      activeWindowEndMs === null ||
      liveNotificationMinuteTick === null
    ) {
      if (liveNotificationSignatureRef.current) {
        liveNotificationSignatureRef.current = null;
        void clearLiveNotification();
      }
      return;
    }

    const signature = `${activeTaskId}|${activeWindowStartMs}|${activeWindowEndMs}|${liveNotificationMinuteTick}`;
    if (liveNotificationSignatureRef.current === signature) {
      return;
    }
    liveNotificationSignatureRef.current = signature;

    void (async () => {
      const granted = await ensureNotificationPermissions();
      if (!granted) {
        liveNotificationSignatureRef.current = null;
        return;
      }

      const startLabel = formatNotificationTime(new Date(activeWindowStartMs));
      const endLabel = formatNotificationTime(new Date(activeWindowEndMs));
      const trimmedTitle = activeTaskTitle.trim() || 'Task';

      try {
        await Notifications.dismissNotificationAsync(LIVE_NOTIFICATION_REQUEST_ID);
      } catch {
        // ignore missing notifications
      }

      try {
        await Notifications.cancelScheduledNotificationAsync(LIVE_NOTIFICATION_REQUEST_ID);
      } catch {
        // ignore missing schedules
      }

      try {
        await Notifications.scheduleNotificationAsync({
          identifier: LIVE_NOTIFICATION_REQUEST_ID,
          content: {
            title: `${trimmedTitle} (In Progress)`,
            body: `${startLabel} - ${endLabel}`,
            sound: 'default',
            priority: Notifications.AndroidNotificationPriority.HIGH,
            data: {
              type: 'live-task',
              taskId: activeTaskId,
              startTime: startLabel,
              endTime: endLabel,
            },
            sticky: Platform.OS === 'android',
          },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
            seconds: 1,
            repeats: false,
            ...(Platform.OS === 'android' ? { channelId: LIVE_TASK_CHANNEL_ID } : {}),
          },
        });
      } catch (error) {
        liveNotificationSignatureRef.current = null;
        console.warn('Failed to present live task notification', error);
      }
    })();
  }, [
    isLoaded,
    activeTaskId,
    activeTaskTitle,
    activeWindowStartMs,
    activeWindowEndMs,
    liveNotificationMinuteTick,
  ]);

  const todayLabel = useMemo(() => {
    const formatter = new Intl.DateTimeFormat('en', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });

    return formatter.format(now);
  }, [now]);

  return (
    <>
      <ScrollView
        style={[styles.scroll, { backgroundColor: background }]}
        contentContainerStyle={styles.container}>
        <ThemedView style={styles.wrapper}>
          <View style={styles.pageHeader}>
            <View style={styles.pageHeaderCopy}>
              <ThemedText style={styles.pageLabel}>Daily rhythm</ThemedText>
              <ThemedText type="title">Your schedule blocks</ThemedText>
              <ThemedText style={[styles.pageHelper, { color: muted }]}>{todayLabel}</ThemedText>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              style={[styles.addButton, { backgroundColor: accent }]}
              onPress={openCreateTask}>
              <ThemedText type="defaultSemiBold" style={styles.addButtonLabel}>
                Add task
              </ThemedText>
            </TouchableOpacity>
          </View>

          {/* {tasks.length > 0 ? <LiveTaskPanel state={liveTask} /> : null} */}

          <View style={[styles.timeline, { borderColor: timelineConnector }]}>
            {tasks.length === 0 ? (
              <View style={[styles.emptyState, { backgroundColor: surface, borderColor: border }]}>
                <ThemedText type="subtitle">No tasks yet</ThemedText>
                <ThemedText style={[styles.emptyHelper, { color: muted }]}>
                  Start with the built-in sleep and wake slots, then add anything you need.
                </ThemedText>
              </View>
            ) : (
              tasks.map((task, index) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  isLast={index === tasks.length - 1}
                  onEdit={() => openEditTask(task)}
                  onDelete={() => handleDeleteTask(task)}
                />
              ))
            )}
          </View>
        </ThemedView>
      </ScrollView>

      <TaskEditor
        visible={editorVisible}
        draft={editorDraft}
        onCancel={closeEditor}
        onSubmit={handleSubmitTask}
      />
      {liveTask.status === 'active' ? (
        <LiveTaskNotification
          taskName={liveTask.task.title}
          startTime={liveTask.window.start}
          endTime={liveTask.window.end}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  container: {
    paddingBottom: 48,
  },
  wrapper: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 32,
    gap: 32,
  },
  pageHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  pageHeaderCopy: {
    flexShrink: 1,
    gap: 6,
  },
  pageLabel: {
    fontSize: 14,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    fontWeight: '600',
  },
  pageHelper: {
    fontSize: 15,
    lineHeight: 22,
  },
  addButton: {
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  addButtonLabel: {
    fontSize: 15,
    color: '#fff',
  },
  liveCard: {
    borderWidth: 1,
    borderRadius: 18,
    padding: 20,
    gap: 12,
  },
  liveHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  liveStatusBadge: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  liveStatusText: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  liveTimeRange: {
    fontSize: 14,
  },
  liveTitle: {
    fontSize: 18,
    fontWeight: '600',
  },
  liveProgressTrack: {
    height: 10,
    borderRadius: 6,
    borderWidth: 1,
    overflow: 'hidden',
  },
  liveProgressFill: {
    height: '100%',
    borderRadius: 5,
  },
  liveProgressMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  liveProgressLabel: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  liveAvailabilityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  liveAvailabilityLabel: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.3,
    textTransform: 'uppercase',
  },
  liveAvailabilityValue: {
    fontSize: 16,
    fontWeight: '600',
  },
  liveHelper: {
    fontSize: 15,
    lineHeight: 22,
  },
  timeline: {
    borderLeftWidth: 1,
    paddingLeft: 16,
    gap: 24,
  },
  timelineItem: {
    flexDirection: 'row',
    gap: 16,
  },
  timelineLeft: {
    width: 96,
    paddingRight: 24,
    alignItems: 'flex-end',
    gap: 4,
  },
  timelineTime: {
    fontSize: 16,
    fontWeight: '600',
  },
  timelineDuration: {
    fontSize: 13,
  },
  timelineContentWrapper: {
    flex: 1,
    position: 'relative',
  },
  connector: {
    position: 'absolute',
    top: 4,
    left: -18,
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  connectorLine: {
    position: 'absolute',
    top: 16,
    left: -12,
    width: 1,
    bottom: -24,
  },
  timelineContent: {
    borderWidth: 1,
    borderRadius: 18,
    padding: 18,
    gap: 12,
  },
  timelineHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  timelineTitle: {
    flexShrink: 1,
  },
  taskActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  linkButton: {
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  linkLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  timelineMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  metaLabel: {
    fontSize: 14,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  metaValue: {
    fontSize: 15,
  },
  timelineMetaStack: {
    gap: 8,
  },
  reminderChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  reminderChip: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: 1,
  },
  reminderChipLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  emptyState: {
    paddingVertical: 32,
    paddingHorizontal: 24,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'flex-start',
    gap: 8,
  },
  emptyHelper: {
    fontSize: 15,
    lineHeight: 22,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(9, 14, 25, 0.35)',
    justifyContent: 'center',
    paddingHorizontal: 24,
    position: 'relative',
  },
  modalWrapper: {
    flex: 1,
    justifyContent: 'center',
  },
  modalContent: {
    borderRadius: 20,
    padding: 24,
    gap: 20,
  },
  modalTitle: {
    textAlign: 'left',
  },
  modalFieldGroup: {
    gap: 8,
  },
  modalFieldRow: {
    flexDirection: 'row',
    gap: 12,
  },
  modalField: {
    flex: 1,
    gap: 8,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.3,
    textTransform: 'uppercase',
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    fontSize: 16,
  },
  helperText: {
    fontSize: 13,
    lineHeight: 18,
  },
  errorText: {
    fontSize: 14,
    fontWeight: '600',
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 12,
  },
  secondaryButton: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  secondaryButtonLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  primaryButton: {
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 18,
  },
  primaryButtonLabel: {
    color: '#fff',
    fontSize: 15,
  },
  alertOptionRow: {
    flexDirection: 'row',
    gap: 12,
  },
  alertOption: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  alertOptionLabel: {
    fontSize: 15,
  },
  reminderInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  reminderInput: {
    flex: 1,
  },
  reminderAddButton: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  reminderAddButtonLabel: {
    fontSize: 14,
  },
  reminderList: {
    gap: 8,
    marginTop: 8,
  },
  reminderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  reminderLabel: {
    fontSize: 15,
    flex: 1,
  },
  reminderRemove: {
    fontSize: 14,
    fontWeight: '600',
  },
  timeInput: {
    justifyContent: 'center',
  },
  timeValue: {
    fontSize: 16,
  },
  pickerBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(9, 14, 25, 0.45)',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  pickerCard: {
    borderRadius: 20,
    padding: 20,
    gap: 20,
    borderWidth: 1,
    alignItems: 'stretch',
  },
  pickerTitle: {
    textAlign: 'center',
  },
  pickerActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 12,
  },
  pickerActionButton: {
    minWidth: 96,
  },
});
