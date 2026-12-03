"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { sendExceptionReportAction, type ExceptionReportDraft } from "@/app/actions/exceptionReportActions";
import { buildExceptionLetter } from "@/lib/exceptionReport/letter";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";

export function ExceptionReportForm({ draft, resendRequested }: { draft: ExceptionReportDraft; resendRequested: boolean }) {
  const { data } = draft;
  const [stepsTaken, setStepsTaken] = useState("");
  const [agencyEmail, setAgencyEmail] = useState(draft.agencyEmail ?? "");
  const [facilityEmail, setFacilityEmail] = useState(draft.facilityEmail ?? "");
  const [transporterEmails, setTransporterEmails] = useState<Record<string, string>>(
    Object.fromEntries(draft.transporters.map((t) => [t.epaSiteId, t.email ?? ""]))
  );
  const [resend, setResend] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const letter = useMemo(
    () => buildExceptionLetter({ data, stepsTaken, agencyName: draft.agencyName, senderEmail: draft.userEmail }),
    [data, stepsTaken, draft.agencyName, draft.userEmail]
  );

  const alreadySent = !!draft.previouslySent;
  const locked = alreadySent && !(resendRequested || resend);
  const sentNow = result?.ok === true;

  const send = () => {
    setResult(null);
    startTransition(async () => {
      const res = await sendExceptionReportAction({
        mtn: data.mtn,
        stepsTaken,
        agencyEmail,
        facilityEmail,
        transporterEmails: draft.transporters.map((t) => ({ epaSiteId: t.epaSiteId, email: transporterEmails[t.epaSiteId] ?? "" })),
        resend: alreadySent,
      });
      setResult(
        res.success
          ? {
              ok: true,
              message: res.testMode
                ? `TEST email sent ${new Date(res.sentAt).toLocaleString()} to ${res.deliveredTo.join(", ")} only (CC: you). Nothing went to the real recipients, and the manifest is not marked as sent.${res.warning ? " " + res.warning : ""}`
                : `Sent ${new Date(res.sentAt).toLocaleString()}.${res.warning ? " " + res.warning : ""}`,
            }
          : { ok: false, message: res.error }
      );
    });
  };

  return (
    <div className="mt-4 flex flex-col gap-4">
      <Card className="border-l-4 border-amber-500 p-4">
        <p className="text-sm font-semibold text-brand-navy">This letter does not file the Exception Report.</p>
        <p className="mt-1 text-sm text-gray-700">
          Since 12/1/2025, generators file Exception Reports electronically in e-Manifest (Certifier role). EPA&apos;s
          web services do not include an exception report submission, so ManifestMate cannot file it for you. This email
          asks the facility for the signed copy and tells the state agency what you are doing about it. File the report
          itself in RCRAInfo as well.
          {draft.rcrainfoUrl && (
            <>
              {" "}
              <a href={draft.rcrainfoUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-blue underline">
                Open RCRAInfo
              </a>
            </>
          )}
        </p>
      </Card>

      {draft.testMode && (
        <Card className="border-l-4 border-red-500 p-4">
          <p className="text-sm font-semibold text-red-700">Test mode is on.</p>
          <p className="mt-1 text-sm text-gray-700">
            {draft.testAddress
              ? `This letter will be delivered only to ${draft.testAddress} (you are CC'd). The agency, facility and transporter addresses below are not emailed; they are listed at the top of the test email instead.`
              : "No test address is saved, so nothing can be sent until an admin sets one on the Admin page."}
          </p>
        </Card>
      )}

      {alreadySent && (
        <Card className="p-4">
          <p className="text-sm text-gray-700">
            ✔ An exception report letter was already sent on {new Date(draft.previouslySent!.sentAt).toLocaleString()} to{" "}
            {(draft.previouslySent!.recipients.deliveredTo?.length
              ? draft.previouslySent!.recipients.deliveredTo
              : [draft.previouslySent!.recipients.agency, draft.previouslySent!.recipients.facility].filter(Boolean)
            ).join(" and ")}.
          </p>
          {!resendRequested && !resend && !sentNow && (
            <button type="button" onClick={() => setResend(true)} className="mt-2 text-sm font-medium text-brand-blue underline">
              Send another (resend)
            </button>
          )}
        </Card>
      )}

      <Card className="p-5">
        <h2 className="text-lg font-bold text-brand-navy">Recipients</h2>
        <div className="mt-3 flex flex-col gap-4">
          <Input
            id="agencyEmail"
            type="email"
            label={`State agency${draft.agencyName ? ` (${draft.agencyName})` : draft.stateCode ? ` (${draft.stateCode})` : ""}`}
            value={agencyEmail}
            onChange={(e) => setAgencyEmail(e.target.value)}
            hint={
              draft.agencyEmail
                ? "From the state setting."
                : `No address is saved for ${draft.stateCode ?? "this state"} yet. Type it here (an admin can save it on the Admin page).`
            }
            disabled={locked || sentNow}
          />
          <Input
            id="facilityEmail"
            type="email"
            label={`Designated facility (${data.facility.name})`}
            value={facilityEmail}
            onChange={(e) => setFacilityEmail(e.target.value)}
            hint={draft.facilityEmail ? "From the email on file in RCRAInfo." : "RCRAInfo has no email on file for this facility. Type it here."}
            disabled={locked || sentNow}
          />
          {draft.transporters.map((t) => (
            <Input
              key={t.epaSiteId}
              id={`transporter-${t.epaSiteId}`}
              type="email"
              label={`Transporter (${t.name}), optional`}
              value={transporterEmails[t.epaSiteId] ?? ""}
              onChange={(e) => setTransporterEmails((prev) => ({ ...prev, [t.epaSiteId]: e.target.value }))}
              hint={t.email ? "From the saved default or the email on file." : "No email on file. Leave blank to skip this transporter."}
              disabled={locked || sentNow}
            />
          ))}
          <p className="text-sm text-gray-600">
            CC: <strong>{draft.userEmail}</strong> (you). Replies go to you.
          </p>
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="text-lg font-bold text-brand-navy">What has been done to track the shipment</h2>
        <textarea
          value={stepsTaken}
          onChange={(e) => setStepsTaken(e.target.value)}
          rows={5}
          maxLength={4000}
          placeholder="For example: who you contacted (transporter, facility), when, and what they said."
          disabled={locked || sentNow}
          className="mt-3 w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-brand-blue focus:outline-none focus:ring-1 focus:ring-brand-blue"
        />
      </Card>

      <Card className="p-5">
        <h2 className="text-lg font-bold text-brand-navy">Review the letter</h2>
        <p className="mt-1 text-sm text-gray-600">
          Subject: <strong>{letter.subject}</strong>. A PDF copy of the manifest (manifest-{data.mtn}.pdf) is attached.
        </p>
        <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-gray-50 p-3 text-xs text-gray-800">
          {letter.text}
        </pre>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={send} disabled={isPending || locked || sentNow}>
          {isPending ? "Sending..." : alreadySent ? "Send again" : "Send exception report"}
        </Button>
        <Link href="/dashboard" className="text-sm text-gray-600 underline">
          {sentNow ? "Back to dashboard" : "Cancel"}
        </Link>
      </div>
      {result && (
        <p className={`text-sm ${result.ok ? "text-green-700" : "text-red-600"}`}>
          {result.ok ? "✅" : "❌"} {result.message}
        </p>
      )}
    </div>
  );
}
