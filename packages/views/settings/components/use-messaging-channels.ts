"use client";

import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import { larkInstallationsOptions } from "@multica/core/lark";
import { weixinInstallationsOptions } from "@multica/core/weixin";
import type {
  Agent,
  LarkInstallation,
  WeixinInstallation,
} from "@multica/core/types";
import type { ChannelIntegration } from "./settings-navigation";

export type ChannelConnection =
  | { channel: "lark"; installation: LarkInstallation }
  | { channel: "weixin"; installation: WeixinInstallation };

export function channelChatLink(
  connection: ChannelConnection,
): string | undefined {
  switch (connection.channel) {
    case "lark":
      return connection.installation.app_id
        ? `https://${connection.installation.region === "lark" ? "applink.larksuite.com" : "applink.feishu.cn"}/client/bot/open?appId=${encodeURIComponent(connection.installation.app_id)}`
        : undefined;
    default:
      return undefined;
  }
}

export function useMessagingChannels() {
  const wsId = useWorkspaceId();
  const { member, userId, role } = useCurrentMember(wsId);
  const enabled = !!wsId && !!member;
  const lark = useQuery({ ...larkInstallationsOptions(wsId), enabled });
  const weixin = useQuery({ ...weixinInstallationsOptions(wsId), enabled });
  const queries = { lark, weixin };
  const connections: ChannelConnection[] = [
    ...(lark.data?.installations ?? []).map((installation) => ({
      channel: "lark" as const,
      installation,
    })),
    ...(weixin.data?.installations ?? []).map((installation) => ({
      channel: "weixin" as const,
      installation,
    })),
  ].filter(({ installation }) => installation.status === "active");
  const isAdmin = role === "owner" || role === "admin";
  const canManage = (channel: ChannelIntegration, agent: Agent) =>
    !!member &&
    (isAdmin ||
      ((channel === "lark" ||
        channel === "weixin") &&
        agent.owner_id === userId));
  const available = (channel: ChannelIntegration) =>
    queries[channel].data?.configured === true &&
    queries[channel].data?.install_supported === true;

  return { wsId, queries, connections, isAdmin, canManage, available };
}
