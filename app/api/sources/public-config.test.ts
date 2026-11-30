import { describe, expect, it } from "vitest";
import { isSecretConfigKey, publicSourceConfig } from "./public-config";

describe("publicSourceConfig", () => {
  it("drops secrets at any depth and keeps settings", () => {
    const config = {
      login: "octocat",
      selectedRepos: ["acme/api"],
      autoWebhooks: true,
      scopes: ["repo"],
      permissions: "roles",
      sharedRoleIds: ["r1"],
      folderIds: ["f1"],
      folderNames: ["Specs"],
      email: "owner@acme.test",
      webhookSecret: "enc:abc",
      channelToken: "tok",
      verificationToken: "v",
      accessToken: "a",
      refreshToken: "r",
      apiKey: "k",
      signingKey: "s",
      privateKey: "p",
      clientSecret: "c",
      password: "pw",
      nested: { botToken: "xoxb", teamId: "T1", list: [{ secret: "x", name: "ok" }] },
    };
    const out = publicSourceConfig(config);
    expect(out).toEqual({
      login: "octocat",
      selectedRepos: ["acme/api"],
      autoWebhooks: true,
      scopes: ["repo"],
      permissions: "roles",
      sharedRoleIds: ["r1"],
      folderIds: ["f1"],
      folderNames: ["Specs"],
      email: "owner@acme.test",
      nested: { teamId: "T1", list: [{ name: "ok" }] },
    });
    expect(JSON.stringify(out)).not.toMatch(/enc:abc|xoxb|tok\b/);
    // The input is not modified.
    expect(config.webhookSecret).toBe("enc:abc");
  });

  it("handles empty and odd configs", () => {
    expect(publicSourceConfig(null)).toEqual({});
    expect(publicSourceConfig("x")).toEqual({});
    expect(publicSourceConfig([1, 2])).toEqual({});
  });

  it("names secrets by Secret/Token/Key and friends", () => {
    for (const k of ["webhookSecret", "channelToken", "WebhookKey", "api_key", "tokenEnc", "clientSecretEnc"]) expect(isSecretConfigKey(k), k).toBe(true);
    for (const k of ["teamId", "selectedRepos", "folderNames", "linearOrgId", "scope", "autoWebhooks"]) expect(isSecretConfigKey(k), k).toBe(false);
  });
});
