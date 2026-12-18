"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuthStore } from "@multica/core/auth";
import { CliRemoteAuthorizePage } from "@multica/views/auth";
import { Loader2 } from "@multica/ui/icons";

// Opened from the URL `multica login --remote` prints (MUL-11130).
function CliAuthorizeRouteContent() {
  const searchParams = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const isLoading = useAuthStore((s) => s.isLoading);
  if (isLoading || !user) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <Loader2 className="size-6 animate-spin text-muted-foreground motion-reduce:animate-none" />
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <CliRemoteAuthorizePage
        email={user.email}
        codeChallenge={searchParams.get("code_challenge") ?? ""}
      />
    </div>
  );
}

export default function CliAuthorizeRoutePage() {
  return (
    <Suspense fallback={null}>
      <CliAuthorizeRouteContent />
    </Suspense>
  );
}
