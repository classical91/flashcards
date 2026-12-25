import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ApiServer, startApiServer } from "./helpers/apiServer";

// Ports are hardcoded per test file and vitest runs files in parallel; see the
// other server tests for the ports already taken (4599-4627).
const adminToken = "share-revoke-admin-token";

const shareBody = (extra: Record<string, unknown> = {}) => ({
  deck: {
    id: "d",
    title: "Deck",
    subtitle: "",
    cards: [{ id: "c", term: "term", definition: "definition" }],
  },
  section: { id: "s", title: "Topic", description: "" },
  ...extra,
});

type Created = { shareId: string; manageToken: string; expiresAt: string | null };

describe("revoking and expiring share links (FC-007)", () => {
  let server: ApiServer;
  let expiring: ApiServer;

  beforeAll(async () => {
    [server, expiring] = await Promise.all([
      startApiServer(4628, { ADMIN_TOKEN: adminToken }),
      startApiServer(4629, { SHARED_DECK_TTL_DAYS: "30" }),
    ]);
  });
  afterAll(() => {
    server?.stop();
    expiring?.stop();
  });

  const share = async (base: ApiServer, extra?: Record<string, unknown>) => {
    const response = await fetch(`${base.baseUrl}/api/shared-decks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(shareBody(extra)),
    });
    return { status: response.status, body: (await response.json()) as Created };
  };
  const read = (base: ApiServer, shareId: string) =>
    fetch(`${base.baseUrl}/api/shared-decks/${shareId}`);
  const revoke = (base: ApiServer, shareId: string, headers: Record<string, string> = {}) =>
    fetch(`${base.baseUrl}/api/shared-decks/${shareId}`, { method: "DELETE", headers });

  it("hands the creator a manage token that revokes the link", async () => {
    const { body } = await share(server);
    expect(body.manageToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(body.expiresAt).toBeNull();

    const revoked = await revoke(server, body.shareId, { "X-Share-Token": body.manageToken });
    expect(revoked.status).toBe(200);
    expect((await read(server, body.shareId)).status).toBe(404);
    // Revoking twice reports the link as gone.
    expect((await revoke(server, body.shareId, { "X-Share-Token": body.manageToken })).status).toBe(
      404,
    );
  });

  it("refuses to revoke without the right token", async () => {
    const { body } = await share(server);
    expect((await revoke(server, body.shareId)).status).toBe(403);
    expect((await revoke(server, body.shareId, { "X-Share-Token": "wrong" })).status).toBe(403);

    const other = await share(server);
    expect(
      (await revoke(server, body.shareId, { "X-Share-Token": other.body.manageToken })).status,
    ).toBe(403);
    expect((await read(server, body.shareId)).status).toBe(200);
  });

  it("lets an admin revoke any link", async () => {
    const { body } = await share(server);
    const revoked = await revoke(server, body.shareId, { Authorization: `Bearer ${adminToken}` });
    expect(revoked.status).toBe(200);
    expect((await read(server, body.shareId)).status).toBe(404);
  });

  it("sets an expiry when asked, and validates it", async () => {
    const { body } = await share(server, { expiresInDays: 7 });
    const days = (new Date(body.expiresAt ?? 0).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);

    const reading = (await (await read(server, body.shareId)).json()) as { expiresAt: string };
    expect(reading.expiresAt).toBe(body.expiresAt);

    expect((await share(server, { expiresInDays: 0 })).status).toBe(400);
    expect((await share(server, { expiresInDays: 400 })).status).toBe(400);
    expect((await share(server, { expiresInDays: 1.5 })).status).toBe(400);
  });

  it("applies SHARED_DECK_TTL_DAYS when the request names no expiry", async () => {
    const { body } = await share(expiring);
    const days = (new Date(body.expiresAt ?? 0).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
  });
});
