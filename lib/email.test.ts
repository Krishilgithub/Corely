import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __setSmtpTransportForTests,
  escapeHtml,
  htmlToText,
  inviteTemplate,
  passwordResetTemplate,
  resolveProvider,
  safeUrl,
  sendEmail,
  sendInviteEmail,
  sendPasswordResetEmail,
} from "./email";

const EMAIL_VARS = [
  "EMAIL_PROVIDER",
  "RESEND_API_KEY",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASS",
  "SMTP_SECURE",
  "EMAIL_USER",
  "EMAIL_PASS",
  "EMAIL_FROM",
];

beforeEach(() => {
  for (const v of EMAIL_VARS) vi.stubEnv(v, "");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://corely.example.test");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  __setSmtpTransportForTests(null);
});

describe("provider selection", () => {
  it("honours EMAIL_PROVIDER and rejects unknown values", () => {
    expect(resolveProvider({ EMAIL_PROVIDER: "resend" })).toBe("resend");
    expect(resolveProvider({ EMAIL_PROVIDER: "SMTP" })).toBe("smtp");
    expect(resolveProvider({ EMAIL_PROVIDER: "log" })).toBe("log");
    expect(() => resolveProvider({ EMAIL_PROVIDER: "sendgrid" })).toThrow(/resend, smtp or log/);
  });

  it("infers the provider from the configured credentials", () => {
    expect(resolveProvider({ RESEND_API_KEY: "re_x" })).toBe("resend");
    expect(resolveProvider({ SMTP_HOST: "smtp.example.test" })).toBe("smtp");
    expect(resolveProvider({ EMAIL_USER: "a@b.c", EMAIL_PASS: "p" })).toBe("smtp");
    expect(resolveProvider({ NODE_ENV: "development" })).toBe("log");
    expect(resolveProvider({ NODE_ENV: "production" })).toBeNull();
  });

  it("reports not configured in production instead of pretending to send", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const r = await sendEmail({ to: "a@example.test", subject: "Hi", html: "<p>x</p>" });
    expect(r.success).toBe(false);
  });

  it("the log provider never claims delivery and refuses in production", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "log");
    const dev = await sendEmail({ to: "a@example.test", subject: "Hi", html: "<p>x</p>" });
    expect(dev).toMatchObject({ success: true, provider: "log", delivered: false });

    vi.stubEnv("NODE_ENV", "production");
    const prod = await sendPasswordResetEmail("a@example.test", "https://corely.example.test/reset-password?token=SECRET");
    expect(prod.success).toBe(false);
    const logged = vi.mocked(console.warn).mock.calls.flat().join(" ");
    expect(logged).not.toContain("SECRET");
    expect(logged).not.toContain("a@example.test");
  });
});

describe("resend", () => {
  it("posts to the Resend API with the right payload", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("EMAIL_FROM", "Noviant <no-reply@corely.example.test>");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "email_123" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const r = await sendEmail({ to: "user@example.test", subject: "Hello", html: "<p>Hi <b>there</b></p>" });
    expect(r).toMatchObject({ success: true, provider: "resend", id: "email_123", delivered: true });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers.Authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      from: "Noviant <no-reply@corely.example.test>",
      to: ["user@example.test"],
      subject: "Hello",
      html: "<p>Hi <b>there</b></p>",
      text: "Hi there",
    });
  });

  it("defaults the sender to no-reply@ the app host", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await sendEmail({ to: "user@example.test", subject: "x", html: "x" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).from).toBe("Noviant <no-reply@corely.example.test>");
  });

  it("returns the provider error without the API key", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_secret_key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ statusCode: 403, name: "validation_error", message: "Domain not verified" }), { status: 403 }),
      ),
    );
    const r = await sendEmail({ to: "user@example.test", subject: "x", html: "x" });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.message).toContain("Domain not verified");
      expect(r.error.message).not.toContain("re_secret_key");
    }
  });

  it("fails clearly when RESEND_API_KEY is missing", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "resend");
    const r = await sendEmail({ to: "user@example.test", subject: "x", html: "x" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.message).toMatch(/RESEND_API_KEY/);
  });

  it("never throws on network errors", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNRESET")));
    const r = await sendEmail({ to: "user@example.test", subject: "x", html: "x" });
    expect(r.success).toBe(false);
  });
});

