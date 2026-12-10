import type { FastifyBaseLogger } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import type { Event } from "../src/protocol.js";
import { ntfyAlert } from "../src/push/ntfy.js";
import { AGENT, pairDevice, setup } from "./helpers.js";

const warnings: unknown[] = [];
const log = { warn: (...a: unknown[]) => warnings.push(a) } as unknown as FastifyBaseLogger;

function fakeFetch(res: Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const send = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return res;
  }) as unknown as typeof fetch;
  return { calls, send };
}

const invite = (over: Partial<Event> = {}) =>
  ({
    type: "call.invite",
    call_id: "call_1",
    direction: "agent_to_user",
    agent_name: "Claude",
    reason: "Diga: fusiono la PR?",
    priority: "urgent",
    expires_at: 0,
    ...over,
  }) as Event;

describe("ntfy alert", () => {
  it("posts the agent's call as JSON, with the click URL and token", () => {
    const { calls, send } = fakeFetch(Promise.resolve(new Response("{}")));
    ntfyAlert({ server: "https://ntfy.test", topic: "t", token: "tk", click: "shortcuts://x" }, log, send)(invite());
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://ntfy.test");
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer tk");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      topic: "t",
      title: "Claude",
      message: "Diga: fusiono la PR?",
      priority: 5,
      tags: ["telephone_receiver"],
      click: "shortcuts://x",
    });
  });

  it("ignores calls placed by the phone and other events", () => {
    const { calls, send } = fakeFetch(Promise.resolve(new Response("{}")));
    const alert = ntfyAlert({ server: "https://ntfy.test", topic: "t" }, log, send);
    alert(invite({ direction: "user_to_agent" } as Partial<Event>));
    alert({ type: "call.missed", call_id: "call_1" } as Event);
    expect(calls).toHaveLength(0);
  });

  it("doesn't wait for ntfy and only logs when it fails", async () => {
    warnings.length = 0;
    const { send } = fakeFetch(Promise.reject(new Error("offline")));
    expect(() => ntfyAlert({ server: "https://ntfy.test", topic: "t" }, log, send)(invite())).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(warnings).toHaveLength(1);
  });

  it("the relay alerts on the agent's call, and a hanging ntfy doesn't delay it", async () => {
    const { calls, send } = fakeFetch(new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", send);
    try {
      const b = await setup({ ntfy: { server: "https://ntfy.test", topic: "t" } });
      await pairDevice(b);
      const t0 = Date.now();
      const res = await b.app.inject({ method: "POST", url: "/v1/calls", headers: AGENT, payload: { reason: "x" } });
      expect(res.statusCode).toBe(201);
      expect(Date.now() - t0).toBeLessThan(1_000);
      expect(calls.map((c) => c.url)).toEqual(["https://ntfy.test"]);
      await b.app.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("ntfy config", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("is off without a topic and defaults to ntfy.sh", () => {
    process.env.AGENTRING_PUBLIC_URL = "https://relay.test";
    delete process.env.NTFY_TOPIC;
    expect(loadConfig().ntfy).toBeUndefined();
    process.env.NTFY_TOPIC = "t";
    expect(loadConfig().ntfy).toEqual({ server: "https://ntfy.sh", topic: "t", token: undefined, click: undefined });
    process.env.NTFY_URL = "ftp://x";
    expect(() => loadConfig()).toThrow(/NTFY_URL/);
  });
});
