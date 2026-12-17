import { randomUUID } from "node:crypto";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").replace(/\/+$/, "");
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const OWNER_EMAIL = "hgconnect1@gmail.com";

const json = (status, data) => Response.json(data, {
  status,
  headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
});
const digits = (value) => String(value || "").replace(/\D/g, "");
const enc = (value) => encodeURIComponent(String(value));

async function db(path, init = {}) {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("A ligação segura ao Supabase não está configurada.");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  const raw = await response.text();
  const data = raw ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : null;
  if (!response.ok) {
    const message = data && typeof data === "object" ? data.message || data.details || data.hint : data;
    throw new Error(`Supabase ${response.status}: ${message || "pedido recusado"}`);
  }
  return data;
}

async function authUser(request) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !SUPABASE_URL || !ANON_KEY) return null;
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON_KEY, authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  return response.json();
}

async function memberFor(user) {
  if (!user?.id || (!user.phone_confirmed_at && !user.email_confirmed_at)) return null;
  const rows = await db("members?select=id,auth_user_id,full_name,phone,phone_e164,email,city,province,status&auth_user_id=eq." + enc(user.id) + "&limit=1");
  return rows[0] || null;
}

async function requireMember(request) {
  const user = await authUser(request);
  if (!user || (!user.phone_confirmed_at && !user.email_confirmed_at)) return { error: json(401, { message: "Confirma o teu e-mail antes de entrar na Encontre+." }) };
  const member = await memberFor(user);
  if (!member) return { error: json(409, { code: "PROFILE_REQUIRED", message: "Conclui a criação do teu perfil para continuar." }), user };
  if (["blocked", "suspended"].includes(member.status)) return { error: json(403, { message: "Esta conta está temporariamente sem acesso. Contacta a equipa Encontre+." }) };
  return { user, member };
}

async function requireOwner(request) {
  const user = await authUser(request);
  return user && user.email?.toLowerCase() === OWNER_EMAIL && user.app_metadata?.role === "super_admin" ? user : null;
}

async function activeCommunities() {
  return db("communities?select=id,name,slug,description,image_url,status&status=eq.active&archived_at=is.null&order=name.asc");
}

async function bootstrap(member) {
  const [communities, memberships, generalPosts] = await Promise.all([
    activeCommunities(),
    db("platform_community_memberships?select=id,community_id,status,joined_at&member_id=eq." + enc(member.id) + "&status=eq.active"),
    db("platform_posts?select=id,scope,community_id,body,media_url,is_official,published_at&scope=eq.general&status=eq.published&order=published_at.desc&limit=12"),
  ]);
  const joinedIds = memberships.map((item) => item.community_id);
  const communityPosts = joinedIds.length
    ? await db("platform_posts?select=id,scope,community_id,author_member_id,body,media_url,published_at&scope=eq.community&status=eq.published&community_id=in.(" + joinedIds.join(",") + ")&order=published_at.desc&limit=24")
    : [];
  const allPosts = [...generalPosts, ...communityPosts].sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at)).slice(0, 24);
  const authorIds = [...new Set(communityPosts.map((post) => post.author_member_id).filter(Boolean))];
  const authors = authorIds.length
    ? await db("members?select=id,full_name,city,province&id=in.(" + authorIds.join(",") + ")")
    : [];
  const communityById = new Map(communities.map((community) => [community.id, community]));
  const authorById = new Map(authors.map((author) => [author.id, author]));
  return {
    profile: member,
    communities: communities.map((community) => ({
      ...community,
      membership: memberships.find((membership) => membership.community_id === community.id) || null,
    })),
    memberships,
    posts: allPosts.map((post) => ({
      ...post,
      community: post.community_id ? communityById.get(post.community_id) || null : null,
      author: post.author_member_id ? authorById.get(post.author_member_id) || null : null,
    })),
  };
}

