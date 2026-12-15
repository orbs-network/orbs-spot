import { MAX_PERCENT_SETTING } from "@/lib/percent-settings";
import { useId, useRef, useState, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { ChevronRightIcon, PencilIcon, SettingsIcon, XIcon } from "lucide-react";
import { useSettings } from "@/lib/hooks/use-settings";
import { NumericInput } from "./ui/numeric-input";
import { DEFAULT_PRICE_PROTECTION, DEFAULT_SLIPPAGE } from "@/lib/consts";
import { cn } from "@/lib/utils";
import { useIsSpotTab } from "@/lib/hooks/use-form-tab";
import type { PercentSettingMode } from "@/lib/hooks/store";
import { SegmentedTabs } from "./ui/tabs";
import { FormLabel, InfoTooltip } from "./ui/form-label";
import { FormNumberField } from "./ui/form-number-field";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { useIsMobile } from "@/lib/hooks/use-is-mobile";
import { useDerivedSwap } from "@/lib/hooks/use-derived-swap";

const SLIPPAGE_PRESETS = [0.1, 0.5, 1] as const;
const PRICE_PROTECTION_PRESETS = [1, 3, 5] as const;
const SLIPPAGE_TOOLTIP =
  "Your transaction will revert if the price changes unfavorably by more than this percentage.";
const PRICE_PROTECTION_TOOLTIP =
  "The protocol uses an oracle price to help protect users from unfavorable executions. If the execution price is worse than the oracle price by more than the allowed percentage, the transaction will not be executed.";

const SettingsHeader = ({
  title,
  tooltip,
  titleId,
  presentation,
  onClose,
}: {
  title: string;
  tooltip?: string;
  titleId: string;
  presentation: "popover" | "dialog";
  onClose: () => void;
}) => {
  const Title = presentation === "popover" ? "h2" : DialogTitle;
  return (
    <DialogHeader className="flex-row items-center justify-between gap-4 border-b border-border/70 px-5 py-4 text-left sm:px-6">
      <div className="flex min-w-0 items-center gap-2">
        <Title id={titleId} className="text-[16px] font-semibold leading-none tracking-normal sm:text-[18px]">
          {title}
        </Title>
        <InfoTooltip tooltip={tooltip} ariaLabel={`${title} info`} />
      </div>
      <button
        type="button"
        data-icon-button
        onClick={onClose}
        className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/35"
        aria-label="Close settings"
      >
        <XIcon aria-hidden="true" className="size-5" />
      </button>
    </DialogHeader>
  );
};

const formatPreset = (value: number) => value.toFixed(1);
const formatInlinePercent = (value: number) => {
  if (!Number.isFinite(value)) return "0.00";
  if (value < 1) return value.toFixed(2);
  if (Number.isInteger(value)) return value.toString();
  return value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
};

const formatSettingsPercent = (
  value: number | undefined,
  mode: PercentSettingMode,
  separator: string,
  isResolving: boolean,
) => {
  if (isResolving) return `Auto${separator}Resolving…`;
  if (value === undefined) return mode === "auto" ? "Auto" : "—";
  return `${mode === "auto" ? `Auto${separator}` : ""}${formatInlinePercent(value)}%`;
};

type PercentTabValue = "auto" | number;

const PercentSettings = ({
  defaultValue,
  mode,
  onChange,
  presets,
  value,
  description,
}: {
  defaultValue: number;
  mode: PercentSettingMode;
  onChange: (value: number, mode?: PercentSettingMode) => void;
  presets: readonly number[];
  value: number;
  description?: ReactNode;
}) => {
  const isAuto = mode === "auto";
  const selectedPresetIndex = presets.findIndex((preset) => value === preset);
  const selectedTabValue: PercentTabValue | undefined = isAuto
    ? "auto"
    : selectedPresetIndex >= 0
      ? presets[selectedPresetIndex]
      : undefined;
  const tabOptions: Array<{ value: PercentTabValue; label: string }> = [
    { value: "auto", label: "Auto" },
    ...presets.map((preset) => ({
      value: preset,
      label: `${formatPreset(preset)}%`,
    })),
  ];

  return (
    <div className="px-4 py-4 sm:px-6 sm:py-5">
      <div className="flex h-11 w-full items-center gap-2 sm:h-[42px] sm:gap-3">
        <SegmentedTabs
          aria-label="Preset percentage"
          value={selectedTabValue}
          options={tabOptions}
          onValueChange={(nextValue) => {
            if (nextValue === "auto") {
              onChange(defaultValue, "auto");
              return;
            }

            onChange(nextValue, "custom");
          }}
          className="h-full min-w-0 flex-1 rounded-[12px] border border-border/45 bg-secondary/25 p-1"
          indicatorClassName="rounded-[10px] bg-primary"
          tabClassName="rounded-[10px] px-2 text-sm font-semibold transition-colors"
          selectedTabClassName="text-primary-foreground "
          unselectedTabClassName="text-muted-foreground hover:bg-accent/45 "
        />
        <FormNumberField className="h-full w-[92px] shrink-0 rounded-[12px] px-2 sm:w-[114px] sm:px-3">
          <NumericInput
            aria-label="Custom percentage"
            name="custom-percentage"
            value={isAuto ? "" : value.toString()}
            maxValue={MAX_PERCENT_SETTING}
            onChange={(nextValue) => onChange(Number(nextValue), "custom")}
            className="text-center text-[16px] font-semibold placeholder:text-xs sm:placeholder:text-sm"
            placeholder="Custom"
            decimalScale={2}
          />
          <span className="mx-2 h-5 w-px bg-border" />
          <span className="text-sm font-semibold text-muted-foreground">
            %
          </span>
        </FormNumberField>
      </div>
      <p role="status" className="mt-3 text-xs text-muted-foreground">
        {description ?? (isAuto
          ? `Auto uses ${defaultValue}%. Enter a custom percentage to override it.`
          : `Using ${value}% custom tolerance.`)}
      </p>
    </div>
  );
};

const SwapSettings = () => {
  const { slippage, slippageMode, setSlippage } = useSettings();
  const { trade, quoteSlippage, isLoadingSlippage } = useDerivedSwap();
  const effectiveSlippage = trade?.slippage ?? quoteSlippage;
  const description = slippageMode === "auto" ? <>
    {isLoadingSlippage && !trade
      ? "Resolving automatic tolerance…"
      : effectiveSlippage === undefined
        ? "Automatic tolerance is selected before quoting."
        : `Current tolerance: ${formatInlinePercent(effectiveSlippage)}%.`}
    {" "}Auto uses at least 1.5% below $100, at least 1% at exactly $100, and {formatInlinePercent(slippage || DEFAULT_SLIPPAGE)}% for larger trades or when pricing is unavailable. Enter a custom percentage to override it.
  </> : undefined;

  return (
    <PercentSettings
      defaultValue={DEFAULT_SLIPPAGE}
      mode={slippageMode}
      onChange={setSlippage}
      presets={SLIPPAGE_PRESETS}
      value={slippage}
      description={description}
    />
  );
};

const SpotSettings = () => {
  const { priceProtection, priceProtectionMode, setPriceProtection } =
    useSettings();

  return (
    <PercentSettings
      defaultValue={DEFAULT_PRICE_PROTECTION}
      mode={priceProtectionMode}
      onChange={setPriceProtection}
      presets={PRICE_PROTECTION_PRESETS}
      value={priceProtection}
    />
  );
};

type SettingsTriggerVariant = "card" | "action" | "icon" | "footer";

const SettingsFooterTrigger = ({ Trigger }: { Trigger: typeof DialogTrigger }) => {
  const isSpotTab = useIsSpotTab();
  const { slippageMode, priceProtection, priceProtectionMode } = useSettings();
  const { trade, quoteSlippage, isLoadingSlippage } = useDerivedSwap();
  const value = isSpotTab ? priceProtection : trade?.slippage ?? quoteSlippage;
  const mode = isSpotTab ? priceProtectionMode : slippageMode;
  const label = isSpotTab ? "Price Protection" : "Slippage Tolerance";
  const displayValue = formatSettingsPercent(value, mode, " · ", !isSpotTab && isLoadingSlippage && !trade);

  return <Trigger asChild>
    <button
      type="button"
      data-settings-trigger
      data-mobile-settings-trigger
      aria-label={`Open ${label} settings`}
      className="flex min-h-10 w-full items-center gap-2 px-1 text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary"
    >
      <SettingsIcon aria-hidden="true" className="size-3.5" />
      <span>Trade settings</span>
      <span className="ml-auto text-primary">{displayValue}</span>
      <ChevronRightIcon aria-hidden="true" className="size-3.5 text-primary" />
    </button>
  </Trigger>;
};

const SettingsInlineTrigger = ({
  variant = "card",
  Trigger,
}: {
  variant?: Exclude<SettingsTriggerVariant, "icon" | "footer">;
  Trigger: typeof DialogTrigger;
}) => {
  const isSpotTab = useIsSpotTab();
  const { slippageMode, priceProtection, priceProtectionMode } =
    useSettings();
  const { trade, quoteSlippage, isLoadingSlippage } = useDerivedSwap();
  const label = isSpotTab ? "Price Protection" : "Slippage Tolerance";
  const tooltip = isSpotTab ? PRICE_PROTECTION_TOOLTIP : SLIPPAGE_TOOLTIP;
  const value = isSpotTab ? priceProtection : trade?.slippage ?? quoteSlippage;
  const mode = isSpotTab ? priceProtectionMode : slippageMode;
  const displayValue = formatSettingsPercent(value, mode, ": ", !isSpotTab && isLoadingSlippage && !trade);
  const isActionVariant = variant === "action";

  return (
    <div
      data-settings-row
      className={cn(
        "flex w-full items-center justify-between gap-3 text-left",
        isActionVariant
          ? "min-h-0"
          : "min-h-[46px] rounded-[18px] border border-border/70 bg-secondary/35 px-4 transition-colors hover:bg-secondary/40 max-sm:gap-2 max-sm:px-3",
      )}
    >
      <FormLabel
        className="min-w-0 flex-1 whitespace-nowrap max-sm:gap-1.5"
        textClassName="whitespace-nowrap max-sm:text-[13px]"
        tooltip={tooltip}
        tooltipAriaLabel={`${label} info`}
      >
        {label}
      </FormLabel>
      <Trigger asChild>
        <button
          type="button"
          data-settings-trigger
          aria-label={`Open ${label} settings`}
          className={cn(
            "inline-flex shrink-0 items-center gap-2 rounded-[14px] font-semibold leading-none text-[var(--settings-trigger-foreground)] [background:var(--settings-trigger-background)] transition-colors hover:[background:var(--settings-trigger-hover-background)] focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/25 focus-visible:outline-none max-sm:gap-1.5",
            isActionVariant
              ? "h-10 px-3.5"
              : "h-10 px-4 max-sm:ml-auto max-sm:px-3",
            "text-sm",
          )}
        >
          {displayValue}
          <PencilIcon aria-hidden="true" className="size-4 max-sm:size-3.5" />
        </button>
      </Trigger>
    </div>
  );
};

export const SettingsModal = ({
  className,
  triggerVariant = "card",
}: {
  className?: string;
  triggerVariant?: SettingsTriggerVariant;
}) => {
  const isSpotTab = useIsSpotTab();
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  const isPopover = !isMobile;
  const Root = isPopover ? Popover : Dialog;
  const Trigger = isPopover ? PopoverTrigger : DialogTrigger;
  const titleId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const content = (
    <>
      <SettingsHeader
        title={isSpotTab ? "Price Protection" : "Slippage Setting"}
        tooltip={isSpotTab ? PRICE_PROTECTION_TOOLTIP : SLIPPAGE_TOOLTIP}
        titleId={titleId}
        presentation={isPopover ? "popover" : "dialog"}
        onClose={() => setOpen(false)}
      />
      {isSpotTab ? <SpotSettings /> : <SwapSettings />}
    </>
  );

  return (
    <Root open={open} onOpenChange={setOpen}>
      <div data-settings-control className={className}>
        {triggerVariant === "icon" ? (
          <Trigger asChild>
            <button
              type="button"
              data-settings-trigger
              data-icon-button
              aria-label={`Open ${isSpotTab ? "Price Protection" : "Slippage Tolerance"} settings`}
              title={isSpotTab ? "Price protection settings" : "Slippage settings"}
              className="flex size-10 shrink-0 items-center justify-center text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-primary"
            >
              <SettingsIcon aria-hidden="true" className="size-5" />
            </button>
          </Trigger>
        ) : triggerVariant === "footer" ? <SettingsFooterTrigger Trigger={Trigger} /> : <SettingsInlineTrigger variant={triggerVariant} Trigger={Trigger} />}
      </div>
      {isPopover ? (
        <PopoverContent
          ref={popoverRef}
          data-settings-popover
          aria-labelledby={titleId}
          tabIndex={-1}
          align="end"
          side="bottom"
          sideOffset={8}
          collisionPadding={16}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            popoverRef.current?.focus();
          }}
          className="w-[440px] max-w-[calc(100vw-2rem)] overflow-hidden p-0 motion-reduce:animate-none"
        >
          {content}
        </PopoverContent>
      ) : (
        <DialogContent
          presentation="center"
          showCloseButton={false}
          aria-labelledby={titleId}
          aria-describedby={undefined}
          className="w-[calc(100vw-1.5rem)] max-w-[512px] gap-0 overflow-hidden rounded-[22px] border-border/80 bg-card p-0"
        >
          {content}
        </DialogContent>
      )}
    </Root>
  );
};