describe("smtp", () => {
  it("sends through nodemailer and supports the legacy positional signature", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.example.test");
    vi.stubEnv("EMAIL_FROM", "Noviant <no-reply@corely.example.test>");
    const sendMail = vi.fn().mockResolvedValue({ messageId: "<abc@smtp>" });
    __setSmtpTransportForTests({ sendMail } as never);

    const r = await sendEmail("user@example.test", "Subject", "<p>Body</p>");
    expect(r).toMatchObject({ success: true, provider: "smtp", id: "<abc@smtp>" });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "user@example.test", subject: "Subject", html: "<p>Body</p>", text: "Body" }),
    );
  });

  it("reports SMTP failures", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.example.test");
    __setSmtpTransportForTests({ sendMail: vi.fn().mockRejectedValue(new Error("535 auth failed")) } as never);
    const r = await sendEmail({ to: "user@example.test", subject: "x", html: "x" });
    expect(r.success).toBe(false);
  });
});

describe("validation and escaping", () => {
  it("rejects bad recipients and header injection in the subject", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "log");
    expect((await sendEmail({ to: "not-an-email", subject: "x", html: "x" })).success).toBe(false);
    expect((await sendEmail({ to: "a@b.test\r\nBcc: x@y.test", subject: "x", html: "x" })).success).toBe(false);
    expect((await sendEmail({ to: "a@b.test", subject: "x\r\nBcc: evil@y.test", html: "x" })).success).toBe(false);
  });

  it("escapes HTML special characters", () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'y'`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;",
    );
  });

  it("only allows http(s) links", () => {
    expect(safeUrl("javascript:alert(1)")).toBe("#");
    expect(safeUrl("not a url")).toBe("#");
    expect(safeUrl("https://corely.example.test/a?b=1")).toBe("https://corely.example.test/a?b=1");
  });

  it("escapes user-controlled values in the invite template", () => {
    const t = inviteTemplate({
      inviterName: `<img src=x onerror=alert(1)>`,
      workspaceName: `Acme "Corp" & <Friends>`,
      link: `https://corely.example.test/invite?t=1"><script>`,
    });
    expect(t.html).not.toContain("<img src=x");
    expect(t.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(t.html).toContain("Acme &quot;Corp&quot; &amp; &lt;Friends&gt;");
    expect(t.html).not.toContain('"><script>');
    expect(t.subject).toBe(`You've been invited to Acme "Corp" & <Friends>`);
  });

  it("puts the reset link in both HTML and text bodies", () => {
    const t = passwordResetTemplate("https://corely.example.test/reset-password?token=abc&x=1");
    expect(t.html).toContain('href="https://corely.example.test/reset-password?token=abc&amp;x=1"');
    expect(t.text).toContain("https://corely.example.test/reset-password?token=abc&x=1");
  });

  it("sendInviteEmail uses the template", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.example.test");
    const sendMail = vi.fn().mockResolvedValue({ messageId: "1" });
    __setSmtpTransportForTests({ sendMail } as never);
    await sendInviteEmail("new@example.test", { inviterName: "Ana", workspaceName: "Acme", link: "https://corely.example.test/x" });
    expect(sendMail.mock.calls[0][0].subject).toBe("You've been invited to Acme");
  });

  it("htmlToText keeps link targets and decodes entities", () => {
    expect(htmlToText('<p>Hi &amp; <a href="https://x.test">go</a></p>')).toBe("Hi & go (https://x.test)");
  });
});
