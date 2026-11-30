import { describe, expect, it } from "vitest";
import { checkUrl, hostAllowed, isBlockedAddress, parseAllowedHosts, resolveSafeAddress, safeHttpRequest, SsrfBlockedError } from "./ssrf";

describe("isBlockedAddress", () => {
  it("blocks private, loopback, link-local, metadata and reserved IPv4", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });
  it("allows public IPv4", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "52.95.110.1"]) expect(isBlockedAddress(ip), ip).toBe(false);
  });
  it("blocks IPv6 loopback, ULA, link-local and IPv4-mapped private addresses", () => {
    for (const ip of ["::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "::ffff:a9fe:a9fe", "64:ff9b::10.0.0.1", "ff02::1", "2001:db8::1", "fe80::1%eth0"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });
  it("allows public IPv6 and rejects garbage", () => {
    expect(isBlockedAddress("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isBlockedAddress("not-an-ip")).toBe(true);
  });
});

describe("allow-list and URL checks", () => {
  const allowed = parseAllowedHosts(["hooks.example.com, *.acme.io", "bad host", "localhost"]);
  it("parses hosts and wildcards", () => {
    expect(allowed).toEqual(["hooks.example.com", "*.acme.io"]);
    expect(hostAllowed("hooks.example.com", allowed)).toBe(true);
    expect(hostAllowed("api.acme.io", allowed)).toBe(true);
    expect(hostAllowed("acme.io", allowed)).toBe(false);
    expect(hostAllowed("evilacme.io", allowed)).toBe(false);
    expect(hostAllowed("hooks.example.com.evil.com", allowed)).toBe(false);
  });
  it("only allows https, allow-listed hosts, no credentials", () => {
    expect(checkUrl("https://hooks.example.com/x?y=1", allowed).hostname).toBe("hooks.example.com");
    expect(() => checkUrl("http://hooks.example.com/", allowed)).toThrow(/https/);
    expect(() => checkUrl("https://user:pw@hooks.example.com/", allowed)).toThrow(/credentials/);
    expect(() => checkUrl("https://other.com/", allowed)).toThrow(/allow-list/);
    expect(() => checkUrl("https://hooks.example.com/", [])).toThrow(/No hosts/);
    expect(() => checkUrl("not a url", allowed)).toThrow(SsrfBlockedError);
    expect(() => checkUrl("https://169.254.169.254/latest", ["169.254.169.254"])).toThrow(SsrfBlockedError);
  });
});

describe("DNS resolution checks", () => {
  it("refuses a host that resolves to any private address (incl. rebinding answers)", async () => {
    await expect(resolveSafeAddress("hooks.example.com", async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }])).rejects.toThrow(/private/);
    await expect(resolveSafeAddress("hooks.example.com", async () => [{ address: "::1", family: 6 }])).rejects.toThrow(SsrfBlockedError);
    await expect(resolveSafeAddress("hooks.example.com", async () => [])).rejects.toThrow(/resolve/);
    await expect(resolveSafeAddress("hooks.example.com", async () => { throw new Error("ENOTFOUND"); })).rejects.toThrow(/resolve/);
  });
  it("returns the checked public address to connect to", async () => {
    expect(await resolveSafeAddress("hooks.example.com", async () => [{ address: "93.184.216.34", family: 4 }])).toEqual({ address: "93.184.216.34", family: 4 });
  });
  it("safeHttpRequest never connects when the host resolves to metadata", async () => {
    await expect(
      safeHttpRequest({
        url: "https://hooks.example.com/hook",
        method: "POST",
        headers: {},
        body: "{}",
        allowedHosts: ["hooks.example.com"],
        timeoutMs: 1000,
        resolve: async () => [{ address: "169.254.169.254", family: 4 }],
      })
    ).rejects.toThrow(SsrfBlockedError);
  });
});
