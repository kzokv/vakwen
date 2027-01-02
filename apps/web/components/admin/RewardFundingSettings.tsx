"use client";

import { useEffect, useState } from "react";
import type { AdminUserListResponse, RewardFundingPolicy, RewardFundingOwner as Owner } from "@vakwen/shared-types";
import { fetchRewardPolicy, saveRewardPolicy, searchRewardOwners } from "../../features/portfolio/services/rewardFundingService";
import { useAdminI18n } from "./admin-i18n";
import { Button } from "../ui/Button";
import { fieldClassName } from "../ui/fieldStyles";

function ownerLabel(owner: Owner) {
  return [owner.displayName, owner.email, owner.userId].filter(Boolean).join(" · ");
}

export function RewardFundingSettings() {
  const copy = useAdminI18n().rewardFunding;
  const [policy, setPolicy] = useState<RewardFundingPolicy>();
  const [owners, setOwners] = useState<Owner[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AdminUserListResponse>();
  const [status, setStatus] = useState<"loading" | "ready" | "saving" | "saved" | "failed" | "conflict">("loading");
  const [searchFailed, setSearchFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const selected = policy?.mode === "selected";
  useEffect(() => {
    let current = true;
    fetchRewardPolicy().then(({ owners = [], ...saved }) => {
      if (!current) return;
      setOwners(owners);
      setPolicy(saved);
      setStatus("ready");
    }, () => { if (current) setStatus("failed"); });
    return () => { current = false; };
  }, [reload]);

  useEffect(() => {
    if (!selected || !query.trim()) return;
    let current = true;
    const timer = setTimeout(() => {
      searchRewardOwners(query).then(
        response => { if (current) setResults(response); },
        () => { if (current) setSearchFailed(true); },
      );
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [selected, query]);

  function change(next: RewardFundingPolicy) {
    setStatus("ready");
    setPolicy(next);
  }

  async function save() {
    if (!policy) return;
    setStatus("saving");
    try {
      const saved = await saveRewardPolicy(policy);
      setPolicy(saved);
      setStatus("saved");
    } catch (error) {
      setStatus(error instanceof Error && "code" in error && error.code === "policy_conflict" ? "conflict" : "failed");
    }
  }

  return <section className="space-y-4 rounded-xl border bg-white p-5 text-sm text-slate-800">
    <h2 className="text-lg font-semibold">{copy.title}</h2>
    <p>{copy.description}</p>
    {status === "loading" && <p role="status">{copy.loading}</p>}
    {policy && <fieldset disabled={status === "saving" || status === "loading"} className="space-y-4">
      <legend className="font-semibold">{copy.audience}</legend>
      {(["off", "selected", "all"] as const).map(mode => <label key={mode} className="flex items-center gap-2">
        <input type="radio" name="reward-audience" checked={policy.mode === mode} value={mode}
          onChange={() => change({ ...policy, mode, ownerIds: [], paused: mode !== "off" && policy.paused })} />
        {copy[mode]}
      </label>)}
      {policy.mode === "all" && <p>{copy.future}</p>}
      {selected && <div className="space-y-3 rounded-lg border p-4">
        {policy.ownerIds.length === 0 && <p role="status">{copy.empty}</p>}
        <ul>{policy.ownerIds.map(userId => {
          const owner = owners.find(item => item.userId === userId);
          const label = owner ? ownerLabel(owner) : userId;
          return <li className="flex items-center justify-between gap-2 break-all" key={userId}>
            {label}
            <Button variant="ghost" aria-label={copy.remove + " " + label}
              onClick={() => change({ ...policy, ownerIds: policy.ownerIds.filter(id => id !== userId) })}>
              {copy.remove}
            </Button>
          </li>;
        })}</ul>
        <label className="block">{copy.search}
          <input type="search" className={fieldClassName} value={query} onChange={event => {
            setQuery(event.target.value);
            setSearchFailed(false);
            setResults(undefined);
          }} />
        </label>
        {searchFailed && <p role="alert">{copy.searchFailed}</p>}
        {results && <p role="status">{copy.matches} · {results.total}
          {results.total > results.items.length && (copy.refine)}
        </p>}
        <ul>{results?.items.map(owner => <li key={owner.userId}>
          <Button variant="ghost" className="h-auto whitespace-normal break-all text-left"
            disabled={policy.ownerIds.includes(owner.userId)} onClick={() => {
              change({ ...policy, ownerIds: [...policy.ownerIds, owner.userId] });
              setOwners(current => [...current.filter(item => item.userId !== owner.userId), owner]);
              setQuery("");
              setResults(undefined);
            }}>{copy.add} · {ownerLabel(owner)}</Button>
        </li>)}</ul>
      </div>}
      {policy.mode !== "off" && <label className="flex items-start gap-2">
        <input type="checkbox" checked={policy.paused} onChange={event => change({ ...policy, paused: event.target.checked })} />
        {copy.pause}
      </label>}
      <Button data-testid="save-reward-funding" onClick={() => void save()}>{copy.save}</Button>
    </fieldset>}
    {status === "saved" && <p role="status">{copy.saved}</p>}
    {(status === "failed" || status === "conflict") && <div role="alert">
      {status === "conflict" ? (copy.conflict)
        : (copy.failed)}
      <Button variant="ghost" onClick={() => { setStatus("loading"); setReload(value => value + 1); }}>{copy.reload}</Button>
    </div>}
  </section>;
}
