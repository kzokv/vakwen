"use client";

import { useEffect, useState } from "react";
import type { AdminUserListItemDto, AdminUserListResponse, RewardFundingPolicy } from "@vakwen/shared-types";
import { getJson, patchJson } from "../../lib/api";
import { Button } from "../ui/Button";
import { fieldClassName } from "../ui/fieldStyles";

const path = "/admin/settings/reward-funding";
type Owner = Pick<AdminUserListItemDto, "userId" | "displayName" | "email">;
type View = RewardFundingPolicy & { owners?: Owner[] };

function ownerLabel(owner: Owner) {
  return [owner.displayName, owner.email, owner.userId].filter(Boolean).join(" · ");
}

export function RewardFundingSettings({ zh }: { zh: boolean }) {
  const [policy, setPolicy] = useState<RewardFundingPolicy>();
  const [owners, setOwners] = useState<Owner[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AdminUserListResponse>();
  const [status, setStatus] = useState<"loading" | "ready" | "saving" | "saved" | "failed" | "conflict">("loading");
  const [searchFailed, setSearchFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const selected = policy?.mode === "selected";
  const modes = zh ? { off: "關閉", selected: "指定擁有者", all: "所有擁有者" }
    : { off: "Off", selected: "Selected owners", all: "All owners" };

  useEffect(() => {
    let current = true;
    getJson<View>(path).then(({ owners = [], ...saved }) => {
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
      const params = new URLSearchParams({ status: "active", search: query.trim(), limit: "20" });
      getJson<AdminUserListResponse>("/admin/users?" + params).then(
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
      const saved = await patchJson<RewardFundingPolicy>(path, policy);
      setPolicy(saved);
      setStatus("saved");
    } catch (error) {
      setStatus(error instanceof Error && "code" in error && error.code === "policy_conflict" ? "conflict" : "failed");
    }
  }

  return <section className="space-y-4 rounded-xl border bg-white p-5 text-sm text-slate-800">
    <h2 className="text-lg font-semibold">{zh ? "點數折抵" : "Reward funding"}</h2>
    <p>{zh ? "設定涵蓋每位擁有者目前與未來的所有券商帳戶。受委託人仍須具備該投資組合的操作權限。"
      : "Access covers every current and future brokerage account of each owner. Delegates still need permission to act on that portfolio."}</p>
    {status === "loading" && <p role="status">{zh ? "載入中…" : "Loading…"}</p>}
    {policy && <fieldset disabled={status === "saving" || status === "loading"} className="space-y-4">
      <legend className="font-semibold">{zh ? "適用範圍" : "Portfolio owners"}</legend>
      {(["off", "selected", "all"] as const).map(mode => <label key={mode} className="flex items-center gap-2">
        <input type="radio" name="reward-audience" checked={policy.mode === mode} value={mode}
          onChange={() => change({ ...policy, mode, ownerIds: [], paused: mode !== "off" && policy.paused })} />
        {modes[mode]}
      </label>)}
      {policy.mode === "all" && <p>{zh ? "包含未來新增的擁有者。" : "Includes future owners."}</p>}
      {selected && <div className="space-y-3 rounded-lg border p-4">
        {policy.ownerIds.length === 0 && <p role="status">{zh ? "尚未選取擁有者，所有人皆無權限。" : "No owners selected. Nobody has access."}</p>}
        <ul>{policy.ownerIds.map(userId => {
          const owner = owners.find(item => item.userId === userId);
          const label = owner ? ownerLabel(owner) : userId;
          return <li className="flex items-center justify-between gap-2 break-all" key={userId}>
            {label}
            <Button variant="ghost" aria-label={(zh ? "移除 " : "Remove ") + label}
              onClick={() => change({ ...policy, ownerIds: policy.ownerIds.filter(id => id !== userId) })}>
              {zh ? "移除" : "Remove"}
            </Button>
          </li>;
        })}</ul>
        <label className="block">{zh ? "依姓名或電子郵件搜尋擁有者" : "Find an owner by name or email"}
          <input type="search" className={fieldClassName} value={query} onChange={event => {
            setQuery(event.target.value);
            setSearchFailed(false);
            setResults(undefined);
          }} />
        </label>
        {searchFailed && <p role="alert">{zh ? "搜尋失敗，請重試。" : "Search failed. Try again."}</p>}
        {results && <p role="status">{zh ? "符合筆數" : "Matches"} · {results.total}
          {results.total > results.items.length && (zh ? "，請縮小搜尋範圍。" : " · Refine your search to see more.")}
        </p>}
        <ul>{results?.items.map(owner => <li key={owner.userId}>
          <Button variant="ghost" className="h-auto whitespace-normal break-all text-left"
            disabled={policy.ownerIds.includes(owner.userId)} onClick={() => {
              change({ ...policy, ownerIds: [...policy.ownerIds, owner.userId] });
              setOwners(current => [...current.filter(item => item.userId !== owner.userId), owner]);
              setQuery("");
              setResults(undefined);
            }}>{zh ? "加入" : "Add"} · {ownerLabel(owner)}</Button>
        </li>)}</ul>
      </div>}
      {policy.mode !== "off" && <label className="flex items-start gap-2">
        <input type="checkbox" checked={policy.paused} onChange={event => change({ ...policy, paused: event.target.checked })} />
        {zh ? "暫停新增點數折抵（含現金轉點數），仍可稽核更正既有折抵。"
          : "Pause new funding, including cash-to-points changes. Audited corrections to funded purchases remain available."}
      </label>}
      <Button data-testid="save-reward-funding" onClick={() => void save()}>{zh ? "儲存點數折抵設定" : "Save reward funding"}</Button>
    </fieldset>}
    {status === "saved" && <p role="status">{zh ? "已儲存並立即生效。" : "Saved. Changes are effective now."}</p>}
    {(status === "failed" || status === "conflict") && <div role="alert">
      {status === "conflict" ? (zh ? "設定已變更，請重新載入後再試。" : "Another admin changed access. Reload before saving.")
        : (zh ? "無法確認設定，請重新載入並檢查擁有者。" : "Could not verify settings. Reload and check the selected owners.")}
      <Button variant="ghost" onClick={() => { setStatus("loading"); setReload(value => value + 1); }}>{zh ? "重新載入" : "Reload"}</Button>
    </div>}
  </section>;
}