async function handle(request) {
  const url = new URL(request.url);
  const action = url.searchParams.get("action") || "";
  const method = request.method || "GET";
  if (method === "OPTIONS") return new Response(null, { status: 204 });

  if (action === "register-profile" && method === "POST") {
    const user = await authUser(request);
    if (!user || !user.email || !user.email_confirmed_at) return json(401, { message: "Confirma primeiro o teu endereço de e-mail." });
    const body = await request.json().catch(() => ({}));
    if (body.accepted_terms !== true) return json(422, { message: "É necessário aceitar os termos de utilização e a política de privacidade." });
    const fullName = String(body.full_name || "").trim().slice(0, 120);
    const city = String(body.city || "").trim().slice(0, 80);
    const province = String(body.province || "").trim().slice(0, 80);
    const phone = digits(body.phone || user.user_metadata?.phone || "");
    if (fullName.length < 3 || !/^244\d{9}$/.test(phone)) return json(422, { message: "Indica o nome completo e um número de WhatsApp angolano válido." });

    const existing = await db("members?select=id,auth_user_id,phone_e164&phone_e164=eq." + enc(phone) + "&limit=1");
    let member;
    if (existing[0]) {
      if (existing[0].auth_user_id && existing[0].auth_user_id !== user.id) return json(409, { message: "Este número já está associado a outra conta Encontre+." });
      const updated = await db("members?id=eq." + enc(existing[0].id), {
        method: "PATCH",
        body: JSON.stringify({ auth_user_id: user.id, full_name: fullName, city: city || null, province: province || null, email: user.email || null, updated_at: new Date().toISOString() }),
        headers: { Prefer: "return=representation" },
      });
      member = updated?.[0];
    } else {
      const created = await db("members", {
        method: "POST",
        body: JSON.stringify([{
          auth_user_id: user.id, full_name: fullName, phone: "+" + phone, phone_e164: phone,
          email: user.email || null, city: city || null, province: province || null,
          country: "Angola", status: "active", registration_source: "platform",
          terms_accepted_at: new Date().toISOString(), privacy_consent_at: new Date().toISOString(),
        }]),
        headers: { Prefer: "return=representation" },
      });
      member = created?.[0];
    }
    if (!member) return json(500, { message: "Não foi possível guardar o perfil. Tenta novamente." });
    return json(201, { profile: member });
  }

  if (action === "bootstrap" && method === "GET") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    return json(200, await bootstrap(auth.member));
  }

  if (action === "join-community" && method === "POST") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    const body = await request.json().catch(() => ({}));
    const communityId = String(body.community_id || "");
    const communities = await db("communities?select=id,status,archived_at&id=eq." + enc(communityId) + "&limit=1");
    if (!communities[0] || communities[0].status !== "active" || communities[0].archived_at) return json(404, { message: "Comunidade indisponível." });
    const rows = await db("platform_community_memberships?on_conflict=member_id,community_id", {
      method: "POST",
      body: JSON.stringify([{ member_id: auth.member.id, community_id: communityId, status: "active", left_at: null, updated_at: new Date().toISOString() }]),
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    });
    return json(200, { membership: rows?.[0] || null });
  }

  if (action === "leave-community" && method === "POST") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    const body = await request.json().catch(() => ({}));
    const communityId = String(body.community_id || "");
    await db("platform_community_memberships?member_id=eq." + enc(auth.member.id) + "&community_id=eq." + enc(communityId), {
      method: "PATCH",
      body: JSON.stringify({ status: "left", left_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
      headers: { Prefer: "return=minimal" },
    });
    return json(200, { success: true });
  }

  if (action === "publish" && method === "POST") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    const body = await request.json().catch(() => ({}));
    const communityId = String(body.community_id || "");
    const message = String(body.body || "").trim();
    if (!communityId || message.length < 1 || message.length > 5000) return json(422, { message: "Escolhe uma comunidade e escreve uma publicação (até 5.000 caracteres)." });
    const membership = await db("platform_community_memberships?select=id&member_id=eq." + enc(auth.member.id) + "&community_id=eq." + enc(communityId) + "&status=eq.active&limit=1");
    if (!membership[0]) return json(403, { message: "Só podes publicar nas comunidades de que fazes parte." });
    const inserted = await db("platform_posts", {
      method: "POST",
      body: JSON.stringify([{ scope: "community", community_id: communityId, author_member_id: auth.member.id, body: message, media_url: body.media_url || null, is_official: false, status: "published" }]),
      headers: { Prefer: "return=representation" },
    });
    return json(201, { post: inserted?.[0] || null });
  }

  if (action === "comment" && method === "POST") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    const body = await request.json().catch(() => ({}));
    const postId = String(body.post_id || "");
    const message = String(body.body || "").trim();
    if (!postId || message.length < 1 || message.length > 2000) return json(422, { message: "Escreve um comentário válido." });
    const posts = await db("platform_posts?select=id,scope,community_id,status&id=eq." + enc(postId) + "&limit=1");
    const post = posts[0];
    if (!post || post.status !== "published") return json(404, { message: "Publicação não encontrada." });
    if (post.scope === "community") {
      const membership = await db("platform_community_memberships?select=id&member_id=eq." + enc(auth.member.id) + "&community_id=eq." + enc(post.community_id) + "&status=eq.active&limit=1");
      if (!membership[0]) return json(403, { message: "Entra na comunidade para comentar." });
    }
    const inserted = await db("platform_post_comments", {
      method: "POST",
      body: JSON.stringify([{ post_id: postId, author_member_id: auth.member.id, body: message }]),
      headers: { Prefer: "return=representation" },
    });
    return json(201, { comment: inserted?.[0] || null });
  }

  if (action === "admin-general-post" && method === "POST") {
    const owner = await requireOwner(request);
    if (!owner) return json(403, { message: "Apenas a administração oficial Encontre+ pode publicar no mural geral." });
    const body = await request.json().catch(() => ({}));
    const message = String(body.body || "").trim();
    if (!message || message.length > 5000) return json(422, { message: "Escreve uma publicação válida." });
    const inserted = await db("platform_posts", {
      method: "POST",
      body: JSON.stringify([{ scope: "general", community_id: null, author_member_id: null, is_official: true, body: message, media_url: body.media_url || null, status: "published" }]),
      headers: { Prefer: "return=representation" },
    });
    return json(201, { post: inserted?.[0] || null });
  }

  if (action === "start-conversation" && method === "POST") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    const body = await request.json().catch(() => ({}));
    const recipientId = String(body.member_id || "");
    if (!recipientId || recipientId === auth.member.id) return json(422, { message: "Seleciona outra pessoa para iniciar a conversa." });
    const recipients = await db("members?select=id,full_name,status&id=eq." + enc(recipientId) + "&limit=1");
    if (!recipients[0] || ["blocked", "suspended"].includes(recipients[0].status)) return json(404, { message: "Este membro não está disponível." });

    const mine = await db("platform_conversation_members?select=conversation_id&member_id=eq." + enc(auth.member.id));
    const ids = mine.map((row) => row.conversation_id);
    if (ids.length) {
      const shared = await db("platform_conversation_members?select=conversation_id&member_id=eq." + enc(recipientId) + "&conversation_id=in.(" + ids.join(",") + ")");
      if (shared[0]) return json(200, { conversation_id: shared[0].conversation_id });
    }
    const created = await db("platform_conversations", {
      method: "POST",
      body: JSON.stringify([{ created_by_member_id: auth.member.id }]),
      headers: { Prefer: "return=representation" },
    });
    const conversation = created?.[0];
    if (!conversation) return json(500, { message: "Não foi possível iniciar a conversa." });
    await db("platform_conversation_members", {
      method: "POST",
      body: JSON.stringify([
        { conversation_id: conversation.id, member_id: auth.member.id },
        { conversation_id: conversation.id, member_id: recipientId },
      ]),
      headers: { Prefer: "return=minimal" },
    });
    return json(201, { conversation_id: conversation.id });
  }

  if (action === "send-message" && method === "POST") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    const body = await request.json().catch(() => ({}));
    const conversationId = String(body.conversation_id || "");
    const message = String(body.body || "").trim();
    if (!conversationId || !message || message.length > 5000) return json(422, { message: "Escreve uma mensagem válida." });
    const participant = await db("platform_conversation_members?select=conversation_id&conversation_id=eq." + enc(conversationId) + "&member_id=eq." + enc(auth.member.id) + "&limit=1");
    if (!participant[0]) return json(403, { message: "Não tens acesso a esta conversa." });
    const inserted = await db("platform_messages", {
      method: "POST",
      body: JSON.stringify([{ conversation_id: conversationId, sender_member_id: auth.member.id, body: message }]),
      headers: { Prefer: "return=representation" },
    });
    await db("platform_conversations?id=eq." + enc(conversationId), {
      method: "PATCH",
      body: JSON.stringify({ last_message_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
      headers: { Prefer: "return=minimal" },
    });
    return json(201, { message: inserted?.[0] || null });
  }

  if (action === "messages" && method === "GET") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    const conversationId = url.searchParams.get("conversation_id") || "";
    const participant = await db("platform_conversation_members?select=conversation_id&conversation_id=eq." + enc(conversationId) + "&member_id=eq." + enc(auth.member.id) + "&limit=1");
    if (!participant[0]) return json(403, { message: "Não tens acesso a esta conversa." });
    const messages = await db("platform_messages?select=id,conversation_id,sender_member_id,body,created_at&conversation_id=eq." + enc(conversationId) + "&order=created_at.asc&limit=200");
    const senderIds = [...new Set(messages.map((message) => message.sender_member_id))];
    const senders = senderIds.length ? await db("members?select=id,full_name&id=in.(" + senderIds.join(",") + ")") : [];
    const senderById = new Map(senders.map((sender) => [sender.id, sender]));
    return json(200, { messages: messages.map((message) => ({ ...message, sender: senderById.get(message.sender_member_id) || null })) });
  }

  if (action === "conversations" && method === "GET") {
    const auth = await requireMember(request);
    if (auth.error) return auth.error;
    const links = await db("platform_conversation_members?select=conversation_id,member_id&member_id=eq." + enc(auth.member.id));
    const ids = links.map((row) => row.conversation_id);
    if (!ids.length) return json(200, { conversations: [] });
    const [conversations, participants] = await Promise.all([
      db("platform_conversations?select=id,last_message_at,updated_at&id=in.(" + ids.join(",") + ")&order=updated_at.desc"),
      db("platform_conversation_members?select=conversation_id,member_id&conversation_id=in.(" + ids.join(",") + ")"),
    ]);
    const otherIds = [...new Set(participants.filter((row) => row.member_id !== auth.member.id).map((row) => row.member_id))];
    const others = otherIds.length ? await db("members?select=id,full_name,city,province&id=in.(" + otherIds.join(",") + ")") : [];
    const otherById = new Map(others.map((row) => [row.id, row]));
    const latest = await db("platform_messages?select=conversation_id,body,sender_member_id,created_at&conversation_id=in.(" + ids.join(",") + ")&order=created_at.desc&limit=300");
    const latestByConversation = new Map();
    for (const message of latest) if (!latestByConversation.has(message.conversation_id)) latestByConversation.set(message.conversation_id, message);
    return json(200, { conversations: conversations.map((conversation) => ({
      ...conversation,
      other_member: otherById.get(participants.find((row) => row.conversation_id === conversation.id && row.member_id !== auth.member.id)?.member_id) || null,
      last_message: latestByConversation.get(conversation.id) || null,
    })) });
  }

  return json(404, { message: "Ação da plataforma não encontrada." });
}

export default async (request) => {
  try {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    return await handle(request);
  } catch (error) {
    console.error("[member-platform]", error);
    return json(500, { message: "Não foi possível concluir a operação. Tenta novamente." });
  }
};
