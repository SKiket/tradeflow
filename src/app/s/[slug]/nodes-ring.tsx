/** Kit motif: overlapping mint + amber outline rings. */
export function NodesRingMotif({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 90 90"
      className={`tf-nodes-ring ${className ?? "h-[70%] w-[70%]"}`}
      aria-hidden
    >
      <circle
        cx="32"
        cy="45"
        r="26"
        fill="none"
        strokeWidth="5"
        className="tf-nodes-ring-mint"
      />
      <circle
        cx="58"
        cy="45"
        r="26"
        fill="none"
        strokeWidth="5"
        className="tf-nodes-ring-amber"
      />
    </svg>
  );
}
