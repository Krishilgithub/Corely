import { brandLight } from "@/lib/theme/brand-tokens";
/** Escapes text for HTML element content and attribute values. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The invite email. Every value is escaped: `name` is typed by whoever sends the invite
 * and must never become markup in the recipient's mail client (ENT-13).
 */
export function inviteEmailHtml(input: { name: string; temporaryPassword: string; loginUrl: string }): string {
  const name = escapeHtml(input.name);
  const password = escapeHtml(input.temporaryPassword);
  const loginUrl = escapeHtml(input.loginUrl);
  return `
      <div style="font-family: Arial, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto; border: 1px solid #e4e4e7; border-radius: 8px;">
        <h2 style="color: ${brandLight.text};">Welcome to Noviant</h2>
        <p>Hi ${name},</p>
        <p>You have been invited to join your team's workspace on Noviant.</p>
        <div style="background-color: #f4f4f5; padding: 15px; border-radius: 6px; margin: 20px 0;">
          <p style="margin: 0; font-size: 14px; color: #52525b;">Your temporary password is:</p>
          <p style="margin: 5px 0 0 0; font-size: 20px; font-weight: bold; letter-spacing: 2px;">${password}</p>
        </div>
        <p>Please login and change your password as soon as possible.</p>
        <a href="${loginUrl}" style="display: inline-block; background-color: ${brandLight.fill}; color: ${brandLight.fg}; padding: 10px 20px; text-decoration: none; border-radius: 6px; margin-top: 10px;">Login to Noviant</a>
      </div>
    `;
}
