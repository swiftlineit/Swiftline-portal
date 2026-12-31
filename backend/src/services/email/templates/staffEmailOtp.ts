import type { EmailTemplateContext } from "./index.js";
import type { EmailContent } from "../layout.js";
import { asNumber, asText, firstNameOf } from "../format.js";

export function staffEmailOtpTemplate({ payload, recipientName }: EmailTemplateContext): EmailContent {
  const minutes = asNumber(payload.expiresInMinutes, 10);
  return {
    subject: "Verify your email for your Swiftline staff account",
    preheader: "Verify your email to complete Swiftline staff onboarding.",
    heading: "Verify your staff email",
    blocks: [
      { kind: "paragraph", text: `Hello ${firstNameOf(recipientName)},` },
      { kind: "paragraph", text: "Share this verification code only with the Swiftline Admin or HR colleague who is adding your staff account." },
      { kind: "code", value: asText(payload.code, "") },
      { kind: "callout", tone: "warning", text: `This code expires in ${minutes} minutes and can be used once. If you were not expecting a Swiftline staff account, ignore this email.` }
    ]
  };
}
