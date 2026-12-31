import { describe, expect, it } from "vitest";
import { HttpError } from "@/lib/retry";
import { getAction, listActions } from "./registry";
import { PermanentActionError } from "./types";
import {
  approvalIdempotencyKey,
  idempotencyUuid,
  isIdempotentFor,
  mayHaveExecuted,
  needsAttentionMessage,
  provablyNotExecuted,
  stepIdempotencyKey,
  toolNameFor,
} from "./idempotency";
import { isRetryable, needsHumanCheck } from "@/lib/workflows/engine";

const netErr = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });
const timeout = () => Object.assign(new Error("The step took longer than 60 seconds and was stopped."), { name: "StepTimeoutError" });

describe("at-most-once policy for actions", () => {
  it("knows which actions are safe to repeat", () => {
    const slack = getAction("slack.post_message")!;
    const http = getAction("http.request")!;
    expect(isIdempotentFor(slack, { channel: "C1", text: "x" })).toBe(false);
    expect(isIdempotentFor(getAction("linear.create_issue")!, {})).toBe(true); // client-generated id
    expect(isIdempotentFor(getAction("outlook.create_event")!, {})).toBe(true); // Graph transactionId
    expect(isIdempotentFor(getAction("zendesk.update_status")!, {})).toBe(true); // sets a value
    expect(isIdempotentFor(http, { method: "PUT" })).toBe(true);
    expect(isIdempotentFor(http, { method: "POST" })).toBe(false);
    expect(isIdempotentFor(getAction("corely.notify")!, {})).toBe(true); // not external
    expect(isIdempotentFor(getAction("email.send")!, {})).toBe(false);
    // Every external action states it explicitly or defaults to "not idempotent".
    for (const a of listActions()) if (a.external && a.idempotent === undefined) expect(isIdempotentFor(a, {})).toBe(false);
  });

  it("only treats errors that prove the tool did nothing as safe to retry", () => {
    expect(provablyNotExecuted(new HttpError("rate", 429))).toBe(true);
    expect(provablyNotExecuted(new HttpError("unavailable", 503))).toBe(true);
    expect(provablyNotExecuted(netErr("ECONNREFUSED"))).toBe(true);
    expect(provablyNotExecuted(netErr("ENOTFOUND"))).toBe(true);
    expect(provablyNotExecuted(new HttpError("boom", 500))).toBe(false);
    expect(provablyNotExecuted(netErr("ECONNRESET"))).toBe(false);

    expect(mayHaveExecuted(new HttpError("boom", 500))).toBe(true);
    expect(mayHaveExecuted(new HttpError("bad gateway", 502))).toBe(true);
    expect(mayHaveExecuted(new HttpError("gateway timeout", 504))).toBe(true);
    expect(mayHaveExecuted(netErr("ECONNRESET"))).toBe(true);
    expect(mayHaveExecuted(timeout())).toBe(true);
    expect(mayHaveExecuted(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(true);
    expect(mayHaveExecuted(new HttpError("bad request", 400))).toBe(false);
    expect(mayHaveExecuted(new PermanentActionError("channel_not_found"))).toBe(false);
    expect(mayHaveExecuted(new HttpError("rate", 429))).toBe(false);
    expect(mayHaveExecuted(new Error("Linear: Team not found"))).toBe(false);
  });

  it("retries non-idempotent external actions only when nothing happened, idempotent ones on any transient error", () => {
    const slack = getAction("slack.post_message")!;
    const linear = getAction("linear.create_issue")!;
    const notify = getAction("corely.notify")!;
    expect(isRetryable(new HttpError("x", 503), slack, {})).toBe(true);
    expect(isRetryable(new HttpError("x", 500), slack, {})).toBe(false);
    expect(isRetryable(netErr("ECONNRESET"), slack, {})).toBe(false);
    expect(isRetryable(new HttpError("x", 500), linear, {})).toBe(true);
    expect(isRetryable(netErr("ECONNRESET"), linear, {})).toBe(true);
    expect(isRetryable(new HttpError("x", 500), notify, {})).toBe(true);
    expect(isRetryable(new PermanentActionError("no"), linear, {})).toBe(false);

    expect(needsHumanCheck(new HttpError("x", 500), slack, {})).toBe(true);
    expect(needsHumanCheck(new HttpError("x", 503), slack, {})).toBe(false);
    expect(needsHumanCheck(new HttpError("x", 500), linear, {})).toBe(false);
    expect(needsHumanCheck(new HttpError("x", 500), getAction("http.request")!, { method: "POST" })).toBe(true);
    expect(needsHumanCheck(new HttpError("x", 500), getAction("http.request")!, { method: "PUT" })).toBe(false);
  });

  it("derives stable keys and a valid deterministic UUID from them", () => {
    expect(stepIdempotencyKey("s1")).toBe("corely-step-s1");
    expect(approvalIdempotencyKey("a1")).toBe("corely-approval-a1");
    const a = idempotencyUuid("corely-step-s1");
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(idempotencyUuid("corely-step-s1")).toBe(a);
    expect(idempotencyUuid("corely-step-s2")).not.toBe(a);
  });

  it("tells the person which tool to check", () => {
    expect(toolNameFor(getAction("slack.post_message")!)).toBe("Slack");
    expect(toolNameFor(getAction("teams.post_channel_message")!)).toBe("Microsoft Teams");
    expect(needsAttentionMessage(getAction("slack.post_message")!, "The worker stopped.")).toMatch(
      /^The worker stopped\. Noviant may already have done “Post a Slack message”\. Check in Slack whether this happened, then mark the step as done or retry it\.$/
    );
  });
});
