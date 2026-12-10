import type { FastifyBaseLogger } from "fastify";
import type { Event } from "../protocol.js";

/**
 * An extra alert through ntfy (https://ntfy.sh) when the agent calls. For phones the relay
 * can't wake itself, like an iPhone without the publisher's APNs key: the ntfy app rings,
 * and tapping it can open the agentring app (`click`), which then gets the call from the
 * socket replay while it's still ringing.
 */
export interface NtfyConfig {
  /** ntfy server, e.g. https://ntfy.sh or a self-hosted one. */
  server: string;
  topic: string;
  /** Access token, for a protected topic. */
  token?: string;
  /** URL opened by tapping the alert, e.g. shortcuts://run-shortcut?name=agentring. */
  click?: string;
}

/** Waiting longer than this for ntfy is pointless: the phone stops ringing at 30 s. */
const TIMEOUT_MS = 5_000;

/**
 * An event listener that posts the alert. It never waits for ntfy: `emit` calls listeners
 * synchronously, and the call's room and the caller's token must not wait for an alert.
 */
export function ntfyAlert(cfg: NtfyConfig, log: FastifyBaseLogger, send: typeof fetch = fetch): (e: Event) => void {
  return (e) => {
    if (e.type !== "call.invite" || e.direction !== "agent_to_user") return;
    // JSON publishing, not headers: headers can't carry the reason's non-ASCII text.
    const body = {
      topic: cfg.topic,
      title: e.agent_name,
      message: e.reason || "📞",
      priority: e.priority === "urgent" ? 5 : 4,
      tags: ["telephone_receiver"],
      ...(cfg.click ? { click: cfg.click } : {}),
    };
    send(cfg.server, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
      .then((res) => {
        if (!res.ok) log.warn({ status: res.status, call_id: e.call_id }, "ntfy alert refused");
      })
      .catch((err: unknown) => log.warn({ err, call_id: e.call_id }, "ntfy alert failed"));
  };
}
