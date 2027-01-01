import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { CurrencyCode, LocaleCode } from "@vakwen/shared-types";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatCurrencyAmount(value: number, currency: CurrencyCode, locale: LocaleCode, maximumFractionDigits = 2): string {
  const intlLocale = locale === "zh-TW" ? "zh-TW" : "en-US";
  const hasDecimals = value % 1 !== 0;
  return new Intl.NumberFormat(intlLocale, {
    style: "currency",
    currency,
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? maximumFractionDigits : 0,
  }).format(value);
}

export function formatCompactCurrencyAmount(value: number, currency: CurrencyCode, locale: LocaleCode): string {
  const intlLocale = locale === "zh-TW" ? "zh-TW" : "en-US";
  const formatted = new Intl.NumberFormat(intlLocale, {
    notation: "compact",
    maximumFractionDigits: Math.abs(value) >= 1000 ? 1 : 2,
  }).format(value);
  return `${currency} ${formatted}`;
}

export function formatNumber(value: number, locale: LocaleCode, maximumFractionDigits = 0): string {
  const intlLocale = locale === "zh-TW" ? "zh-TW" : "en-US";
  return new Intl.NumberFormat(intlLocale, {
    maximumFractionDigits,
  }).format(value);
}

export function formatPercent(value: number, locale: LocaleCode, maximumFractionDigits = 1): string {
  const intlLocale = locale === "zh-TW" ? "zh-TW" : "en-US";
  return new Intl.NumberFormat(intlLocale, {
    style: "percent",
    maximumFractionDigits,
  }).format(value / 100);
}

export function formatDateLabel(value: string, locale: LocaleCode): string {
  const intlLocale = locale === "zh-TW" ? "zh-TW" : "en-US";
  return new Intl.DateTimeFormat(intlLocale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
}

export function resolveErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}
