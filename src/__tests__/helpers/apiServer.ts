import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export type ApiServer = { baseUrl: string; stop: () => void };

/**
 * Starts server.mjs on `port` with in-memory storage and `env` on top, and
 * resolves once it is listening. `expectHealthy: false` waits only for the
 * server to answer at all (for servers that are meant to report 503).
 */
export const startApiServer = async (
  port: number,
  env: Record<string, string> = {},
  { expectHealthy = true } = {},
): Promise<ApiServer> => {
  const baseUrl = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn("node", ["server.mjs"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(port),
      ALLOW_MEMORY_STORAGE: "true",
      DATABASE_URL: "",
      NODE_ENV: "test",
      ...env,
    },
    stdio: "ignore",
  });

  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok || !expectHealthy) return { baseUrl, stop: () => child.kill() };
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error(`Server on port ${port} did not become ready in time.`);
};

export const sampleSnapshot = (term = "term") => ({
  version: 1,
  exportedAt: new Date().toISOString(),
  librarySections: [
    {
      id: "section-1",
      title: "Topic",
      description: "",
      decks: [
        {
          id: "deck-0",
          title: "Deck",
          subtitle: "",
          cards: [{ id: "card-0", term, definition: "definition" }],
        },
      ],
    },
  ],
  deckProgress: {},
  selectedDeckId: "deck-0",
});

export const putLibrary = (
  baseUrl: string,
  libraryId: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  fetch(`${baseUrl}/api/libraries/${libraryId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

let keyCounter = 0;
/** A key shaped like createSyncKey()'s, so the server lets it create a library. */
export const freshLibraryId = () =>
  `fc_${Date.now().toString(16)}${(keyCounter++).toString(16).padStart(8, "0")}abcdef`;
