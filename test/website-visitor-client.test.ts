import { afterEach, expect, it, vi } from "vitest";
import { createVisitorClient } from "../src/website-visitor-client.js";
import { sessionSnapshot } from "./fixtures/session.fixture.js";

const siteKey = "site_pk_123456789012345678901";
const credentials = {
  visitorId: "visitor",
  accessToken: `vt_${"A".repeat(43)}`,
  accessExpiresAt: Date.now() + 3_600_000,
  refreshSecret: `vr_${"B".repeat(43)}`,
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function recordedFetch() {
  const bodies: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const sent = await new Response(init.body).text();
      bodies.push(`${url.split("/").pop() ?? ""} ${sent}`);
      return url.endsWith("/visitors")
        ? Response.json(credentials, { status: 201 })
        : Response.json({ error: "stop" }, { status: 500 });
    }),
  );
  return bodies;
}

it("sends a site's Turnstile token with the mint and nowhere else", async () => {
  const bodies = recordedFetch();
  const session = createVisitorClient(siteKey, {
    challenge: () => Promise.resolve("passed-token"),
  });
  await expect(session.read()).rejects.toThrow();
  expect(bodies[0]).toBe('visitors {"turnstileToken":"passed-token"}');
  expect(bodies[1]).toBe("session {}");
});

it("mints without a token for a site that does not ask for one", async () => {
  const bodies = recordedFetch();
  await expect(createVisitorClient(siteKey).read()).rejects.toThrow();
  expect(bodies[0]).toBe("visitors {}");
});

it("tells a visitor in one plain sentence that nobody is there", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith("/visitors")
          ? Response.json(credentials, { status: 201 })
          : Response.json({ error: "unmapped" }, { status: 404 }),
      ),
    ),
  );
  const said = "This assistant isn't available right now.";
  const session = createVisitorClient(siteKey);
  await expect(session.read()).rejects.toThrow(said);
  await expect(
    session.command({
      type: "prompt",
      requestId: "hello",
      text: "Are you open?",
      delivery: "followUp",
    }),
  ).rejects.toThrow(said);
});

it("does not mint when the check cannot be completed", async () => {
  const bodies = recordedFetch();
  const session = createVisitorClient(siteKey, {
    challenge: () => Promise.reject(new Error("turnstile_failed")),
  });
  await expect(session.read()).rejects.toThrow("turnstile_failed");
  expect(bodies).toEqual([]);
});

it("keeps the chat open when a later Fungi sends a frame of an unknown kind", async () => {
  const snapshot = sessionSnapshot({ sessionId: "visit" });
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL) => {
      const url = input.toString();
      if (url.endsWith("/visitors"))
        return Promise.resolve(Response.json(credentials, { status: 201 }));
      if (!url.endsWith("/events"))
        return Promise.resolve(Response.json(snapshot));
      const stream = new Response(
        [
          { event: "frame", data: { kind: "applause", loudness: 11 } },
          { event: "session", data: snapshot },
        ]
          .map(
            ({ event, data }) =>
              `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
          )
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
      Object.defineProperty(stream, "url", { value: url });
      return Promise.resolve(stream);
    }),
  );
  const watch = await createVisitorClient(siteKey).watch();
  const changes = watch.changes[Symbol.asyncIterator]();
  await expect(changes.next()).resolves.toMatchObject({
    done: false,
    value: { kind: "reset", baseline: { sessionId: "visit" } },
  });
  await watch.close();
});
