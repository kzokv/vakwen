import { WebEnv } from "@vakwen/config/web";
import { Suspense } from "react";
import type { UserSettings } from "@vakwen/shared-types";
import { DashboardLoading } from "../../components/dashboard/DashboardLoading";
import { AppShell } from "../../components/layout/AppShell";
import { getRouteLoadingLabels } from "../../components/layout/i18n";
import { TransactionsClient } from "../../components/transactions/TransactionsClient";
import { fetchTransactionsPrimaryData } from "../../features/portfolio/services/portfolioService";
import { requireSession } from "../../lib/auth";
import { getJson } from "../../lib/api";
import { readSidebarStateCookie } from "../../lib/sidebar-cookie";
import type { ProfileWithImpersonationDto } from "../../features/profile/hooks/useProfile";

interface TransactionsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export default async function TransactionsPage({ searchParams }: TransactionsPageProps) {
  const [sp, session, profile, sidebarOpen, settings, initialPrimaryData] = await Promise.all([
    searchParams,
    requireSession(),
    getJson<ProfileWithImpersonationDto>("/profile", { contextScope: "session" }),
    readSidebarStateCookie(),
    getJson<UserSettings>("/settings", { contextScope: "session" }).catch(() => null),
    fetchTransactionsPrimaryData().catch(() => null),
  ]);
  const tab = firstParam(sp.tab) === "ai-inbox" ? "ai-inbox" as const : "posted" as const;
  const batchId = firstParam(sp.batch);
  const contextId = firstParam(sp.context);
  const initialPortfolioConfig = initialPrimaryData?.portfolioConfig ?? null;
  const locale = settings?.locale ?? "en";
  const loadingCopy = getRouteLoadingLabels(locale).transactions;
  return (
    <Suspense fallback={<DashboardLoading standalone locale={locale} loadingCopy={loadingCopy} />}>
      <AppShell
        section="transactions"
        isDemo={session.isDemo}
        localeOverride={locale}
        initialProfile={profile}
        initialSettings={settings}
        initialPortfolioConfig={initialPortfolioConfig}
        initialSidebarOpen={sidebarOpen}
      >
        <TransactionsClient
          fundingAmendmentsEnabled={WebEnv.NEXT_PUBLIC_POINTS_PURCHASES === "true"}
          initialTab={tab}
          initialBatchId={batchId}
          initialContextId={contextId}
          initialPrimaryData={initialPrimaryData}
        />
      </AppShell>
    </Suspense>
  );
}
