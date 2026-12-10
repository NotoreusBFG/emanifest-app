import { NextResponse } from "next/server";
import { buildMemoPdf } from "@/lib/exceptionReport/memo";
import { loadMemo } from "@/services/memoService";

export const dynamic = "force-dynamic";

/** PDF of the exception memo with the manifest copy appended. Signed-in user, own RCRAInfo access. */
export async function GET(_request: Request, { params }: { params: Promise<{ mtn: string }> }) {
  const { mtn } = await params;
  const result = await loadMemo(mtn);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return new NextResponse(new Uint8Array(buildMemoPdf(result.memo)), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="exception-memo-${result.memo.data.mtn}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
