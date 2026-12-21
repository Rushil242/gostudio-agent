// The wordmark: a teal-to-sky gradient tile and the product name.
export function Logo({ size = "md" }: { size?: "md" | "lg" }) {
  const tile = size === "lg" ? "h-10 w-10 text-lg" : "h-7 w-7 text-sm";
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`${tile} grid place-items-center rounded-lg bg-gradient-to-br from-teal-500 to-sky-500 font-bold text-white shadow-sm`}>G</span>
      <span className={`${size === "lg" ? "text-2xl" : "text-base"} font-semibold tracking-tight text-slate-900`}>
        GoStudio <span className="text-teal-600">Agent</span>
      </span>
    </span>
  );
}
