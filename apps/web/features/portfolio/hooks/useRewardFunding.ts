"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { RewardFundingAccess } from "@vakwen/shared-types";
import { getJson } from "../../../lib/api";
import { CONTEXT_CHANGED_EVENT, readContextCookie } from "../../../lib/context";

const denied = { canFund: false, canCorrect: false };

function subscribe(refresh: () => void) {
  window.addEventListener(CONTEXT_CHANGED_EVENT, refresh);
  return () => window.removeEventListener(CONTEXT_CHANGED_EVENT, refresh);
}

export function useRewardFunding(provided?: RewardFundingAccess): RewardFundingAccess {
  const owner = useSyncExternalStore(subscribe, readContextCookie, () => null);
  const [snapshot, setSnapshot] = useState<{ owner: string | null; access: RewardFundingAccess }>();
  useEffect(() => {
    if (provided) return;
    let revision = 0;
    const load = async () => {
      const request = ++revision;
      const access = await getJson<RewardFundingAccess>("/portfolio/reward-funding").catch(() => denied);
      if (request === revision && owner === readContextCookie()) setSnapshot({ owner, access });
    };
    void load();
    window.addEventListener("focus", load);
    return () => { revision++; window.removeEventListener("focus", load); };
  }, [owner, provided]);
  return provided ?? (snapshot?.owner === owner ? snapshot.access : denied);
}
