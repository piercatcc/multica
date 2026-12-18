// @vitest-environment node
import { describe, expect, it } from "vitest";
import { canDeleteDoc } from "./deletion-permissions";

describe("doc deletion permissions", () => {
  const agents = [
    { id: "agent-alice", owner_id: "alice" },
    { id: "agent-bob", owner_id: "bob" },
  ];

  it("restricts private doc deletion strictly to its owner (no admin bypass)", () => {
    const privateDoc = {
      visibility: "private" as const,
      ownerId: "alice",
      createdByType: "member" as const,
      createdById: "alice",
    };
    expect(canDeleteDoc(privateDoc, "alice", "member", agents)).toBe(true);
    expect(canDeleteDoc(privateDoc, "bob", "owner", agents)).toBe(false);
    expect(canDeleteDoc(privateDoc, "bob", "admin", agents)).toBe(false);
    expect(canDeleteDoc(privateDoc, "alice", "guest", agents)).toBe(false);
  });

  it("allows deleting agent-created private doc by its human owner", () => {
    const agentPrivateDoc = {
      visibility: "private" as const,
      ownerId: "alice",
      createdByType: "agent" as const,
      createdById: "agent-alice",
    };
    expect(canDeleteDoc(agentPrivateDoc, "alice", "member", agents)).toBe(true);
    expect(canDeleteDoc(agentPrivateDoc, "bob", "owner", agents)).toBe(false);
  });
});
