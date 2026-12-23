export function ProfileSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-live="polite">
      <div className="h-3 w-24 animate-pulse rounded bg-muted" />
      <div className="h-40 w-full animate-pulse rounded-md bg-muted" />
      <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
      <div className="h-3 w-48 animate-pulse rounded bg-muted" />
    </div>
  );
}
