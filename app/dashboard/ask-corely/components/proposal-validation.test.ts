import { describe, expect, it } from "vitest";
import { actionJsonSchema, getAction, listActions, validateActionInput } from "@/lib/actions/registry";
import { payloadChanged, validateProposalInput } from "./proposal-validation";

const schemaOf = (type: string) => actionJsonSchema(getAction(type)!);

describe("editing an Ask proposal: client-side validation from the actions catalog schema", () => {
  it("builds a validator for every action Ask can propose", () => {
    for (const a of listActions().filter((x) => x.askable)) {
      // An empty object is invalid for every askable action with required fields; it must not throw.
      expect(() => validateProposalInput(actionJsonSchema(a), {})).not.toThrow();
    }
  });

  it("accepts what the server accepts and flags the same fields the server rejects", () => {
    const cases: Array<[string, Record<string, unknown>, boolean, string?]> = [
      ["slack.post_message", { channel: "#eng", text: "Ship it" }, true],
      ["slack.post_message", { channel: "#eng", text: "" }, false, "text"],
      ["slack.post_message", { channel: "eng; rm -rf", text: "x" }, false, "channel"],
      ["linear.create_issue", { team: "ENG", title: "Bug", priority: 2 }, true],
      ["linear.create_issue", { team: "ENG", title: "Bug", priority: 9 }, false, "priority"],
      ["linear.create_issue", { title: "Bug" }, false, "team"],
      ["email.send", { to: ["a@x.com"], subject: "Hi", body: "Body" }, true],
      ["email.send", { to: ["not-an-email"], subject: "Hi", body: "Body" }, false, "to"],
      ["corely.create_memory", { title: "Decision", content: "We ship Friday.", category: "decision" }, true],
      ["corely.create_memory", { title: "", content: "x" }, false, "title"],
    ];
    for (const [type, value, ok, field] of cases) {
      const client = validateProposalInput(schemaOf(type), value);
      expect({ type, value, ok: client.ok }).toEqual({ type, value, ok });
      expect(validateActionInput(type, value).ok).toBe(ok);
      if (field) expect(client.fieldErrors[field], `${type}.${field}`).toBeTruthy();
    }
  });

  it("says what's wrong in plain words", () => {
    const r = validateProposalInput(schemaOf("slack.post_message"), { channel: "#eng", text: "" });
    expect(r.fieldErrors.text).toBe("This field is required.");
    expect(validateProposalInput(schemaOf("linear.create_issue"), { title: "x" }).fieldErrors.team).toBe("This field is required.");
    expect(validateProposalInput(schemaOf("linear.create_issue"), { team: "ENG", title: "x", priority: 9 }).fieldErrors.priority).toBe("Must be 4 or less.");
  });

  it("without a usable schema it leaves the check to the server", () => {
    expect(validateProposalInput(null, { anything: 1 })).toEqual({ ok: true, fieldErrors: {}, formErrors: [] });
  });

  it("detects edits regardless of key order", () => {
    expect(payloadChanged({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(false);
    expect(payloadChanged({ a: 1 }, { a: 2 })).toBe(true);
  });
});
