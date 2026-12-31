"use client";

import { useState } from "react";
import { ArrowRight, Copy, Mail } from "lucide-react";
import SimplePageLayout from "../../components/landing/SimplePageLayout";
import { CONTACT_EMAIL } from "../../components/landing/site";
import { advanceOnEnter } from "../login/phone-form";

/*
 * There is no contact API, so the form does not send anything itself.
 * Submitting it opens the visitor's own email app with the message filled in,
 * addressed to CONTACT_EMAIL. The address is also shown as plain, selectable text.
 */
export default function ContactPage() {
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const name = `${data.get("firstName") ?? ""} ${data.get("lastName") ?? ""}`.trim();
    const company = String(data.get("company") ?? "").trim();
    const email = String(data.get("email") ?? "").trim();
    const message = String(data.get("message") ?? "").trim();

    const subject = company ? `Noviant enquiry from ${company}` : "Noviant enquiry";
    const body = `${message}\n\n${name}${company ? `, ${company}` : ""}\n${email}`;
    window.location.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    setOpened(true);
  };

  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      setCopied(true);
    } catch {
      // Clipboard can be blocked; the address stays selectable on the page.
      setCopied(false);
    }
  };

  const labelClass = "text-sm font-medium text-text-primary";

  return (
    <SimplePageLayout
      title="Contact Us"
      description="Questions about Noviant, pricing, security or the roadmap? Email us and a person will read it."
    >
      <div className="not-prose flex flex-col gap-8">
        <div className="rounded-2xl border border-hairline bg-surface p-6 sm:p-8 shadow-2xs flex flex-col gap-3">
          <h2 className="text-base font-semibold text-text-primary">Email</h2>
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-2 min-w-0 text-lg font-semibold text-text-primary select-all break-all">
              <Mail size={18} className="shrink-0 text-icon-secondary" aria-hidden="true" />
              {CONTACT_EMAIL}
            </span>
            <button type="button" onClick={copyEmail} className="ui-btn ui-btn--secondary ui-btn--sm max-[1024px]:!h-11 max-[1024px]:!px-4">
              <Copy size={14} aria-hidden="true" />
              {copied ? "Copied" : "Copy address"}
            </button>
          </div>
          <p className="text-sm text-text-secondary">
            This is the only way to reach us right now. There is no phone line or office address.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          onKeyDown={advanceOnEnter}
          className="rounded-2xl border border-hairline bg-surface p-6 sm:p-8 shadow-2xs flex flex-col gap-5"
          aria-describedby="contact-form-note"
        >
          <div className="flex flex-col gap-1">
            <h2 className="text-base font-semibold text-text-primary">Write your message here</h2>
            <p id="contact-form-note" className="text-sm text-text-secondary">
              This form doesn&apos;t send anything by itself. It opens your email app with the message filled in,
              addressed to {CONTACT_EMAIL}, so you can review and send it.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div className="flex flex-col gap-2">
              <label htmlFor="firstName" className={labelClass}>First name</label>
              <input required type="text" id="firstName" name="firstName" autoComplete="given-name" autoCapitalize="words" enterKeyHint="next" className="ui-input max-[1024px]:!h-12" placeholder="Jane" />
            </div>
            <div className="flex flex-col gap-2">
              <label htmlFor="lastName" className={labelClass}>Last name</label>
              <input required type="text" id="lastName" name="lastName" autoComplete="family-name" autoCapitalize="words" enterKeyHint="next" className="ui-input max-[1024px]:!h-12" placeholder="Doe" />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="email" className={labelClass}>Work email</label>
            <input required type="email" id="email" name="email" autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="next" className="ui-input max-[1024px]:!h-12" placeholder="jane@company.com" />
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="company" className={labelClass}>Company name</label>
            <input type="text" id="company" name="company" autoComplete="organization" autoCapitalize="words" enterKeyHint="next" className="ui-input max-[1024px]:!h-12" placeholder="Acme Corp" />
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="message" className={labelClass}>How can we help?</label>
            <textarea
              required
              id="message"
              name="message"
              rows={4}
              className="ui-input !resize-none"
              placeholder="Tell us about your team and what you're looking to achieve..."
            />
          </div>

          <button type="submit" className="ui-btn ui-btn--primary ui-btn--lg ui-btn--block mt-2">
            Open in my email app <ArrowRight size={16} aria-hidden="true" />
          </button>

          {opened && (
            <p role="status" className="text-sm text-text-secondary">
              Your email app should now be open with this message. It is not sent until you press send there. If
              nothing opened, copy the address above and email us directly.
            </p>
          )}
        </form>
      </div>
    </SimplePageLayout>
  );
}
