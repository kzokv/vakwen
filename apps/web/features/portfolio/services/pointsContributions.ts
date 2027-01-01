import type { PointsContributionsDto } from "@vakwen/shared-types";
import { getJson } from "../../../lib/api";

export function fetchContributions(filters: URLSearchParams, offset: number, signal: AbortSignal) {
  const query = new URLSearchParams(filters);
  query.set("limit", "20");
  query.set("offset", String(offset));
  return getJson<PointsContributionsDto>("/portfolio/points-contributions?" + query.toString(), { signal });
}
