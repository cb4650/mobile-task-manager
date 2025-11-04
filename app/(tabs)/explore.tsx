import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, TextInput, TouchableOpacity, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useThemeColor } from '@/hooks/use-theme-color';
import {
  ALARM_TONES,
  DEFAULT_ALARM_TONE_ID,
  type AlarmToneId,
  playTonePreview,
} from '@/lib/alarm-tones';

type AlertOptionId = 'Notification' | 'Alarm';

type AlertOption = {
  id: AlertOptionId;
  label: string;
  description: string;
};

const alertTypes: AlertOption[] = [
  {
    id: 'Notification',
    label: 'Notification',
    description: 'Sends a single push notification.',
  },
  {
    id: 'Alarm',
    label: 'Alarm',
    description: 'Escalates with repeat alerts until dismissed.',
  },
];

const ALERT_TYPE_STORAGE_KEY = 'settings.alertType';
const PREFERENCES_STORAGE_KEY = 'settings.preferences';

type SettingsState = {
  reminders: number[];
  alertType: AlertOptionId;
  selectedTone: AlarmToneId;
};

const DEFAULT_SETTINGS: SettingsState = {
  reminders: [15, 30],
  alertType: 'Notification',
  selectedTone: DEFAULT_ALARM_TONE_ID,
};

function isAlertOptionId(value: unknown): value is AlertOptionId {
  return value === 'Notification' || value === 'Alarm';
}

const alarmToneIds = new Set(ALARM_TONES.map((tone) => tone.id));

function sanitizeReminders(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [...DEFAULT_SETTINGS.reminders];
  }

  const normalized = value
    .map((entry) => {
      if (typeof entry === 'number' && Number.isFinite(entry)) {
        return Math.round(entry);
      }
      const parsed = Number.parseInt(String(entry).trim(), 10);
      return Number.isFinite(parsed) ? Math.round(parsed) : undefined;
    })
    .filter((entry): entry is number => typeof entry === 'number' && entry > 0);

  return Array.from(new Set(normalized)).sort((a, b) => a - b);
}

function SectionTitle({ title, helper }: { title: string; helper?: string }) {
  const muted = useThemeColor({}, 'icon');
  return (
    <View style={styles.sectionTitle}>
      <ThemedText type="defaultSemiBold" style={styles.sectionTitleLabel}>
        {title}
      </ThemedText>
      {helper ? <ThemedText style={[styles.sectionHelper, { color: muted }]}>{helper}</ThemedText> : null}
    </View>
  );
}

