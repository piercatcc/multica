"use client";

import { useState } from "react";
import { cn } from "@multica/ui/lib/utils";
import { LarkMark } from "../settings/components/lark-mark";

export function AppLogo({
  slug,
  name,
  logo,
  className,
}: {
  slug: string;
  name?: string;
  logo?: string | null;
  className?: string;
}) {
  const [failed, setFailed] = useState<string>();
  const lark = slug === "feishu" || slug === "lark";
  if (!lark && logo && failed !== logo) {
    return (
      <img
        src={logo}
        alt=""
        className={cn("h-8 w-8 shrink-0 rounded-xs bg-muted object-contain", className)}
        onError={() => setFailed(logo)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xs bg-muted text-caption font-semibold text-muted-foreground",
        lark && "border border-brand/20 bg-brand/10 text-brand",
        className,
      )}
    >
      {lark ? <LarkMark className="size-[62%]" /> : (name || slug).charAt(0).toUpperCase()}
    </span>
  );
}
