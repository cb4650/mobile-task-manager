import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from 'react-native';

import { useThemeColor } from '@/hooks/use-theme-color';

type TimerHandle = ReturnType<typeof setInterval>;

type LiveTaskNotificationProps = {
  taskName: string;
  startTime: Date | string | number;
  endTime: Date | string | number;
  style?: StyleProp<ViewStyle>;
};

const ANIMATION_DURATION = 250;

const clamp = (value: number, min: number, max: number) => {
  return Math.min(Math.max(value, min), max);
};

const parseDate = (value: Date | string | number) => {
  if (value instanceof Date) {
    return value;
  }
  return new Date(value);
};

const formatClockTime = (value: Date) =>
  value.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });

const formatRemaining = (milliseconds: number) => {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(
      2,
      '0'
    )}`;
  }

  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

export function LiveTaskNotification({
  taskName,
  startTime,
  endTime,
  style,
}: LiveTaskNotificationProps) {
  const startDate = useMemo(() => parseDate(startTime), [startTime]);
  const endDate = useMemo(() => parseDate(endTime), [endTime]);

  const [now, setNow] = useState(() => Date.now());
  const [isRendered, setIsRendered] = useState(false);

  const visibility = useRef(new Animated.Value(0)).current;
  const progressAnimated = useRef(new Animated.Value(0)).current;
  const intervalRef = useRef<TimerHandle | null>(null);

  const surfaceColor = useThemeColor({}, 'surface');
  const borderColor = useThemeColor({}, 'border');
  const textColor = useThemeColor({}, 'text');
  const accentColor = useThemeColor({}, 'tint');
  const subtleSurfaceColor = useThemeColor({}, 'surfaceSubtle');

  const startTimeMs = startDate.getTime();
  const endTimeMs = endDate.getTime();
  const totalDuration = Math.max(0, endTimeMs - startTimeMs);

  const isActive = totalDuration > 0 && now >= startTimeMs && now < endTimeMs;
  const elapsed = clamp(now - startTimeMs, 0, totalDuration);
  const remaining = clamp(endTimeMs - now, 0, totalDuration);
  const progress = totalDuration > 0 ? elapsed / totalDuration : 0;

  useEffect(() => {
    intervalRef.current = setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, []);

  useEffect(() => {
    Animated.timing(progressAnimated, {
      toValue: progress,
      duration: ANIMATION_DURATION,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [progress, progressAnimated]);

  useEffect(() => {
    if (isActive) {
      setIsRendered(true);
      Animated.spring(visibility, {
        toValue: 1,
        damping: 18,
        stiffness: 180,
        useNativeDriver: true,
      }).start();
      return;
    }

    Animated.timing(visibility, {
      toValue: 0,
      duration: ANIMATION_DURATION,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) {
        setIsRendered(false);
      }
    });
  }, [isActive, visibility]);

  useEffect(() => {
    if (Number.isNaN(startTimeMs) || Number.isNaN(endTimeMs) || totalDuration <= 0) {
      setIsRendered(false);
    }
  }, [endTimeMs, startTimeMs, totalDuration]);

  if (!isRendered) {
    return null;
  }

  const translateY = visibility.interpolate({
    inputRange: [0, 1],
    outputRange: [80, 0],
  });

  const progressWidth = progressAnimated.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        {
          transform: [{ translateY }],
          opacity: visibility,
        },
      ]}
    >
      <View
        style={[
          styles.card,
          {
            backgroundColor: surfaceColor,
            borderColor,
          },
          style,
        ]}
      >
        <Text style={[styles.taskName, { color: textColor }]} numberOfLines={1}>
          {taskName}
        </Text>
        <Text style={[styles.timeRange, { color: textColor }]}>{`${formatClockTime(startDate)} • ${formatClockTime(
          endDate
        )}`}</Text>
        <View style={[styles.progressTrack, { backgroundColor: subtleSurfaceColor }]}>
          <Animated.View
            style={[
              styles.progressFill,
              {
                width: progressWidth,
                backgroundColor: accentColor,
              },
            ]}
          />
        </View>
        <View style={styles.footerRow}>
          <Text style={[styles.remainingLabel, { color: textColor }]}>Available Time</Text>
          <Text style={[styles.remainingValue, { color: textColor }]}>{formatRemaining(remaining)}</Text>
        </View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    bottom: 32,
    left: 16,
    right: 16,
  },
  card: {
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  taskName: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 4,
  },
  timeRange: {
    fontSize: 13,
    opacity: 0.75,
    marginBottom: 16,
  },
  progressTrack: {
    height: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  footerRow: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  remainingLabel: {
    fontSize: 12,
    fontWeight: '500',
    opacity: 0.7,
  },
  remainingValue: {
    fontSize: 14,
    fontVariant: ['tabular-nums'],
    fontWeight: '600',
  },
});
