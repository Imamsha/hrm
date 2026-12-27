/**
 * Semantic color tokens. Hex values are used so the same tokens work on the web
 * (CSS custom properties) and in React Native (which has no oklch support).
 *
 * Brand: the logo's deep green (#164037) and amber (#f8b318). Green is the primary colour in the
 * light theme and the sidebar in both; amber marks the active item and is the dark theme's primary.
 *
 * Every `*Foreground` token is the text color intended for its paired surface;
 * pairs are verified against WCAG AA in `colors.test.ts`.
 */
export interface ColorTokens {
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  popover: string;
  popoverForeground: string;
  muted: string;
  mutedForeground: string;
  subtle: string;
  border: string;
  input: string;
  ring: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  destructiveForeground: string;
  success: string;
  successForeground: string;
  warning: string;
  warningForeground: string;
  info: string;
  infoForeground: string;
  sidebar: string;
  sidebarForeground: string;
  sidebarMuted: string;
  sidebarAccent: string;
  sidebarAccentForeground: string;
  sidebarBorder: string;
  chart1: string;
  chart2: string;
  chart3: string;
  chart4: string;
  chart5: string;
}

export type ThemeName = 'light' | 'dark';

export const colors: Record<ThemeName, ColorTokens> = {
  light: {
    background: '#ffffff',
    foreground: '#0d1613',
    card: '#ffffff',
    cardForeground: '#0d1613',
    popover: '#ffffff',
    popoverForeground: '#0d1613',
    muted: '#f2f6f4',
    mutedForeground: '#55635e',
    subtle: '#f8faf9',
    border: '#dfe6e3',
    input: '#cfd9d5',
    ring: '#1b5e4b',
    primary: '#1b5e4b',
    primaryForeground: '#ffffff',
    secondary: '#eef3f1',
    secondaryForeground: '#14241f',
    accent: '#e9f0ed',
    accentForeground: '#14241f',
    destructive: '#c81e1e',
    destructiveForeground: '#ffffff',
    success: '#15803d',
    successForeground: '#ffffff',
    warning: '#a14a06',
    warningForeground: '#ffffff',
    info: '#0369a1',
    infoForeground: '#ffffff',
    sidebar: '#164037',
    sidebarForeground: '#e4eeea',
    sidebarMuted: '#a3beb5',
    sidebarAccent: '#21544a',
    sidebarAccentForeground: '#f8b318',
    sidebarBorder: '#24574c',
    chart1: '#1f8a6d',
    chart2: '#e09a00',
    chart3: '#3d7fd6',
    chart4: '#d4572a',
    chart5: '#8a5fc7',
  },
  dark: {
    background: '#0a100e',
    foreground: '#e4ebe8',
    card: '#101a17',
    cardForeground: '#e4ebe8',
    popover: '#13201c',
    popoverForeground: '#e4ebe8',
    muted: '#16231f',
    mutedForeground: '#93a59e',
    subtle: '#0c1412',
    border: '#21322d',
    input: '#2a3f38',
    ring: '#f8b318',
    primary: '#f8b318',
    primaryForeground: '#14241f',
    secondary: '#1a2924',
    secondaryForeground: '#e4ebe8',
    accent: '#1c2d28',
    accentForeground: '#eff5f2',
    destructive: '#d9302f',
    destructiveForeground: '#ffffff',
    success: '#22c55e',
    successForeground: '#04210f',
    warning: '#fb923c',
    warningForeground: '#2a1200',
    info: '#38bdf8',
    infoForeground: '#03202e',
    sidebar: '#0f2a24',
    sidebarForeground: '#d6e3de',
    sidebarMuted: '#8fa9a0',
    sidebarAccent: '#1a3f36',
    sidebarAccentForeground: '#f8b318',
    sidebarBorder: '#1b3a32',
    chart1: '#23a583',
    chart2: '#d28e05',
    chart3: '#4a90e2',
    chart4: '#dc6440',
    chart5: '#a585e0',
  },
};
