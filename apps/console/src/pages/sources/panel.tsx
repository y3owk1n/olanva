export function Panel({
  id,
  title,
  lede,
  action,
  children,
}: {
  id: string;
  title: string;
  lede?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={id} className="text-lg font-semibold">
            {title}
          </h2>
          {lede && <p className="mt-0.5 text-sm text-muted-foreground">{lede}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
