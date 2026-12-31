import Link from "next/link";
import SimplePageLayout from "../../components/landing/SimplePageLayout";

export const metadata = {
  title: "Blog | Noviant",
  description: "Updates and write-ups from the Noviant team.",
};

export default function BlogPage() {
  return (
    <SimplePageLayout title="Blog" description="Updates and write-ups from the Noviant team.">
      <div className="not-prose rounded-2xl border border-dashed border-hairline bg-surface p-8 text-center flex flex-col items-center gap-3">
        <h2 className="text-lg font-semibold tracking-tight text-text-primary">No posts yet</h2>
        <p className="text-base leading-relaxed text-text-secondary max-w-md">
          We haven&apos;t published anything here yet. For what has shipped so far, see the changelog.
        </p>
        <Link href="/changelog" className="ui-btn ui-btn--secondary mt-2">
          Read the changelog
        </Link>
      </div>
    </SimplePageLayout>
  );
}
