import type { RuntimeConfig } from "../shared/runtime-config";

export function isLoopback(url: URL): boolean {
  return !url.username && !url.password &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

export function isLocalRuntime(config: RuntimeConfig): boolean {
  try {
    const api = new URL(config.apiUrl);
    const web = new URL(config.appUrl);
    const socket = new URL(config.wsUrl);
    return [api, web].every((url) => isLoopback(url) && ["http:", "https:"].includes(url.protocol)) &&
      isLoopback(socket) && ["ws:", "wss:"].includes(socket.protocol);
  } catch {
    return false;
  }
}

export function isLocalRenderer(source: string, expected: string): boolean {
  try {
    const frame = new URL(source);
    const entry = new URL(expected);
    if (entry.protocol === "file:") {
      frame.hash = "";
      return frame.href === entry.href;
    }
    return ["http:", "https:"].includes(entry.protocol) && isLoopback(entry) &&
      isLoopback(frame) && entry.origin === frame.origin;
  } catch {
    return false;
  }
}

export async function localLogin(config: RuntimeConfig): Promise<unknown> {
  if (!isLocalRuntime(config)) throw new Error("Local server required");
  const response = await fetch(new URL("/auth/local", config.apiUrl), {
    method: "POST",
    headers: { "X-Multica-Local": "1" },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Local sign-in failed");
  return response.json();
}
