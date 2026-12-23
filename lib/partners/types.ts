export type PartnerStyles = {
  themeOverrides?: Partial<
    Record<
      "light" | "dark",
      Partial<Omit<PartnerStyles, "themeOverrides" | "colors">> & {
        colors?: Partial<PartnerStyles["colors"]>;
      }
    >
  >;
  radius: string;
  fontFamily: string;
  selectedTabBackground?: string;
  selectedTabForeground?: string;
  selectedTabRadius?: string;
  selectedTabShadow?: string;
  navBackground?: string;
  controlRadius?: string;
  formContainerBackground?: string;
  formContainerBorder?: string;
  formContainerRadius?: string;
  formPanelBackground?: string;
  formPanelBorder?: string;
  formPanelRadius?: string;
  submitButtonRadius?: string;
  tabListBackground?: string;
  tabListBorder?: string;
  tabListRadius?: string;
  settingsTriggerBackground?: string;
  settingsTriggerHoverBackground?: string;
  settingsTriggerForeground?: string;
  colors: {
    background: string;
    foreground: string;
    card: string;
    cardForeground: string;
    popover: string;
    popoverForeground: string;
    primary: string;
    primaryForeground: string;
    secondary: string;
    secondaryForeground: string;
    muted: string;
    mutedForeground: string;
    accent: string;
    accentForeground: string;
    destructive: string;
    border: string;
    input: string;
    ring: string;
    chart1: string;
    chart2: string;
    chart3: string;
    chart4: string;
    chart5: string;
    sidebar: string;
    sidebarForeground: string;
    sidebarPrimary: string;
    sidebarPrimaryForeground: string;
    sidebarAccent: string;
    sidebarAccentForeground: string;
    sidebarBorder: string;
    sidebarRing: string;
  };
};

export type PartnerBrand = {
  builderName?: string;
  name: string;
  navWordmark?: string;
  tradingLabel?: string;
  logoSrc?: string;
  navLogoClassName?: string;
  iconSrc?: string;
  appleIconSrc?: string;
  logoAlt: string;
  externalUrl?: string;
  metadata: {
    title: string;
    description: string;
    url?: string;
  };
};

export type PartnerConfig = {
  id: string;
  defaultTheme?: "light" | "dark";
  features?: {
    customConnectModal?: boolean;
  };
  brand: PartnerBrand;
  styles: PartnerStyles;
};
