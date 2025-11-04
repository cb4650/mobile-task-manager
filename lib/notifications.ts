import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export const REMINDER_CHANNEL_ID = 'task-reminders';
export const ALARM_CHANNEL_ID = 'task-alarms';
export const LIVE_TASK_CHANNEL_ID = 'live-task-status';

let initialized = false;
let permissionCache: boolean | null = null;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

async function configureAndroidChannels() {
  if (Platform.OS !== 'android') {
    return;
  }

  await Notifications.setNotificationChannelAsync(REMINDER_CHANNEL_ID, {
    name: 'Task reminders',
    importance: Notifications.AndroidImportance.HIGH,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    sound: 'default',
    enableVibrate: true,
    vibrationPattern: [0, 250, 250, 250],
  });

  await Notifications.setNotificationChannelAsync(ALARM_CHANNEL_ID, {
    name: 'Task alarms',
    importance: Notifications.AndroidImportance.MAX,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    sound: 'default',
    enableVibrate: true,
    vibrationPattern: [0, 600, 400, 600, 400, 600],
  });

  await Notifications.setNotificationChannelAsync(LIVE_TASK_CHANNEL_ID, {
    name: 'Active task status',
    importance: Notifications.AndroidImportance.HIGH,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    sound: 'default',
    enableVibrate: true,
    vibrationPattern: [0, 250, 250, 250],
    enableLights: true,
  });
}

export async function ensureNotificationPermissions(): Promise<boolean> {
  if (permissionCache !== null) {
    return permissionCache;
  }

  try {
    const current = await Notifications.getPermissionsAsync();
    let granted =
      current.granted ||
      current.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL ||
      current.ios?.status === Notifications.IosAuthorizationStatus.AUTHORIZED;

    if (!granted) {
      const requested = await Notifications.requestPermissionsAsync({
        ios: {
          allowAlert: true,
          allowSound: true,
          allowBadge: true,
        },
      });

      granted =
        requested.granted ||
        requested.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL ||
        requested.ios?.status === Notifications.IosAuthorizationStatus.AUTHORIZED;
    }

    if (granted && !initialized) {
      await configureAndroidChannels();
      initialized = true;
    }

    permissionCache = granted;
    return granted;
  } catch (error) {
    console.warn('Failed to obtain notification permissions', error);
    permissionCache = false;
    return false;
  }
}

export function resetNotificationPermissionCache() {
  permissionCache = null;
}
