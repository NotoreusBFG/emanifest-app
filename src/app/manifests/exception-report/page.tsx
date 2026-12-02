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
      <h1 className="mt-3 text-2xl font-bold text-brand-navy">Send exception report</h1>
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
  return <ExceptionReportForm draft={result.draft} resendRequested={resend} />;
}
