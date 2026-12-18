"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuthStore } from "@multica/core/auth";
import { McpOAuthAuthorizePage } from "@multica/views/auth";
import { Loader2 } from "@multica/ui/icons";

function McpOAuthAuthorizeRouteContent() {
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
      <McpOAuthAuthorizePage
        email={user.email}
        params={{
          clientId: searchParams.get("client_id") ?? "",
          redirectUri: searchParams.get("redirect_uri") ?? "",
          responseType: searchParams.get("response_type") ?? "",
          codeChallenge: searchParams.get("code_challenge") ?? "",
          codeChallengeMethod: searchParams.get("code_challenge_method") ?? "",
          state: searchParams.get("state") ?? "",
          scope: searchParams.get("scope") ?? "",
          resource: searchParams.get("resource") ?? "",
        }}
        onRedirect={(url) => {
          window.location.assign(url);
        }}
      />
    </div>
  );
}

export default function McpOAuthAuthorizeRoutePage() {
  return (
    <Suspense fallback={null}>
      <McpOAuthAuthorizeRouteContent />
    </Suspense>
  );
}