export default function SettingsScreen() {
  const background = useThemeColor({}, 'background');
  const surface = useThemeColor({}, 'surface');
  const border = useThemeColor({}, 'border');
  const accent = useThemeColor({}, 'tint');
  const accentMuted = useThemeColor({}, 'accentMuted');
  const muted = useThemeColor({}, 'icon');
  const textColor = useThemeColor({}, 'text');

  const [isHydrated, setIsHydrated] = useState(false);
  const [reminderInput, setReminderInput] = useState('');
  const [reminders, setReminders] = useState<number[]>(() => [...DEFAULT_SETTINGS.reminders]);
  const [selectedAlertType, setSelectedAlertType] = useState<AlertOptionId>(DEFAULT_SETTINGS.alertType);
  const [selectedTone, setSelectedTone] = useState<AlarmToneId>(DEFAULT_SETTINGS.selectedTone);

  useEffect(() => {
    let isMounted = true;

    (async () => {
      try {
        const [storedPreferences, storedAlertType] = await Promise.all([
          AsyncStorage.getItem(PREFERENCES_STORAGE_KEY),
          AsyncStorage.getItem(ALERT_TYPE_STORAGE_KEY),
        ]);

        if (!isMounted) {
          return;
        }

        if (storedPreferences) {
          try {
            const parsed = JSON.parse(storedPreferences) as Partial<SettingsState> | null;
            if (parsed && typeof parsed === 'object') {
              const nextAlertType = isAlertOptionId(parsed.alertType)
                ? parsed.alertType
                : isAlertOptionId(storedAlertType)
                ? storedAlertType
                : DEFAULT_SETTINGS.alertType;
              const nextReminders = sanitizeReminders(parsed.reminders);
              const nextTone =
                typeof parsed.selectedTone === 'string' && alarmToneIds.has(parsed.selectedTone)
                  ? (parsed.selectedTone as AlarmToneId)
                  : DEFAULT_SETTINGS.selectedTone;

              setSelectedAlertType(nextAlertType);
              setReminders(nextReminders);
              setSelectedTone(nextTone);
            }
          } catch (error) {
            console.warn('Failed to parse stored settings', error);
          }
        } else if (isAlertOptionId(storedAlertType)) {
          setSelectedAlertType(storedAlertType);
        }
      } catch (error) {
        console.warn('Failed to load settings from storage', error);
      } finally {
        if (isMounted) {
          setIsHydrated(true);
        }
      }
    })();

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }

    const payload: SettingsState = {
      reminders,
      alertType: selectedAlertType,
      selectedTone,
    };

    AsyncStorage.multiSet([
      [PREFERENCES_STORAGE_KEY, JSON.stringify(payload)],
      [ALERT_TYPE_STORAGE_KEY, selectedAlertType],
    ]).catch((error) => {
      console.warn('Failed to persist settings', error);
    });
  }, [isHydrated, reminders, selectedAlertType, selectedTone]);

  const handleAddReminder = () => {
    const parsed = parseInt(reminderInput.trim(), 10);
    if (Number.isNaN(parsed) || parsed <= 0) {
      Alert.alert('Enter minutes', 'Please provide a positive number of minutes.');
      return;
    }

    setReminders((prev) => {
      if (prev.includes(parsed)) {
        return prev;
      }
      return [...prev, parsed].sort((a, b) => a - b);
    });
    setReminderInput('');
  };

  const handleRemoveReminder = (value: number) => {
    setReminders((prev) => prev.filter((item) => item !== value));
  };

  const handlePreviewTone = (toneId: AlarmToneId) => {
    void playTonePreview(toneId);
  };

  const canAddReminder = reminderInput.trim().length > 0;

  return (
    <ScrollView style={[styles.scroll, { backgroundColor: background }]} contentContainerStyle={styles.container}>
      <ThemedView style={styles.wrapper}>
        <View style={styles.header}>
          <ThemedText type="title">Reminder settings</ThemedText>
          <ThemedText style={[styles.helperText, { color: muted }]}>
            Keep things tidy by deciding how often and how loudly you want to be reminded.
          </ThemedText>
        </View>

        <View style={[styles.card, { backgroundColor: surface, borderColor: border }]}>
          <SectionTitle title="Reminder timings" helper="Add one or more minute offsets" />
          <View style={styles.inputRow}>
            <TextInput
              value={reminderInput}
              onChangeText={setReminderInput}
              keyboardType="number-pad"
              placeholder="Minutes before event"
              placeholderTextColor={muted}
              style={[styles.input, { borderColor: border, color: textColor }]}
            />
            <TouchableOpacity
              style={[
                styles.primaryButton,
                {
                  backgroundColor: accent,
                  opacity: canAddReminder ? 1 : 0.5,
                },
              ]}
              onPress={handleAddReminder}
              disabled={!canAddReminder}
              activeOpacity={0.85}>
              <ThemedText style={[styles.primaryButtonLabel, { color: '#FFFFFF' }]}>Add</ThemedText>
            </TouchableOpacity>
          </View>
          {reminders.length > 0 ? (
            <View style={styles.chipRow}>
              {reminders.map((value) => (
                <View key={value} style={[styles.chip, { backgroundColor: accentMuted }]}>
                  <ThemedText style={[styles.chipLabel, { color: accent }]}>{value} min before</ThemedText>
                  <TouchableOpacity onPress={() => handleRemoveReminder(value)} hitSlop={12}>
                    <ThemedText style={[styles.removeLabel, { color: accent }]}>✕</ThemedText>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          ) : (
            <ThemedText style={[styles.emptyState, { color: muted }]}>No reminders added yet.</ThemedText>
          )}
        </View>

        <View style={[styles.card, { backgroundColor: surface, borderColor: border }]}>
          <SectionTitle title="Alert type" helper="Choose how the reminder should arrive" />
          <View style={styles.segmentRow}>
            {alertTypes.map((type) => {
              const isActive = type.id === selectedAlertType;
              return (
                <TouchableOpacity
                  key={type.id}
                  style={[
                    styles.segment,
                    {
                      borderColor: isActive ? accent : border,
                      backgroundColor: isActive ? accentMuted : surface,
                    },
                  ]}
                  activeOpacity={0.85}
                  onPress={() => setSelectedAlertType(type.id)}>
                  <ThemedText type="defaultSemiBold">{type.label}</ThemedText>
                  <ThemedText style={[styles.segmentHelper, { color: muted }]}>{type.description}</ThemedText>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        <View style={[styles.card, { backgroundColor: surface, borderColor: border }]}>
          <SectionTitle title="Alarm tone" helper="Pick a preset and preview it" />
          <View style={styles.toneList}>
            {ALARM_TONES.map((tone) => {
              const isSelected = tone.id === selectedTone;
              return (
                <View
                  key={tone.id}
                  style={[
                    styles.toneRow,
                    {
                      borderColor: isSelected ? accent : border,
                      backgroundColor: isSelected ? accentMuted : surface,
                    },
                  ]}>
                  <View style={styles.toneCopy}>
                    <ThemedText type="defaultSemiBold">{tone.name}</ThemedText>
                    <ThemedText style={[styles.toneMeta, { color: muted }]}>
                      {tone.length} • {tone.mood}
                    </ThemedText>
                  </View>
                  <View style={styles.toneActions}>
                    <TouchableOpacity
                      style={[styles.previewButton, { borderColor: border }]}
                      activeOpacity={0.85}
                      onPress={() => handlePreviewTone(tone.id)}>
                      <ThemedText style={[styles.previewLabel, { color: accent }]}>Preview</ThemedText>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.selectButton,
                        { backgroundColor: isSelected ? accent : accentMuted },
                      ]}
                      activeOpacity={0.85}
                      onPress={() => setSelectedTone(tone.id)}>
                      <ThemedText
                        style={[
                          styles.selectLabel,
                          { color: isSelected ? '#FFFFFF' : accent },
                        ]}>
                        {isSelected ? 'Selected' : 'Use'}
                      </ThemedText>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      </ThemedView>
    </ScrollView>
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
    gap: 24,
    paddingHorizontal: 20,
    paddingTop: 32,
    paddingBottom: 24,
  },
  header: {
    gap: 8,
  },
  helperText: {
    fontSize: 15,
    lineHeight: 22,
  },
  card: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 20,
    gap: 16,
  },
  sectionTitle: {
    gap: 4,
  },
  sectionTitleLabel: {
    fontSize: 16,
  },
  sectionHelper: {
    fontSize: 14,
    lineHeight: 20,
  },
  inputRow: {
    flexDirection: 'row',
    gap: 12,
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
  },
  primaryButton: {
    borderRadius: 14,
    paddingHorizontal: 18,
    paddingVertical: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  primaryButtonLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  chipLabel: {
    fontSize: 14,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  removeLabel: {
    fontSize: 16,
    fontWeight: '600',
  },
  emptyState: {
    fontSize: 14,
    lineHeight: 20,
  },
  segmentRow: {
    gap: 12,
  },
  segment: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
    gap: 6,
  },
  segmentHelper: {
    fontSize: 14,
    lineHeight: 20,
  },
  toneList: {
    gap: 12,
  },
  toneRow: {
    borderWidth: 1,
    borderRadius: 18,
    padding: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
  },
  toneCopy: {
    flex: 1,
    gap: 4,
  },
  toneMeta: {
    fontSize: 14,
    lineHeight: 20,
  },
  toneActions: {
    flexDirection: 'row',
    gap: 10,
  },
  previewButton: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  previewLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  selectButton: {
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  selectLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
});
