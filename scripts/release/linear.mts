import { requestFailure } from "./retry.mts";
import { z } from "zod";

// Linear can wrap each Markdown destination independently. Strip only paired
// brackets for comparison. Callers must still match the exact expected URL.
export function normalizeLinearLinks(text: string) {
  return text.replace(/\]\(<(https:\/\/[^<>()\s]+)>\)/g, "]($1)");
}

export function setting(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw Error("Missing " + name);
  return value;
}

export async function linear(query: string, variables: object) {
  const response = await fetch("https://api.linear.app/graphql", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: setting("LINEAR_RELEASE_TOKEN"), "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw requestFailure("Linear", response.status);
  const result = await response.json();
  if (!result.data || result.errors) throw Error("Linear rejected the release request");
  return result.data;
}

export function releaseTicket(issueId: string, title: string, description: string) {
  const ticketSchema = z.object({
    id: z.literal(issueId), identifier: z.string().regex(/^KZO-[1-9]\d*$/),
    description: z.string(), archivedAt: z.null().optional(),
  });
  return {
    async ticket(create: boolean) {
      const team = setting("LINEAR_RELEASE_TEAM_ID");
      const data = await linear(`query ReleaseTicket($team: ID!, $id: ID!) {
        issues(includeArchived: true, filter: {team: {id: {eq: $team}}, id: {eq: $id}}) {
          nodes { id identifier description archivedAt }
        }
      }`, { team, id: issueId });
      const [existing] = z.array(ticketSchema).max(1).parse(data.issues.nodes);
      if (existing) return existing;
      if (!create) throw Error("Missing release ticket");
      const { issueCreate } = await linear(`mutation Create($input: IssueCreateInput!) {
        issueCreate(input: $input) { success issue { id identifier description archivedAt } }
      }`, { input: { teamId: team, id: issueId, title, description } });
      if (!issueCreate.success) throw Error("Release ticket creation failed");
      return ticketSchema.parse(issueCreate.issue);
    },

    async update(description: string) {
      const { issueUpdate } = await linear(`mutation Update($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success }
      }`, { id: issueId, input: { description } });
      if (!issueUpdate.success) throw Error("Release ticket update failed");
    },
  };
}
