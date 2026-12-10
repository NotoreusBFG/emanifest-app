import Link from "next/link";
import { prepareExceptionReportAction } from "@/app/actions/exceptionReportActions";
import { Card } from "@/components/ui/Card";
import { ExceptionReportForm } from "./ExceptionReportForm";

export const dynamic = "force-dynamic";

export default async function ExceptionReportPage({
  searchParams,
}: {
  searchParams: Promise<{ mtn?: string; resend?: string }>;
}) {
  const { mtn, resend } = await searchParams;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <Link href="/dashboard" className="text-sm text-brand-blue underline">
        &larr; Back to dashboard
      </Link>
      <h1 className="mt-3 text-2xl font-bold text-brand-navy">Email a letter to the state agency</h1>
      {!mtn ? (
        <Card className="mt-4 p-5">
          <p className="text-sm text-gray-700">No manifest was chosen. Open this from a manifest that shows &quot;Exception Report due&quot;.</p>
        </Card>
      ) : (
        <Body mtn={mtn} resend={resend === "1"} />
      )}
    </div>
  );
}

async function Body({ mtn, resend }: { mtn: string; resend: boolean }) {
  const result = await prepareExceptionReportAction(mtn);
  if (!result.success) {
    return (
      <Card className="mt-4 p-5">
        <p className="text-sm text-red-600">❌ {result.error}</p>
      </Card>
    );
  }
  return (
    <>
      {result.draft.access === "admin-test" && (
        <Card className="mt-4 border-l-4 border-gray-500 p-4">
          <p className="text-sm font-semibold text-gray-700">
            Off for this state. Only an admin sees this, and only while test mode is on.
          </p>
        </Card>
      )}
      <ExceptionReportForm draft={result.draft} resendRequested={resend} />
    </>
  );
}
