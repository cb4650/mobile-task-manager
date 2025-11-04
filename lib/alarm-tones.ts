import { Audio, InterruptionModeAndroid, InterruptionModeIOS } from 'expo-av';

export type AlarmToneId = 'focus-pulse' | 'signal-glass' | 'deep-wake';

export type AlarmToneDefinition = {
  id: AlarmToneId;
  name: string;
  length: string;
  mood: string;
  asset: number;
};

export const ALARM_TONES: AlarmToneDefinition[] = [
  {
    id: 'focus-pulse',
    name: 'Focus Pulse',
    length: '11s',
    mood: 'Bright',
    asset: require('../assets/audio/focus-pulse.wav'),
  },
  {
    id: 'signal-glass',
    name: 'Signal Glass',
    length: '9s',
    mood: 'Neutral',
    asset: require('../assets/audio/signal-glass.wav'),
  },
  {
    id: 'deep-wake',
    name: 'Deep Wake',
    length: '13s',
    mood: 'Bold',
    asset: require('../assets/audio/deep-wake.wav'),
  },
];

export const DEFAULT_ALARM_TONE_ID: AlarmToneId = 'focus-pulse';

const toneMap = new Map(ALARM_TONES.map((tone) => [tone.id, tone]));

let activeAlarmSound: Audio.Sound | null = null;
let previewSound: Audio.Sound | null = null;

function getToneAsset(id: AlarmToneId): number {
  const tone = toneMap.get(id);
  if (!tone) {
    throw new Error(`Unknown alarm tone id: ${id}`);
  }
  return tone.asset;
}

async function configureAudioMode(staysActiveInBackground: boolean) {
  await Audio.setAudioModeAsync({
    allowsRecordingIOS: false,
    playsInSilentModeIOS: true,
    interruptionModeIOS: InterruptionModeIOS.DoNotMix,
    interruptionModeAndroid: InterruptionModeAndroid.DoNotMix,
    shouldDuckAndroid: true,
    playThroughEarpieceAndroid: false,
    staysActiveInBackground,
  });
}

export async function playTonePreview(id: AlarmToneId) {
  try {
    await configureAudioMode(false);

    if (previewSound) {
      await previewSound.stopAsync().catch(() => null);
      await previewSound.unloadAsync().catch(() => null);
      previewSound = null;
    }

    const { sound } = await Audio.Sound.createAsync(getToneAsset(id), { isLooping: false, volume: 1 });
    previewSound = sound;

    sound.setOnPlaybackStatusUpdate((status) => {
      if (!status.isLoaded) {
        return;
      }
      if (status.didJustFinish) {
        sound.unloadAsync().catch(() => null);
        if (previewSound === sound) {
          previewSound = null;
        }
      }
    });

    await sound.replayAsync();
  } catch (error) {
    console.warn('Failed to play preview tone', error);
  }
}

export async function startAlarmTone(id: AlarmToneId) {
  try {
    await configureAudioMode(true);

    if (activeAlarmSound) {
      await activeAlarmSound.stopAsync().catch(() => null);
      await activeAlarmSound.unloadAsync().catch(() => null);
      activeAlarmSound = null;
    }

    const { sound } = await Audio.Sound.createAsync(getToneAsset(id), { isLooping: true, volume: 1 });
    activeAlarmSound = sound;

    await sound.playAsync();
  } catch (error) {
    console.warn('Failed to start alarm tone', error);
  }
}

export async function stopAlarmTone() {
  if (!activeAlarmSound) {
    return;
  }

  try {
    await activeAlarmSound.stopAsync();
  } catch (error) {
    console.warn('Failed to stop alarm tone', error);
  } finally {
    await activeAlarmSound?.unloadAsync().catch(() => null);
    activeAlarmSound = null;
  }
}
