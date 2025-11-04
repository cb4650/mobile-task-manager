/**
 * Below are the colors that are used in the app. The colors are defined in the light and dark mode.
 * There are many other ways to style your app. For example, [Nativewind](https://www.nativewind.dev/), [Tamagui](https://tamagui.dev/), [unistyles](https://reactnativeunistyles.vercel.app), etc.
 */

import { Platform } from 'react-native';

const tintColorLight = '#2F6FED';
const tintColorDark = '#84A9FF';

export const Colors = {
  light: {
    text: '#1A1D25',
    background: '#F4F6FA',
    surface: '#FFFFFF',
    surfaceSubtle: '#E6ECF6',
    border: '#D7E0EF',
    tint: tintColorLight,
    accentMuted: '#E3EBFF',
    icon: '#5F6C85',
    tabIconDefault: '#7E8CA5',
    tabIconSelected: tintColorLight,
  },
  dark: {
    text: '#F1F4FA',
    background: '#0E141F',
    surface: '#121B2B',
    surfaceSubtle: '#19253A',
    border: '#22324A',
    tint: tintColorDark,
    accentMuted: '#1E2E4C',
    icon: '#8EA2C5',
    tabIconDefault: '#73809B',
    tabIconSelected: tintColorDark,
  },
};

export const Fonts = Platform.select({
  ios: {
    /** iOS `UIFontDescriptorSystemDesignDefault` */
    sans: 'system-ui',
    /** iOS `UIFontDescriptorSystemDesignSerif` */
    serif: 'ui-serif',
    /** iOS `UIFontDescriptorSystemDesignRounded` */
    rounded: 'ui-rounded',
    /** iOS `UIFontDescriptorSystemDesignMonospaced` */
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    serif: "Georgia, 'Times New Roman', serif",
    rounded: "'SF Pro Rounded', 'Hiragino Maru Gothic ProN', Meiryo, 'MS PGothic', sans-serif",
    mono: "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
  },
});
