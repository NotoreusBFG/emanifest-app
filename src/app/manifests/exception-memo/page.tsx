import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { buildMemoSections, memoTitle } from "@/lib/exceptionReport/memo";
import { manifestCopyRows } from "@/lib/exceptionReport/pdf";
import { loadMemo } from "@/services/memoService";
import { MemoTools } from "./MemoTools";

export const dynamic = "force-dynamic";

export default async function ExceptionMemoPage({ searchParams }: { searchParams: Promise<{ mtn?: string }> }) {
  const { mtn } = await searchParams;
  const result = mtn ? await loadMemo(mtn, { withLink: true }) : null;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <style>{`@media print { .no-print { display: none !important; } body { background: white !important; } .memo-break { break-before: page; } }`}</style>
      <Link href="/dashboard" className="no-print text-sm text-brand-blue underline">
        &larr; Back to dashboard
      </Link>
      {!result || !result.ok ? (
        <Card className="mt-4 p-5">
          <p className="text-sm text-red-600">
            {result ? result.error : 'No manifest was chosen. Open this from a manifest that shows "Exception Report due".'}
          </p>
        </Card>
      ) : (
        <>
          <MemoTools
            mtn={result.memo.data.mtn}
            stepsTaken={result.memo.stepsTaken}
            note={result.memo.note}
            eManifestUrl={result.eManifestUrl}
            isDirectLink={result.isDirectLink}
          />
          <article className="mt-6 rounded-md bg-white p-6 text-sm text-gray-900">
            <h1 className="text-xl font-bold">{memoTitle(result.memo.data.mtn)}</h1>
            {buildMemoSections(result.memo).map((section) => {
              const List = section.numbered ? "ol" : "ul";
              return (
                <section key={section.title} className="mt-4">
                  <h2 className="font-bold">{section.title}</h2>
                  <List className={`mt-1 ${section.numbered ? "list-decimal pl-5" : ""}`}>
                    {section.lines.map((line, i) => (
                      <li key={i} className="mt-1 whitespace-pre-wrap">
                        {line}
                      </li>
                    ))}
                  </List>
                </section>
              );
            })}
            <section className="memo-break mt-8 border-t border-gray-300 pt-4">
              {manifestCopyRows(result.memo.data, result.memo.generatedAt).map((row, i) => (
                <p key={i} className={`${row.bold ? "font-bold" : ""} ${row.gap ? "mt-2" : ""}`}>
                  {row.text}
                </p>
              ))}
            </section>
          </article>
        </>
      )}
    </div>
  );
}
