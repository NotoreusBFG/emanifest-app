export class EmailNotConfiguredError extends Error {
  constructor() {
    super("Email sending isn't configured (missing Resend credentials) — share the link manually instead.");
    this.name = "EmailNotConfiguredError";
  }
}

/**
 * Direct Resend REST integration — mirrors src/lib/sms/twilioClient.ts's
 * reasoning: a single API call doesn't need the `resend` npm package, and
 * staying dependency-free avoids any repeat of the Node-version/SDK
 * surprises that came up elsewhere in this project (see
 * scripts/add-transporter-credentials.ts's history). No email provider is
 * configured anywhere in this project yet — this needs a real Resend
 * account/API key before it can send anything; callers should treat
 * EmailNotConfiguredError as an expected, handled case, not a bug.
 */
export async function sendEmail(to: string, subject: string, body: string): Promise<void> {
  await sendEmailWithOptions({ to: [to], subject, text: body });
}

export interface EmailAttachment {
  filename: string;
  content: Uint8Array;
}

export interface SendEmailOptions {
  to: string[];
  subject: string;
  text: string;
  cc?: string[];
  /** Where replies go. The From address is always the app's own verified domain. */
  replyTo?: string;
  attachments?: EmailAttachment[];
}

/**
 * Same Resend call as sendEmail, with CC, reply-to and attachments (used by the
 * exception report letter). Returns Resend's message id when it gives one.
 */
export async function sendEmailWithOptions(options: SendEmailOptions): Promise<string | null> {
  const apiKey = process.env.RESEND_API_KEY;
  const domain = process.env.RESEND_EMAIL_DOMAIN;
  if (!apiKey || !domain) {
    throw new EmailNotConfiguredError();
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      // RESEND_API_KEY/RESEND_EMAIL_DOMAIN both come from the Vercel
      // Marketplace Resend integration (see `vercel integration add
      // resend/resend-email`) -- the domain itself still needs its DNS
      // records verified in Resend before sending actually works;
      // provisioning the integration alone doesn't verify it.
      from: `ManifestMate <notifications@${domain}>`,
      to: options.to,
      subject: options.subject,
      text: options.text,
      ...(options.cc?.length ? { cc: options.cc } : {}),
      ...(options.replyTo ? { reply_to: options.replyTo } : {}),
      ...(options.attachments?.length
        ? {
            attachments: options.attachments.map((a) => ({
              filename: a.filename,
              content: Buffer.from(a.content).toString("base64"),
            })),
          }
        : {}),
    }),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Resend send failed (${res.status}): ${detail}`);
  }
  try {
    const data = (await res.json()) as { id?: string };
    return data.id ?? null;
  } catch {
    return null;
  }
}
