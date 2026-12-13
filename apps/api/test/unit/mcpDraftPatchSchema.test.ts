import { describe, expect, it } from "vitest";
import { listMcpToolDefinitions, mcpDraftCandidateSchema } from "../../src/mcp/tools.js";

describe("MCP draft record types", () => {
  it("defaults the record type on creation", () => {
    expect(mcpDraftCandidateSchema.parse({ rowNumber: 1 }).recordType).toBe("trade");
  });

  it.each([
    ["update_transaction_draft_rows", { batchId: "batch-1" }, { rowId: "row-1", expectedVersion: 1 }],
    ["update_transaction_draft_rows_by_name", { batchLabel: "Example" }, { rowNumber: 1 }],
  ] as const)("keeps omitted record types out of %s patches", (name, batch, row) => {
    const tool = listMcpToolDefinitions().find((candidate) => candidate.name === name);
    expect(tool).toBeDefined();
    const patch = { note: "Edit the note only" };
    const input = { ...batch, rows: [{ ...row, patch }] };
    expect(tool?.inputSchema.parse(input)).toEqual(input);
    const explicit = { ...input, rows: [{ ...row, patch: { ...patch, recordType: "unsupported" } }] };
    expect(tool?.inputSchema.parse(explicit)).toEqual(explicit);
  });
});
