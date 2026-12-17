import { getMemberAccessToken } from "@/lib/member-auth";

export interface PlatformCommunity {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  image_url: string | null;
  status: string;
  membership: { id: string; status: string; joined_at: string } | null;
}

export interface PlatformPost {
  id: string;
  scope: "general" | "community";
  community_id: string | null;
  author_member_id?: string | null;
  body: string;
  media_url?: string | null;
  is_official?: boolean;
  published_at: string;
  community: PlatformCommunity | null;
  author: { id: string; full_name: string; city: string | null; province: string | null } | null;
}

export interface PlatformProfile {
  id: string;
  full_name: string;
  phone: string;
  phone_e164: string;
  email: string | null;
  city: string | null;
  province: string | null;
  status: string;
}

export interface PlatformBootstrap {
  profile: PlatformProfile;
  communities: PlatformCommunity[];
  memberships: Array<{ id: string; community_id: string; status: string; joined_at: string }>;
  posts: PlatformPost[];
}

export interface PlatformConversation {
  id: string;
  updated_at: string;
  last_message_at: string | null;
  other_member: { id: string; full_name: string; city: string | null; province: string | null } | null;
  last_message: { body: string; created_at: string; sender_member_id: string } | null;
}

export interface PlatformMessage {
  id: string;
  conversation_id: string;
  sender_member_id: string;
  body: string;
  created_at: string;
  sender: { id: string; full_name: string } | null;
}

async function request<T>(action: string, options: { method?: "GET" | "POST"; body?: unknown; query?: Record<string, string> } = {}): Promise<T> {
  const token = await getMemberAccessToken();
  if (!token) throw new Error("A tua sessão terminou. Inicia sessão novamente.");
  const params = new URLSearchParams({ action });
  for (const [key, value] of Object.entries(options.query || {})) params.set(key, value);
  const response = await fetch(`/.netlify/functions/member-platform?${params.toString()}`, {
    method: options.method || "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(String(payload?.message || "Não foi possível concluir o pedido."));
    Object.assign(error, { status: response.status, code: payload?.code });
    throw error;
  }
  return payload as T;
}

export const registerMemberProfile = (body: { full_name: string; phone: string; city: string; province: string; accepted_terms: true }) =>
  request<{ profile: PlatformProfile }>("register-profile", { method: "POST", body });
export const getPlatformBootstrap = () => request<PlatformBootstrap>("bootstrap");
export const joinCommunity = (community_id: string) => request("join-community", { method: "POST", body: { community_id } });
export const leaveCommunity = (community_id: string) => request("leave-community", { method: "POST", body: { community_id } });
export const publishCommunityPost = (community_id: string, body: string) =>
  request<{ post: PlatformPost }>("publish", { method: "POST", body: { community_id, body } });
export const addPostComment = (post_id: string, body: string) =>
  request("comment", { method: "POST", body: { post_id, body } });
export const getConversations = () => request<{ conversations: PlatformConversation[] }>("conversations");
export const getMessages = (conversation_id: string) =>
  request<{ messages: PlatformMessage[] }>("messages", { query: { conversation_id } });
export const startConversation = (member_id: string) =>
  request<{ conversation_id: string }>("start-conversation", { method: "POST", body: { member_id } });
export const sendPlatformMessage = (conversation_id: string, body: string) =>
  request<{ message: PlatformMessage }>("send-message", { method: "POST", body: { conversation_id, body } });
