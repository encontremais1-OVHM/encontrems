import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { baileysRequest } from "../lib/baileys.mjs";
const SUPABASE_URL = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const KURSINHA_SECRET = process.env.KURSINHA_WEBHOOK_SECRET || "";
const KURSINHA_PRODUCT_ID = process.env.KURSINHA_PRODUCT_ID || "6aefd6a5531bcee4ede064fb";
const KURSINHA_CHECKOUT_URL = process.env.KURSINHA_CHECKOUT_URL || "https://pay.kursinha.com/c/6aefd6a5531bcee4ede064fb";
const OWNER_EMAIL = "hgconnect1@gmail.com";

const json = (statusCode, payload) => Response.json(payload, {
  status: statusCode,
  headers: { "cache-control": "no-store" },
});

async function sb(path, init = {}) {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("Supabase server configuration is incomplete.");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!response.ok) {
    const message = data && typeof data === "object" ? data.message || data.details || data.hint : data;
    throw new Error(`Supabase ${response.status}: ${message || "request failed"}`);
  }
  return data;
}

async function sbCount(path) {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("Supabase server configuration is incomplete.");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: "HEAD",
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
      Prefer: "count=exact",
      Range: "0-0",
    },
  });
  if (!response.ok) throw new Error(`Supabase count query failed (${response.status}).`);
  const contentRange = response.headers.get("content-range") || "";
  const total = Number(contentRange.split("/").pop());
  return Number.isFinite(total) ? total : 0;
}

async function requireSuperAdmin(request) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token || !SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  const user = await response.json();
  return user.email?.toLowerCase() === OWNER_EMAIL && user.app_metadata?.role === "super_admin" ? user : null;
}

async function bridge(path, method = "GET", body) {
  return baileysRequest(path, { method, body });
}

async function loadRegistrationContinuation(token) {
  if (!SERVICE_KEY) return null;
  const parts = String(token || "").split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  let supplied;
  try { supplied = Buffer.from(parts[1], "base64url"); } catch { return null; }
  const expected = createHmac("sha256", SERVICE_KEY).update(parts[0]).digest();
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); } catch { return null; }
  if (payload?.v !== 1 || !isUuid(payload.member_id) || !isUuid(payload.subscription_id) || !isUuid(payload.community_id) || !Number.isFinite(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;

  const [members, subscriptions] = await Promise.all([
    sb("members?select=id,full_name,phone_e164,phone&id=eq." + payload.member_id + "&limit=1"),
    sb("subscriptions?select=id,member_id,community_id,status,expires_at,grace_ends_at&id=eq." + payload.subscription_id + "&member_id=eq." + payload.member_id + "&community_id=eq." + payload.community_id + "&limit=1"),
  ]);
  const member = members[0];
  const subscription = subscriptions[0];
  if (!member || !subscription || !["pending", "active", "grace_period"].includes(subscription.status)) return null;
  const phone = digits(member.phone_e164 || member.phone);
  if (!/^\d{8,15}$/.test(phone)) return null;
  const expiry = Math.max(
    subscription.expires_at ? Date.parse(subscription.expires_at) || 0 : 0,
    subscription.grace_ends_at ? Date.parse(subscription.grace_ends_at) || 0 : 0,
  );
  if (subscription.status !== "pending" && expiry > 0 && expiry < Date.now()) return null;
  return { payload, member, subscription, phone };
}


const digits = (value) => String(value || "").replace(/\D/g, "");
const isUuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
const iso = (date) => date.toISOString();

async function publicCommunities() {
  const [communities, groups] = await Promise.all([
    sb("communities?select=id,name,slug,description,status,image_url,whatsapp_community_id&status=eq.active&order=name.asc"),
    sb("whatsapp_groups?select=id,community_id,name,description,group_type,is_active,image_url&is_active=eq.true&order=name.asc"),
  ]);
  const data = communities.flatMap((community) => {
    const container = groups.find((group) => group.community_id === community.id && group.group_type === "community");
    const subgroups = groups.filter((group) => group.community_id === community.id && group.group_type === "subgroup");
    if (!container || subgroups.length === 0) return [];
    return [{
      id: community.id,
      slug: community.slug,
      name: community.name,
      description: community.description,
      purpose: community.description,
      image_url: community.image_url || container.image_url || null,
      subgroups: subgroups.map((group) => ({
        id: group.id,
        slug: group.id,
        name: group.name,
        description: group.description,
        image_url: group.image_url || null,
      })),
    }];
  });
  return { data };
}

async function publicPlan() {
  const [plans, communities] = await Promise.all([
    sb("plans?select=community_id,initial_price,renewal_price,duration_days,grace_days&is_active=eq.true&order=created_at.asc"),
    publicCommunities(),
  ]);
  // A plan is publicly selectable only when its community is actually visible
  // in the registration catalog (active root + at least one active subgroup).
  const visibleCommunityIds = new Set((communities.data || []).map((item) => item.id));
  const p = plans.find((plan) => visibleCommunityIds.has(plan.community_id));
  if (!p) return { initial_price_kz: 0, renewal_price_kz: 1000, duration_days: 30, warning_day: 27, grace_days: 5 };
  return { initial_price_kz: Number(p.initial_price), renewal_price_kz: Number(p.renewal_price), duration_days: p.duration_days, warning_day: 27, grace_days: p.grace_days };
}

async function publicInterests() {
  const rows = await sb("interests?select=id,name,slug&is_active=eq.true&order=name.asc");
  return {data:rows};
}

async function adminResource(resource, q = {}) {
  if (resource === "subscriptions") {
    const [rows,members,communities,plans] = await Promise.all([
      sb("subscriptions?select=id,member_id,community_id,plan_id,status,starts_at,expires_at,grace_ends_at,created_at&order=created_at.desc&limit=500"),
      sb("members?select=id,full_name,phone_e164,phone"),
      sb("communities?select=id,name"),
      sb("plans?select=id,name"),
    ]);
    return {data:rows.map((s)=>({
      ...s,member_name:members.find((m)=>m.id===s.member_id)?.full_name || "—",
      phone:members.find((m)=>m.id===s.member_id)?.phone_e164 || members.find((m)=>m.id===s.member_id)?.phone || "—",
      community_name:communities.find((c)=>c.id===s.community_id)?.name || "—",
      plan_name:plans.find((p)=>p.id===s.plan_id)?.name || "—",
    }))};
  }
  if (resource === "audit") {
    const [rows,members] = await Promise.all([
      sb("audit_logs?select=id,action,entity_type,entity_id,member_id,old_values,new_values,created_at&order=created_at.desc&limit=500"),
      sb("members?select=id,full_name,phone_e164,phone"),
    ]);
    return {data:rows.map((a)=>({...a,member_name:members.find((m)=>m.id===a.member_id)?.full_name || "—"}))};
  }
  if (resource === "communities") {
    const [rows,plans,groups,subscriptions] = await Promise.all([
      sb("communities?select=id,name,slug,description,influencer_name,status,archived_at,created_at&order=name.asc"),
      sb("plans?select=id,community_id,name,initial_price,renewal_price,duration_days,grace_days,is_active"),
      sb("whatsapp_groups?select=id,community_id,is_active,group_type"),
      sb("subscriptions?select=id,community_id,member_id"),
    ]);
    return {data:rows.map((community)=>({
      ...community,
      plans:plans.filter((p)=>p.community_id===community.id),
      groups_count:groups.filter((g)=>g.community_id===community.id && g.is_active && g.group_type==="subgroup").length,
      members_count:new Set(subscriptions.filter((s)=>s.community_id===community.id).map((s)=>s.member_id)).size,
    }))};
  }
  if (resource === "access") {
    const page = Math.max(1, Math.floor(Number(q.page || 1)) || 1);
    const perPage = Math.min(100, Math.max(10, Math.floor(Number(q.per_page || 50)) || 50));
    const offset = (page - 1) * perPage;
    const [rows,members,groups,total,addQueued,addProcessing,addConfirmed,addFailed,removeQueued,removeProcessing,removeCompleted,removeFailed,verifyPending,verifyProcessing,orchestrator] = await Promise.all([
      sb("access_operations?select=id,member_id,whatsapp_group_id,operation_type,status,attempts,last_error,external_operation_id,created_at,updated_at,executed_at,next_retry_at&order=created_at.desc&limit=" + perPage + "&offset=" + offset),
      sb("members?select=id,full_name,phone_e164,phone"),
      sb("whatsapp_groups?select=id,name"),
      sbCount("access_operations?select=id"),
      sbCount("access_operations?select=id&operation_type=eq.add&status=in.(queued,retry_pending)"),
      sbCount("access_operations?select=id&operation_type=eq.add&status=eq.processing"),
      sbCount("access_operations?select=id&operation_type=eq.add&status=eq.succeeded"),
      sbCount("access_operations?select=id&operation_type=eq.add&status=eq.failed"),
      sbCount("access_operations?select=id&operation_type=eq.remove&status=in.(queued,retry_pending)"),
      sbCount("access_operations?select=id&operation_type=eq.remove&status=eq.processing"),
      sbCount("access_operations?select=id&operation_type=eq.remove&status=eq.succeeded"),
      sbCount("access_operations?select=id&operation_type=eq.remove&status=eq.failed"),
      sbCount("access_operations?select=id&operation_type=eq.verify&status=in.(queued,retry_pending)"),
      sbCount("access_operations?select=id&operation_type=eq.verify&status=eq.processing"),
      bridge("/access/orchestrator").catch((error) => ({ unavailable: true, error: error instanceof Error ? error.message : "Coordenador indisponível." })),
    ]);
    const control = orchestrator?.data || orchestrator || {};
    const summary = {
      total_operations: total,
      queued: addQueued + removeQueued + verifyPending,
      processing: addProcessing + removeProcessing + verifyProcessing,
      additions_confirmed: addConfirmed,
      additions_pending: addQueued,
      additions_failed: addFailed,
      removals_pending: removeQueued,
      removals_processing: removeProcessing,
      removals_completed: removeCompleted,
      removals_failed: removeFailed,
      failures: addFailed + removeFailed,
      paused: control.paused === true || control.circuit_state === "open",
    };
    return {
      data: rows.map((op) => ({
        ...op,
        member_name: members.find((m) => m.id === op.member_id)?.full_name || "—",
        phone: members.find((m) => m.id === op.member_id)?.phone_e164 || members.find((m) => m.id === op.member_id)?.phone || "—",
        group_name: groups.find((g) => g.id === op.whatsapp_group_id)?.name || "—",
      })),
      meta: { page, per_page: perPage, total, last_page: Math.max(1, Math.ceil(total / perPage)) },
      summary,
      orchestrator: control,
    };
  }
  if (resource === "registrations") {
    const [members,subscriptions,memberships,groups,communities] = await Promise.all([
      sb("members?select=id,full_name,phone_e164,phone,email,city,province,status,registration_source,created_at&registration_source=eq.web&order=created_at.desc&limit=500"),
      sb("subscriptions?select=id,member_id,community_id,status,expires_at,grace_ends_at,created_at&order=created_at.desc"),
      sb("group_memberships?select=member_id,whatsapp_group_id,status"),
      sb("whatsapp_groups?select=id,name,community_id,group_type"),
      sb("communities?select=id,name"),
    ]);
    const memberById = new Map(members.map((member)=>[member.id,member]));
    return {data:subscriptions.filter((sub)=>memberById.has(sub.member_id)).map((sub)=>{
      const member = memberById.get(sub.member_id);
      const selected = memberships.filter((membership)=>membership.member_id===member.id && groups.some((group)=>group.id===membership.whatsapp_group_id && group.group_type==="subgroup" && group.community_id===sub.community_id));
      const main = memberships.find((membership)=>membership.member_id===member.id && groups.some((group)=>group.id===membership.whatsapp_group_id && group.group_type==="community" && group.community_id===sub.community_id));
      const communityAccess = main?.status === "joined" ? "joined" : main?.status === "removed" ? "removed" : main?.status === "failed" ? "failed" : main?.status === "removal_pending" ? "removal_pending" : "pending";
      return {...member,subscription_id:sub.id,community_name:communities.find((community)=>community.id===sub.community_id)?.name || "—",selected_subgroups:selected.map((membership)=>({name:groups.find((g)=>g.id===membership.whatsapp_group_id)?.name || "Grupo",status:membership.status})),community_access:communityAccess,subscription_status:sub.status || "sem_subscrição",expires_at:sub.expires_at || null,created_at:sub.created_at || member.created_at};
    })};
  }
  if (resource === "notifications") {
    const [rows,members] = await Promise.all([
      sb("notifications?select=id,member_id,notification_type,channel,message,status,sent_at,error_message,metadata,created_at&order=created_at.desc&limit=500"),
      sb("members?select=id,full_name,phone_e164,phone"),
    ]);
    return {data:rows.map((n)=>({...n,member_name:members.find((m)=>m.id===n.member_id)?.full_name || "Geral"}))};
  }
  if (resource === "plans") {
    const [rows,communities] = await Promise.all([
      sb("plans?select=id,community_id,name,description,initial_price,renewal_price,currency,duration_days,grace_days,is_active,created_at&order=created_at.desc"),
      sb("communities?select=id,name"),
    ]);
    return {data:rows.map((p)=>({...p,community_name:communities.find((c)=>c.id===p.community_id)?.name || "—"}))};
  }
  if (resource === "users") {
    const rows=await sb("users?select=id,name,email,role,is_active,last_login_at,created_at&order=created_at.desc");
    return {data:rows};
  }
  if (resource === "reports") {
    const summary=await adminDashboard();
    return {data:Object.entries(summary.totals).map(([metric,value])=>({id:metric,metric,value}))};
  }
  return {data:[]};
}


function makeSlug(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70);
}

async function writeAudit(user, action, entityType, entityId, oldValues, newValues, memberId = null) {
  // Supabase Auth users and public.users are separate identity stores. The
  // audit_logs.user_id FK targets public.users(id), never auth.users(id).
  let auditUserId = null;
  if (user?.email) {
    const mappedUsers = await sb("users?select=id&email=eq." + encodeURIComponent(String(user.email).trim()) + "&limit=1");
    auditUserId = mappedUsers?.[0]?.id || null;
  }
  const auditNewValues = user?.email && !auditUserId
    ? { ...(newValues && typeof newValues === "object" && !Array.isArray(newValues) ? newValues : {}), audit_actor_email: user.email, audit_actor_source: "supabase_auth" }
    : (newValues || null);
  await sb("audit_logs", {
    method: "POST",
    body: JSON.stringify([{ user_id: auditUserId, member_id: memberId, action, entity_type: entityType, entity_id: entityId, old_values: oldValues || null, new_values: auditNewValues }]),
    headers: { Prefer: "return=minimal" },
  });
}

async function adminCreateCommunity(body, user) {
  const name = String(body.name || "").trim();
  const baseSlug = makeSlug(body.slug || name);
  const description = String(body.description || "").trim().slice(0, 1000) || null;
  const influencerName = String(body.influencer_name || "").trim().slice(0, 120) || null;
  // The current registration/payment flow supports the existing Encontre + tariff only.
  const initialPrice = 0;
  const renewalPrice = 1000;
  const durationDays = 30;
  const graceDays = 5;
  if (name.length < 2 || !baseSlug) {
    return { status: 422, body: { message: "Preencha um nome, slug e plano com valores válidos." } };
  }

  // Slugs remain unique for audit/history. If the previous community with this
  // slug is archived, generate the next available suffix instead of forcing the
  // administrator to restore or delete historical data.
  let slug = baseSlug;
  const existing = await sb("communities?select=id,archived_at&slug=eq." + encodeURIComponent(baseSlug) + "&limit=1");
  if (existing.length && !existing[0].archived_at) {
    return { status: 409, body: { message: "Já existe uma comunidade activa com este endereço." } };
  }
  if (existing.length) {
    let available = false;
    for (let suffix = 2; suffix <= 100; suffix++) {
      const tail = "-" + suffix;
      const candidate = baseSlug.slice(0, 70 - tail.length) + tail;
      const matches = await sb("communities?select=id&slug=eq." + encodeURIComponent(candidate) + "&limit=1");
      if (!matches.length) {
        slug = candidate;
        available = true;
        break;
      }
    }
    if (!available) {
      return { status: 409, body: { message: "Já existem muitas configurações arquivadas com este nome. Defina um nome diferente para a nova comunidade." } };
    }
  }
  const created = await sb("communities", {
    method: "POST",
    body: JSON.stringify([{ name, slug, description, influencer_name: influencerName, status: "inactive" }]),
    headers: { Prefer: "return=representation" },
  });
  const community = created?.[0];
  if (!community?.id) throw new Error("O Supabase não confirmou a criação da comunidade.");
  try {
    const plans = await sb("plans", {
      method: "POST",
      body: JSON.stringify([{ community_id: community.id, name: "Plano " + name, description: "Plano de adesão da comunidade " + name, initial_price: initialPrice, renewal_price: renewalPrice, currency: "AOA", duration_days: durationDays, grace_days: graceDays, is_active: true }]),
      headers: { Prefer: "return=representation" },
    });
    await writeAudit(user, "community.created", "community", community.id, null, { name, slug, status: "inactive", plan_id: plans?.[0]?.id || null });
    const slugNotice = slug !== baseSlug ? " O endereço anterior estava reservado pelo histórico arquivado; foi criado o novo endereço /" + slug + "." : "";
    return { status: 201, body: { data: { ...community, plan: plans?.[0] || null }, message: "Comunidade criada. Associe a Comunidade do WhatsApp e os subgrupos antes de a publicar." + slugNotice } };
  } catch (error) {
    await sb("communities?id=eq." + community.id, { method: "PATCH", body: JSON.stringify({ status: "inactive" }), headers: { Prefer: "return=minimal" } });
    throw error;
  }
}

async function adminUpdateCommunity(communityId, body, user) {
  if (!isUuid(communityId)) return { status: 422, body: { message: "Identificador de comunidade inválido." } };
  const rows = await sb("communities?select=id,name,slug,description,influencer_name,status,archived_at&id=eq." + communityId + "&limit=1");
  const current = rows[0];
  if (!current) return { status: 404, body: { message: "Comunidade não encontrada." } };
  if (current.archived_at) return { status: 409, body: { message: "Esta comunidade está arquivada. Restaure-a antes de editar ou publicar." } };
  const patch = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (name.length < 2) return { status: 422, body: { message: "O nome deve ter pelo menos 2 caracteres." } };
    patch.name = name;
  }
  if (body.description !== undefined) patch.description = String(body.description || "").trim().slice(0, 1000) || null;
  if (body.influencer_name !== undefined) patch.influencer_name = String(body.influencer_name || "").trim().slice(0, 120) || null;
  if (body.status !== undefined) {
    if (!["active", "inactive"].includes(body.status)) return { status: 422, body: { message: "Estado de comunidade inválido." } };
    if (body.status === "active") {
      const [main, subgroups, plans] = await Promise.all([
        sb("whatsapp_groups?select=id,external_group_id&community_id=eq." + communityId + "&group_type=eq.community&is_active=eq.true"),
        sb("whatsapp_groups?select=id&community_id=eq." + communityId + "&group_type=eq.subgroup&is_active=eq.true"),
        sb("plans?select=id&community_id=eq." + communityId + "&is_active=eq.true&limit=1"),
      ]);
      if (main.length !== 1 || !main[0].external_group_id) return { status: 409, body: { message: "Antes de publicar, associe uma Comunidade do WhatsApp ativa e sincronizada." } };
      if (!subgroups.length) return { status: 409, body: { message: "Antes de publicar, disponibilize pelo menos um subgrupo ativo." } };
      if (!plans.length) return { status: 409, body: { message: "Esta comunidade ainda não tem um plano ativo." } };
    }
    patch.status = body.status;
  }
  if (!Object.keys(patch).length) return { status: 422, body: { message: "Não foram fornecidas alterações." } };
  patch.updated_at = iso(new Date());
  await sb("communities?id=eq." + communityId, { method: "PATCH", body: JSON.stringify(patch), headers: { Prefer: "return=minimal" } });
  await writeAudit(user, "community.updated", "community", communityId, current, patch);
  return { status: 200, body: { message: "Comunidade atualizada.", data: { ...current, ...patch } } };
}

async function adminArchiveCommunity(communityId, user) {
  if (!isUuid(communityId)) return { status: 422, body: { message: "Identificador de comunidade inválido." } };
  const rows = await sb("communities?select=id,name,status,archived_at,whatsapp_community_id&id=eq." + communityId + "&limit=1");
  const current = rows[0];
  if (!current) return { status: 404, body: { message: "Comunidade não encontrada." } };
  if (current.archived_at) return { status: 200, body: { message: "Esta comunidade já estava arquivada." } };
  try {
    const result = await sb("rpc/archive_whatsapp_community", { method:"POST", body:JSON.stringify({p_community_id:communityId}) });
    await writeAudit(user,"community.archived","community",communityId,current,{...result,archived_at:iso(new Date())});
    return { status:200, body:{message:"Comunidade removida do catálogo e dessincronizada. Subscrições, planos, membros e histórico foram preservados; nenhum membro foi removido do WhatsApp."} };
  } catch (error) {
    const message=error instanceof Error?error.message:"Não foi possível arquivar a comunidade.";
    return { status:message.includes("não encontrada")?404:409, body:{message} };
  }
}

async function adminRestoreCommunity(communityId,user) {
  if(!isUuid(communityId))return {status:422,body:{message:"Identificador de comunidade inválido."}};
  const rows=await sb("communities?select=id,name,status,archived_at&id=eq."+communityId+"&limit=1");
  const current=rows[0];
  if(!current)return {status:404,body:{message:"Comunidade não encontrada."}};
  if(!current.archived_at)return {status:200,body:{message:"A comunidade já está disponível. Associe e sincronize novamente os grupos WhatsApp."}};
  const patch={archived_at:null,status:"inactive",updated_at:iso(new Date())};
  await sb("communities?id=eq."+communityId,{method:"PATCH",body:JSON.stringify(patch),headers:{Prefer:"return=minimal"}});
  await writeAudit(user,"community.restored","community",communityId,current,patch);
  return {status:200,body:{message:"Comunidade restaurada como privada. Volte a associar e sincronizar a Comunidade WhatsApp; os grupos antigos continuam arquivados."}};
}

async function adminRemoveWhatsAppGroup(groupId,user) {
  if(!isUuid(groupId))return {status:422,body:{message:"Identificador de grupo inválido."}};
  const rows=await sb("whatsapp_groups?select=id,name,community_id,group_type,is_active,sync_status,external_group_id&id=eq."+groupId+"&limit=1");
  const current=rows[0];
  if(!current)return {status:404,body:{message:"Grupo não encontrado."}};
  if(current.sync_status==="removed")return {status:200,body:{message:"Este grupo já estava removido do catálogo."}};
  try {
    const result=await sb("rpc/archive_whatsapp_group",{method:"POST",body:JSON.stringify({p_group_id:groupId})});
    await writeAudit(user,"whatsapp_group.removed_from_catalog","whatsapp_group",groupId,current,result);
    return {status:200,body:{message:"Grupo removido do catálogo e dessincronizado de forma segura. O grupo real, os membros e o histórico no WhatsApp foram preservados."}};
  } catch(error) {
    const message=error instanceof Error?error.message:"Não foi possível remover o grupo.";
    return {status:message.includes("não encontrado")?404:409,body:{message}};
  }
}

async function adminRestoreWhatsAppGroup(groupId,user) {
  if(!isUuid(groupId))return {status:422,body:{message:"Identificador de grupo inválido."}};
  const rows=await sb("whatsapp_groups?select=id,name,community_id,sync_status&id=eq."+groupId+"&limit=1");
  const current=rows[0];
  if(!current)return {status:404,body:{message:"Grupo não encontrado."}};
  const community=await sb("communities?select=id,archived_at&id=eq."+current.community_id+"&limit=1");
  if(!community[0]||community[0].archived_at)return {status:409,body:{message:"Restaure primeiro a comunidade associada."}};
  if(current.sync_status!=="removed")return {status:200,body:{message:"O grupo já não está marcado como removido."}};
  const patch={is_active:false,sync_status:"disabled",invite_link:null,updated_at:iso(new Date())};
  await sb("whatsapp_groups?id=eq."+groupId,{method:"PATCH",body:JSON.stringify(patch),headers:{Prefer:"return=minimal"}});
  await writeAudit(user,"whatsapp_group.restored_to_catalog","whatsapp_group",groupId,current,patch);
  return {status:200,body:{message:"Registo restaurado como oculto. Sincronize novamente ou disponibilize-o após confirmar a associação WhatsApp."}};
}

async function adminUpdateGroup(groupId, body, user) {
  if (!isUuid(groupId)) return { status: 422, body: { message: "Identificador de grupo inválido." } };
  const rows = await sb("whatsapp_groups?select=id,community_id,name,group_type,is_active,sync_status,external_group_id,linked_parent_id&id=eq." + groupId + "&limit=1");
  const current = rows[0];
  if (!current) return { status: 404, body: { message: "Grupo não encontrado." } };
  if (current.sync_status === "removed") return { status: 409, body: { message: "Este grupo foi removido do catálogo. Restaure-o antes de editar." } };
  const communityId = body.community_id === undefined ? current.community_id : body.community_id;
  if (!isUuid(communityId)) return { status: 422, body: { message: "Escolha uma comunidade válida." } };
  const communities = await sb("communities?select=id,archived_at&id=eq." + communityId + "&limit=1");
  if (communities[0]?.archived_at) return { status: 409, body: { message: "Não é possível associar grupos a uma comunidade arquivada." } };
  if (!communities.length) return { status: 404, body: { message: "Comunidade não encontrada." } };
  const groupType = body.group_type === undefined ? current.group_type : body.group_type;
  const isActive = body.is_active === undefined ? current.is_active : body.is_active;
  if (!["community", "subgroup"].includes(groupType) || typeof isActive !== "boolean") return { status: 422, body: { message: "Escolha se este registo representa a Comunidade ou um subgrupo." } };
  if (!current.external_group_id) return { status: 409, body: { message: "Este registo ainda não está sincronizado com o WhatsApp." } };
  if (current.group_type === "community" && groupType !== "community") return { status: 409, body: { message: "O contentor da Comunidade WhatsApp não pode ser convertido num subgrupo." } };
  if (groupType === "community" && current.linked_parent_id) return { status: 422, body: { message: "Só uma Comunidade WhatsApp detetada como contentor pode ser marcada como Comunidade principal." } };
  if (groupType === "subgroup" && current.linked_parent_id) {
    const parentRows = await sb("whatsapp_groups?select=community_id,group_type&external_group_id=eq." + encodeURIComponent(current.linked_parent_id) + "&group_type=eq.community&limit=1");
    if (!parentRows[0] || parentRows[0].community_id !== communityId) return { status: 409, body: { message: "Este subgrupo pertence a outra Comunidade WhatsApp. Associe-o à mesma comunidade da plataforma que o contentor principal." } };
  }
  if (groupType === "community") {
    const duplicates = await sb("whatsapp_groups?select=id&community_id=eq." + communityId + "&group_type=eq.community&id=neq." + groupId + "&limit=1");
    if (duplicates.length) return { status: 409, body: { message: "Esta comunidade da plataforma já tem uma Comunidade WhatsApp associada." } };
  }
  const patch = { community_id: communityId, group_type: groupType, is_active: isActive, updated_at: iso(new Date()) };
  await sb("whatsapp_groups?id=eq." + groupId, { method: "PATCH", body: JSON.stringify(patch), headers: { Prefer: "return=minimal" } });
  if (current.group_type === "community" && (groupType !== "community" || current.community_id !== communityId)) {
    await sb("communities?id=eq." + current.community_id, {
      method: "PATCH", body: JSON.stringify({ whatsapp_community_id: null, image_url: null, updated_at: iso(new Date()) }),
      headers: { Prefer: "return=minimal" },
    });
  }
  if (groupType === "community") await sb("communities?id=eq." + communityId, {
    method: "PATCH", body: JSON.stringify({ whatsapp_community_id: current.external_group_id, updated_at: iso(new Date()) }),
    headers: { Prefer: "return=minimal" },
  });
  for (const affectedCommunityId of new Set([current.community_id, communityId])) {
    const [communityRows, containerRows, subgroupRows, planRows] = await Promise.all([
      sb("communities?select=id,status&id=eq." + affectedCommunityId + "&limit=1"),
      sb("whatsapp_groups?select=id,external_group_id&community_id=eq." + affectedCommunityId + "&group_type=eq.community&is_active=eq.true"),
      sb("whatsapp_groups?select=id&community_id=eq." + affectedCommunityId + "&group_type=eq.subgroup&is_active=eq.true"),
      sb("plans?select=id&community_id=eq." + affectedCommunityId + "&is_active=eq.true&limit=1"),
    ]);
    const ready = containerRows.length === 1 && Boolean(containerRows[0].external_group_id) && subgroupRows.length > 0 && planRows.length > 0;
    if (communityRows[0]?.status === "active" && !ready) await sb("communities?id=eq." + affectedCommunityId, {
      method: "PATCH", body: JSON.stringify({ status: "inactive", updated_at: iso(new Date()) }), headers: { Prefer: "return=minimal" },
    });
  }
  await writeAudit(user, "whatsapp_group.settings_updated", "whatsapp_group", groupId, current, patch);
  return { status: 200, body: { message: "Associação WhatsApp atualizada.", data: { ...current, ...patch } } };
}

async function adminDashboard() {
  const [members, subscriptions, payments, connections, operations] = await Promise.all([
    sb("members?select=id,status,created_at"),
    sb("subscriptions?select=id,member_id,status,expires_at,grace_ends_at,created_at"),
    sb("payments?select=id,amount,status,paid_at,created_at,payment_type"),
    sb("whatsapp_connections?select=id,connection_status,last_connected_at,last_disconnected_at,last_error&order=updated_at.desc&limit=1"),
    sb("access_operations?select=id,status,operation_type&operation_type=eq.remove&status=in.(queued,processing,retry_pending)"),
  ]);
  const now = Date.now();
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0,0,0,0);
  const active = subscriptions.filter((s) => s.status === "active" && (!s.expires_at || new Date(s.expires_at).getTime() > now)).length;
  const grace = subscriptions.filter((s) => (s.status === "grace_period" || (s.status === "active" && s.expires_at && new Date(s.expires_at).getTime() <= now)) && (!s.grace_ends_at || new Date(s.grace_ends_at).getTime() >= now)).length;
  const expired = subscriptions.filter((s) => s.status === "expired" || (s.grace_ends_at && new Date(s.grace_ends_at).getTime() < now)).length;
  const dueSoon = subscriptions.filter((s) => s.expires_at && new Date(s.expires_at).getTime() >= now && new Date(s.expires_at).getTime() <= now + 7 * 86400000).length;
  const paid = payments.filter((p) => p.status === "paid");
  const pending = payments.filter((p) => ["initiated","pending","under_review"].includes(p.status));
  const revenue = paid.reduce((sum,p) => sum + Number(p.amount || 0), 0);
  const revenueMonth = paid.filter((p) => p.paid_at && new Date(p.paid_at) >= monthStart).reduce((sum,p) => sum + Number(p.amount || 0), 0);
  const connection = connections[0];
  const waStatus = connection?.connection_status || "disconnected";
  const last30 = new Date(now - 30 * 86400000);
  const seriesByMonth = (rows, field, filter = () => true) => {
    const map = new Map();
    for (const row of rows.filter(filter)) {
      const key = String(row[field] || "").slice(0,7);
      if (key) map.set(key, (map.get(key) || 0) + 1);
    }
    return [...map.entries()].sort().map(([period,value]) => ({period,value}));
  };
  return {
    totals: {
      members: members.length, active, grace_period: grace, expired,
      new_signups: members.filter((m) => new Date(m.created_at) >= last30).length,
      payments_confirmed: paid.length, payments_pending: pending.length,
      revenue_total_kz: revenue, revenue_month_kz: revenueMonth, due_soon: dueSoon,
      removals_pending: operations.length,
    },
    whatsapp: { status: waStatus === "connected" ? "connected" : waStatus === "error" ? "error" : "disconnected", adapter: "baileys", last_seen_at: connection?.last_connected_at || null },
    series: {
      member_growth: seriesByMonth(members,"created_at"),
      revenue_kz: seriesByMonth(paid,"paid_at").map((x) => ({...x,value: paid.filter((p) => String(p.paid_at || "").slice(0,7) === x.period).reduce((s,p) => s + Number(p.amount || 0),0)})),
      payments: seriesByMonth(paid,"paid_at"),
      renewals: seriesByMonth(paid.filter((p) => p.payment_type === "renewal"),"paid_at"),
      expirations: seriesByMonth(subscriptions,"expires_at",(s) => s.status === "expired"),
    },
  };
}

async function adminMembers(q) {
  const page = Math.max(1, Number(q.page || 1));
  const perPage = 25;
  const [members, subscriptions, memberships, groups, communities, operations] = await Promise.all([
    sb("members?select=id,full_name,phone,phone_e164,email,province,city,status,created_at&order=created_at.desc"),
    sb("subscriptions?select=member_id,community_id,status,expires_at,grace_ends_at&order=created_at.desc"),
    sb("group_memberships?select=member_id,whatsapp_group_id,status,joined_at"),
    sb("whatsapp_groups?select=id,name,community_id,group_type,is_active"),
    sb("communities?select=id,name"),
    sb("access_operations?select=member_id,whatsapp_group_id,operation_type,status,idempotency_key"),
  ]);
  const latestSub = new Map();
  for (const s of subscriptions) if (!latestSub.has(s.member_id)) latestSub.set(s.member_id,s);
  const membershipsByMember = new Map();
  for (const membership of memberships) {
    const list = membershipsByMember.get(membership.member_id) || [];
    list.push(membership);
    membershipsByMember.set(membership.member_id, list);
  }
  let rows = members.map((m) => {
    const sub = latestSub.get(m.id);
    const due = sub?.expires_at || null;
    const communityGroup = groups.find((group) => group.community_id === sub?.community_id && group.group_type === "community" && group.is_active);
    const communityMembership = communityGroup
      ? (membershipsByMember.get(m.id) || []).find((membership) => membership.whatsapp_group_id === communityGroup.id)
      : null;
    const communityOperationFailed = communityGroup && operations.some((operation) =>
      operation.member_id === m.id &&
      operation.whatsapp_group_id === communityGroup.id &&
      operation.operation_type === "add" &&
      operation.status === "failed" &&
(String(operation.idempotency_key || "").startsWith("renewal-add:") || String(operation.idempotency_key || "").startsWith("registration-add:"))
    );
    let accessStatus = "none";
    if (communityMembership?.status === "joined") accessStatus = "active";
    else if (communityMembership?.status === "removal_pending") accessStatus = "removal_pending";
    else if (communityMembership?.status === "removed") accessStatus = "removed";
    else if (communityOperationFailed) accessStatus = "failed";
    else if (communityMembership?.status === "pending_invitation" || communityMembership?.status === "invited") accessStatus = "pending";
    else if (communityMembership?.status === "failed") accessStatus = "failed";
    const daysRemaining = due ? Math.max(0, Math.ceil((new Date(due).getTime() - Date.now()) / 86400000)) : 0;
    const graceDaysRemaining = sub?.grace_ends_at ? Math.max(0, Math.ceil((new Date(sub.grace_ends_at).getTime() - Date.now()) / 86400000)) : 0;
    return {
      id: m.id, full_name: m.full_name, whatsapp: m.phone_e164 || m.phone, email: m.email,
      province: m.province || "", city: m.city || "", registered_at: m.created_at,
      subscription_status: !sub ? null : (sub.grace_ends_at && new Date(sub.grace_ends_at).getTime() < Date.now() ? "expired" : (sub.expires_at && new Date(sub.expires_at).getTime() <= Date.now() ? "grace_period" : sub.status)),
      due_at: due,
      days_remaining: daysRemaining,
      grace_days_remaining: graceDaysRemaining,
      access_status: accessStatus,
      community_name: communities.find((community)=>community.id===sub?.community_id)?.name || "—",
      community_group_id: communityGroup?.id || null,
      community_membership_status: communityMembership?.status || null,
      community_joined_at: communityMembership?.status === "joined" ? communityMembership.joined_at || null : null,
      groups: (membershipsByMember.get(m.id) || [])
        .filter((membership)=>groups.some((group)=>group.id===membership.whatsapp_group_id && group.community_id===sub?.community_id && group.group_type==="subgroup"))
        .map((membership)=>({
          id:membership.whatsapp_group_id,
          name:groups.find((group)=>group.id===membership.whatsapp_group_id)?.name || "Grupo",
          status:membership.status,
          joined_at:membership.joined_at || null,
        })),
    };
  });
  if (q.search) {
    const term = String(q.search).toLowerCase();
    rows = rows.filter((m) => [m.full_name,m.whatsapp,m.email].some((v) => String(v || "").toLowerCase().includes(term)));
  }
  if (q.status && q.status !== "all") rows = rows.filter((m) => m.subscription_status === q.status);
  if (q.from) rows = rows.filter((m) => m.registered_at >= q.from);
  if (q.to) rows = rows.filter((m) => m.registered_at.slice(0,10) <= q.to);
  const total = rows.length;
  return { data: rows.slice((page-1)*perPage,page*perPage), meta: { current_page: page, last_page: Math.max(1,Math.ceil(total/perPage)), per_page: perPage, total } };
}


async function adminConfirmWhatsAppMembership(memberId, body, user) {
  if (!isUuid(memberId) || !isUuid(body?.group_id)) return {status:422,body:{message:"Membro ou grupo inválido."}};
  const [memberRows,groupRows,membershipRows] = await Promise.all([
    sb("members?select=id,full_name,phone,phone_e164&id=eq."+memberId+"&limit=1"),
    sb("whatsapp_groups?select=id,name,community_id,external_group_id,group_type,is_active,sync_status&id=eq."+body.group_id+"&limit=1"),
    sb("group_memberships?select=id,status,joined_at,removed_at&member_id=eq."+memberId+"&whatsapp_group_id=eq."+body.group_id+"&limit=1"),
  ]);
  const member=memberRows[0], group=groupRows[0], membership=membershipRows[0];
  if(!member) return {status:404,body:{message:"Membro não encontrado."}};
  if(!group || !group.is_active || group.sync_status!=="synced" || !group.external_group_id) return {status:409,body:{message:"O grupo não está ativo e sincronizado no catálogo da Encontre+."}};
  if(!membership) return {status:404,body:{message:"Não existe uma inscrição autorizada deste membro para o grupo selecionado."}};
  if(membership.status==="joined") return {status:200,body:{message:"Esta entrada já estava confirmada.",already_confirmed:true}};
  if(!["pending_invitation","invited","failed","removed"].includes(membership.status)) return {status:409,body:{message:"O estado atual da associação não permite confirmação manual."}};
  const subscriptions=await sb("subscriptions?select=id,status,community_id&member_id=eq."+memberId+"&community_id=eq."+group.community_id+"&order=created_at.desc&limit=1");
  const subscription=subscriptions[0];
  if(!subscription || !["pending","active","grace_period"].includes(subscription.status)) return {status:409,body:{message:"O membro não tem uma inscrição ou renovação válida para esta comunidade."}};
  if(group.group_type==="subgroup"){
    const roots=await sb("whatsapp_groups?select=id&community_id=eq."+group.community_id+"&group_type=eq.community&is_active=eq.true&limit=1");
    if(!roots[0]) return {status:409,body:{message:"A Comunidade principal não está configurada."}};
    const rootMembership=await sb("group_memberships?select=status&member_id=eq."+memberId+"&whatsapp_group_id=eq."+roots[0].id+"&limit=1");
    if(rootMembership[0]?.status!=="joined") return {status:409,body:{message:"Confirme primeiro a entrada na Comunidade principal."}};
  } else if(group.group_type!=="community"){
    return {status:422,body:{message:"Só é possível confirmar a Comunidade principal ou um subgrupo."}};
  }
  const phone=digits(member.phone_e164 || member.phone);
  if(!/^\d{8,15}$/.test(phone)) return {status:422,body:{message:"O número de WhatsApp do membro é inválido."}};
  const eventId="manual-admin-"+crypto.randomUUID(), occurredAt=iso(new Date());
  const result=await sb("rpc/confirm_whatsapp_participant",{
    method:"POST",body:JSON.stringify({p_event_id:eventId,p_external_group_id:group.external_group_id,p_participant_phone:phone,p_occurred_at:occurredAt}),
  });
  const note=String(body.note || "").trim().slice(0,300) || null;
  await sb("group_memberships?member_id=eq."+memberId+"&whatsapp_group_id=eq."+group.id,{
    method:"PATCH",body:JSON.stringify({confirmation_source:"manual_admin",confirmed_by_email:user?.email || null,confirmed_at:occurredAt,confirmation_note:note,updated_at:occurredAt}),
    headers:{Prefer:"return=minimal"},
  });
  await sb("whatsapp_webhook_events?event_id=eq."+encodeURIComponent(eventId),{
    method:"PATCH",body:JSON.stringify({event_type:"whatsapp.participant_added_manual",result:{...(result && typeof result==="object"?result:{}),source:"manual_admin",actor_email:user?.email || null,group_name:group.name,note}}),
    headers:{Prefer:"return=minimal"},
  });
  if(group.group_type==="community"){
    await sb("access_operations?member_id=eq."+memberId+"&operation_type=eq.add&status=in.(queued,retry_pending,processing)",{
      method:"PATCH",body:JSON.stringify({status:"cancelled",next_retry_at:null,last_error:"Aguarda adição manual no subgrupo pelo administrador.",updated_at:occurredAt}),
      headers:{Prefer:"return=minimal"},
    });
  }
  await writeAudit(user,"whatsapp.membership_confirmed_manually","group_membership",membership.id,{status:membership.status},
    {status:"joined",confirmation_source:"manual_admin",group_id:group.id,group_name:group.name,confirmed_at:occurredAt,note},memberId);
  return {status:200,body:{message:group.group_type==="community"?"Entrada na Comunidade confirmada. O período gratuito de 30 dias começou agora.":"Entrada no subgrupo confirmada.",data:result}};
}

async function adminImportExternalParticipants(body,user) {
  if(!isUuid(body?.community_id) || !isUuid(body?.group_id) || !Array.isArray(body?.rows) || body.rows.length<1 || body.rows.length>1000)
    return {status:422,body:{message:"Indique a comunidade, o grupo e uma lista de 1 a 1.000 participantes."}};
  const groups=await sb("whatsapp_groups?select=id,name,community_id,group_type,is_active,sync_status&id=eq."+body.group_id+"&limit=1");
  const group=groups[0];
  if(!group || group.community_id!==body.community_id || group.group_type!=="community" || !group.is_active || group.sync_status!=="synced")
    return {status:409,body:{message:"A importação só pode ser associada à Comunidade principal ativa e sincronizada."}};
  const deduped=new Map();
  for(const item of body.rows){
    const phone=digits(item?.phone);
    if(/^\d{8,15}$/.test(phone) && !deduped.has(phone))
      deduped.set(phone,{phone,display_name:String(item?.name || "").trim().slice(0,120) || null});
  }
  const rows=[...deduped.values()];
  if(!rows.length) return {status:422,body:{message:"Não encontrei números válidos. Use um número por linha ou Nome, número."}};
  const memberRows=await sb("members?select=id,full_name,phone_e164,phone");
  const membersByPhone=new Map(memberRows.map((m)=>[digits(m.phone_e164 || m.phone),m]));
  const now=iso(new Date()), matched=rows.filter((row)=>membersByPhone.has(row.phone)).length;
  const batchRows=await sb("whatsapp_participant_import_batches",{
    method:"POST",body:JSON.stringify([{community_id:body.community_id,whatsapp_group_id:body.group_id,source_label:String(body.source_label || "Lista manual").slice(0,120),imported_by_email:user?.email || null,rows_received:rows.length,registered_matches:matched,external_count:rows.length-matched}]),
    headers:{Prefer:"return=representation"},
  });
  const batch=batchRows[0];
  if(!batch?.id) throw new Error("Não foi possível registar o lote de importação.");
  const payload=rows.map((row)=>({community_id:body.community_id,whatsapp_group_id:body.group_id,phone_e164:row.phone,
    display_name:row.display_name || membersByPhone.get(row.phone)?.full_name || null,member_id:membersByPhone.get(row.phone)?.id || null,
    import_batch_id:batch.id,source:"manual_admin_import",last_imported_at:now,updated_at:now}));
  for(let i=0;i<payload.length;i+=200){
    await sb("whatsapp_external_participants?on_conflict=whatsapp_group_id,phone_e164",{
      method:"POST",body:JSON.stringify(payload.slice(i,i+200)),headers:{Prefer:"resolution=merge-duplicates,return=minimal"},
    });
  }
  await writeAudit(user,"whatsapp.external_participants_imported","whatsapp_participant_import_batch",batch.id,null,
    {community_id:body.community_id,group_id:body.group_id,rows_received:rows.length,registered_matches:matched,external_count:rows.length-matched});
  return {status:200,body:{message:"Lista importada. Nenhuma pessoa foi adicionada ou removida do WhatsApp.",batch_id:batch.id,rows_received:rows.length,registered_matches:matched,external_count:rows.length-matched}};
}

async function adminListExternalParticipants(q) {
  let filter="select=id,community_id,whatsapp_group_id,phone_e164,display_name,member_id,is_protected,source,last_imported_at,created_at&order=last_imported_at.desc&limit=500";
  if(q.group_id && isUuid(q.group_id)) filter+="&whatsapp_group_id=eq."+q.group_id;
  else if(q.community_id && isUuid(q.community_id)) filter+="&community_id=eq."+q.community_id;
  const [participants,members,groups]=await Promise.all([
    sb("whatsapp_external_participants?"+filter),sb("members?select=id,full_name,phone_e164,phone"),
    sb("whatsapp_groups?select=id,name,group_type,community_id"),
  ]);
  return {data:participants.map((p)=>({...p,member:members.find((m)=>m.id===p.member_id)||null,group:groups.find((g)=>g.id===p.whatsapp_group_id)||null}))};
}


async function adminPayments() {
  const [payments,members] = await Promise.all([
    sb("payments?select=id,member_id,subscription_id,amount,currency,status,payment_reference,payment_type,provider,provider_reference,created_at,paid_at,rejection_reason,metadata&order=created_at.desc&limit=500"),
    sb("members?select=id,full_name,phone_e164,phone,email"),
  ]);
  return {data:payments.map((p)=>({
    ...p,
    member:members.find((m)=>m.id===p.member_id) || null,
  }))};
}

async function confirmRenewalPayment(paymentId) {
  const rows = await sb("payments?select=id,member_id,subscription_id,amount,status,payment_type,payment_reference&id=eq."+paymentId+"&limit=1");
  const payment = rows[0];
  if (!payment) return {status:404,body:{message:"Pagamento não encontrado."}};
  if (payment.status === "paid") return {status:200,body:{message:"Pagamento já confirmado."}};
  if (payment.payment_type !== "renewal" || !payment.subscription_id) return {status:409,body:{message:"Este pagamento não é uma renovação válida."}};
  const [subs,members] = await Promise.all([
    sb("subscriptions?select=id,member_id,community_id,plan_id,status,starts_at,expires_at,grace_ends_at&id=eq."+payment.subscription_id+"&limit=1"),
    sb("members?select=id,phone_e164,phone&id=eq."+payment.member_id+"&limit=1"),
  ]);
  const sub=subs[0], member=members[0];
  if (!sub || !member || sub.member_id !== payment.member_id) return {status:409,body:{message:"A subscrição associada ao pagamento não é válida."}};
  const plans = await sb("plans?select=renewal_price,duration_days,grace_days&id=eq."+sub.plan_id+"&limit=1");
  const plan=plans[0];
  if (!plan || Number(payment.amount)!==Number(plan.renewal_price) || Number(plan.renewal_price)!==1000) return {status:409,body:{message:"O valor do pagamento não corresponde à renovação de 1.000 Kz."}};
  const now=new Date();
  const currentExpiry=sub.expires_at ? new Date(sub.expires_at) : now;
  const renewalStart=currentExpiry.getTime()>now.getTime()?currentExpiry:now;
  const expires=new Date(renewalStart.getTime()+Number(plan.duration_days)*86400000);
  const grace=new Date(expires.getTime()+Number(plan.grace_days)*86400000);
  await sb("subscriptions?id=eq."+sub.id,{
    method:"PATCH",
    body:JSON.stringify({status:"active",starts_at:sub.starts_at || iso(now),expires_at:iso(expires),grace_ends_at:iso(grace),ended_at:null,updated_at:iso(now)}),
    headers:{Prefer:"return=minimal"},
  });
  await sb("payments?id=eq."+payment.id,{
    method:"PATCH",
    body:JSON.stringify({status:"paid",paid_at:iso(now),verified_at:iso(now),rejection_reason:null,updated_at:iso(now)}),
    headers:{Prefer:"return=minimal"},
  });
  // Renewal restores the parent Community only. Members choose their subgroups again inside WhatsApp.
  const communityGroups=await sb("whatsapp_groups?select=id&community_id=eq."+sub.community_id+"&group_type=eq.community");
  const communityGroupIds=communityGroups.map((group)=>group.id);
  const memberships=communityGroupIds.length
    ? await sb("group_memberships?select=id,whatsapp_group_id,status&member_id=eq."+member.id+"&whatsapp_group_id=in.("+communityGroupIds.join(",")+")")
    : [];
  // Renewal updates billing only. Re-entry is always manual; never contact WhatsApp here.
  for(const membership of memberships){
    if(membership.status==="joined") continue;
    const operationKey="renewal-add:"+payment.id+":"+membership.whatsapp_group_id;
    const existingOps=await sb("access_operations?select=id,status&idempotency_key=eq."+encodeURIComponent(operationKey)+"&limit=1");
    const operation=existingOps[0];
    if(!operation){
      await sb("access_operations",{
        method:"POST",
        body:JSON.stringify([{member_id:member.id,whatsapp_group_id:membership.whatsapp_group_id,operation_type:"add",status:"cancelled",idempotency_key:operationKey,attempts:0,last_error:"Renovação confirmada; aguarda reentrada manual pelo administrador."}]),
        headers:{Prefer:"return=minimal"},
      });
    }else{
      await sb("access_operations?id=eq."+operation.id,{
        method:"PATCH",body:JSON.stringify({status:"cancelled",next_retry_at:null,last_error:"Renovação confirmada; aguarda reentrada manual pelo administrador.",updated_at:iso(now)}),
        headers:{Prefer:"return=minimal"},
      });
    }
    await sb("group_memberships?id=eq."+membership.id,{
      method:"PATCH",body:JSON.stringify({status:"pending_invitation",removed_at:null,updated_at:iso(now)}),
      headers:{Prefer:"return=minimal"},
    });
  }
  await sb("audit_logs",{
    method:"POST",
    body:JSON.stringify([{member_id:member.id,action:"renewal.payment_confirmed",entity_type:"payment",entity_id:payment.id,old_values:{payment_status:payment.status,subscription_status:sub.status},new_values:{payment_status:"paid",subscription_status:"active",expires_at:iso(expires)}}]),
    headers:{Prefer:"return=minimal"},
  });
  return {status:200,body:{message:"Renovação confirmada.",expires_at:iso(expires)}};
}


function verifyKursinhaSignature(rawBody, header) {
  if (!KURSINHA_SECRET || !header) return false;
  const expected = "sha256=" + createHmac("sha256", KURSINHA_SECRET).update(rawBody).digest("hex");
  const a = Buffer.from(String(header)), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a,b);
}

async function resolveKursinhaPayment(data, saleId, event) {
  const bySale = await sb("payments?select=id,member_id,subscription_id,amount,status,payment_type,payment_reference,provider_reference,metadata,created_at&provider=eq.kursinha&provider_reference=eq."+encodeURIComponent(saleId)+"&limit=1");
  if (bySale[0]) return bySale[0];
  const phone = digits(data?.buyer?.phone);
  let members = [];
  if (/^\d{8,15}$/.test(phone)) {
    members = await sb("members?select=id,phone_e164,phone,email&phone_e164=eq."+encodeURIComponent(phone)+"&limit=2");
  }
  if (!members.length && data?.buyer?.email) {
    members = await sb("members?select=id,phone_e164,phone,email&email=ilike."+encodeURIComponent(String(data.buyer.email).trim())+"&limit=2");
  }
  if (members.length !== 1) throw new Error(members.length ? "Kursinha buyer identity matches multiple Encontre+ members." : "No Encontre+ member matches the Kursinha buyer phone or email.");
  const member = members[0];
  const subs = await sb("subscriptions?select=id,member_id,community_id,plan_id,status,starts_at,expires_at,grace_ends_at&member_id=eq."+member.id+"&order=created_at.desc&limit=100");
  if (!subs.length) throw new Error("No Encontre+ subscription matches the Kursinha buyer.");
  const subIds = new Set(subs.map((sub)=>sub.id));
  const pendingRows = await sb("payments?select=id,member_id,subscription_id,amount,status,payment_type,payment_reference,provider_reference,metadata,created_at&member_id=eq."+member.id+"&provider=eq.kursinha&payment_type=eq.renewal&status=in.(initiated,pending,under_review)&order=created_at.desc&limit=100");
  const pendingMatches = pendingRows.filter((payment)=>subIds.has(payment.subscription_id));
  if (pendingMatches.length === 1) return pendingMatches[0];
  if (pendingMatches.length > 1) throw new Error("Multiple pending community renewals match this phone; refusing to assign the sale to the wrong community.");
  const eligible = subs.filter((sub)=>["active","grace_period","expired","cancelled"].includes(sub.status));
  if (eligible.length !== 1) throw new Error("The buyer has multiple community subscriptions and this Kursinha sale cannot be safely assigned.");
  const sub = eligible[0];
  const created = await sb("payments",{
    method:"POST",
    body:JSON.stringify([{member_id:member.id,subscription_id:sub.id,amount:1000,currency:"AOA",payment_type:"renewal",provider:"kursinha",provider_reference:saleId,payment_reference:"KUR-"+String(saleId).replace(/[^a-zA-Z0-9_-]/g,"").slice(-24),idempotency_key:"kursinha:"+saleId,status:event==="sale.cancelled"?"cancelled":"pending",metadata:{product_id:KURSINHA_PRODUCT_ID,checkout_url:KURSINHA_CHECKOUT_URL,sale_id:saleId,order_id:data?.orderId || null,buyer_id:data?.buyer?.id || null}}]),
    headers:{Prefer:"return=representation"},
  });
  return created[0];
}
async function handleKursinhaWebhook(request) {
  if (!KURSINHA_SECRET) return json(503,{message:"Webhook Kursinha ainda não está configurado no servidor."});
  const raw = await request.text();
  if (!verifyKursinhaSignature(raw,request.headers.get("x-webhook-signature"))) return json(401,{message:"Assinatura do webhook inválida."});
  let payload;
  try { payload=JSON.parse(raw); } catch { return json(400,{message:"JSON inválido."}); }
  const event=String(payload?.event || ""), data=payload?.data || {}, saleId=String(data.saleId || "");
  if (!["sale.pending","sale.approved","sale.cancelled"].includes(event) || !saleId) return json(400,{message:"Evento Kursinha inválido ou sem saleId."});
  if (String(data?.product?.id || "")!==KURSINHA_PRODUCT_ID || Number(data?.product?.price)!==1000 || String(data?.product?.currency || "")!=="AOA") {
    await sb("webhook_events?on_conflict=provider,external_event_id",{method:"POST",body:JSON.stringify([{provider:"kursinha",external_event_id:event+":"+saleId,event_type:event,payload,signature_valid:true,processing_status:"ignored",processed_at:iso(new Date())}]),headers:{Prefer:"resolution=ignore-duplicates,return=minimal"}});
    return json(200,{received:true,ignored:true});
  }
  const externalId=event+":"+saleId;
  const inserted=await sb("webhook_events?on_conflict=provider,external_event_id",{method:"POST",body:JSON.stringify([{provider:"kursinha",external_event_id:externalId,event_type:event,payload,signature_valid:true,processing_status:"processing"}]),headers:{Prefer:"resolution=ignore-duplicates,return=representation"}});
  let eventRow=inserted?.[0];
  if (!eventRow) {
    const rows=await sb("webhook_events?select=id,processing_status&provider=eq.kursinha&external_event_id=eq."+encodeURIComponent(externalId)+"&limit=1");
    eventRow=rows[0];
    if (["processed","ignored","processing"].includes(eventRow?.processing_status)) return json(200,{received:true,duplicate:true});
    if (eventRow?.id) await sb("webhook_events?id=eq."+eventRow.id,{method:"PATCH",body:JSON.stringify({processing_status:"processing",payload,signature_valid:true}),headers:{Prefer:"return=minimal"}});
  }
  try {
    const payment=await resolveKursinhaPayment(data,saleId,event);
    if (!payment) throw new Error("Renewal payment could not be associated with an Encontre+ member.");
    const now=new Date(), nowIso=iso(now);
    const metadata={...(payment.metadata || {}),product_id:data?.product?.id,product_name:data?.product?.name || "Encontre +",sale_id:saleId,order_id:data?.orderId || null,buyer_id:data?.buyer?.id || null,transaction_id:data?.payment?.transactionId || null,payment_method:data?.payment?.method || null,last_event:event,last_event_timestamp:payload.timestamp || nowIso,checkout_url:KURSINHA_CHECKOUT_URL};
    if (event==="sale.pending") {
      if (!["paid","cancelled"].includes(payment.status)) {
        await sb("payments?id=eq."+payment.id,{method:"PATCH",body:JSON.stringify({provider:"kursinha",provider_reference:saleId,status:"pending",payment_method:data?.payment?.method || null,metadata,updated_at:nowIso}),headers:{Prefer:"return=minimal"}});
        await sb("audit_logs",{method:"POST",body:JSON.stringify([{member_id:payment.member_id,action:"renewal.payment_pending",entity_type:"payment",entity_id:payment.id,old_values:{status:payment.status},new_values:{status:"pending",sale_id:saleId,amount:1000,currency:"AOA"}}]),headers:{Prefer:"return=minimal"}});
      }
    } else if (event==="sale.approved") {
      if (payment.status!=="paid") {
        await sb("payments?id=eq."+payment.id,{method:"PATCH",body:JSON.stringify({provider:"kursinha",provider_reference:saleId,payment_method:data?.payment?.method || null,metadata,updated_at:nowIso}),headers:{Prefer:"return=minimal"}});
        const confirmed=await confirmRenewalPayment(payment.id);
        if (confirmed.status>=400) throw new Error(confirmed.body?.message || "Renewal activation failed.");
      }
    } else {
      const wasPaid=payment.status==="paid";
      await sb("payments?id=eq."+payment.id,{method:"PATCH",body:JSON.stringify({provider:"kursinha",provider_reference:saleId,status:"cancelled",payment_method:data?.payment?.method || null,metadata,updated_at:nowIso}),headers:{Prefer:"return=minimal"}});
      await sb("audit_logs",{method:"POST",body:JSON.stringify([{member_id:payment.member_id,action:"renewal.payment_cancelled",entity_type:"payment",entity_id:payment.id,old_values:{status:payment.status},new_values:{status:"cancelled",sale_id:saleId,was_paid:wasPaid}}]),headers:{Prefer:"return=minimal"}});
      if (wasPaid && payment.subscription_id) {
        const newerPaid=await sb("payments?select=id&subscription_id=eq."+payment.subscription_id+"&provider=eq.kursinha&payment_type=eq.renewal&status=eq.paid&created_at=gt."+encodeURIComponent(payment.created_at || nowIso)+"&limit=1");
        const subs=await sb("subscriptions?select=id,status,expires_at&id=eq."+payment.subscription_id+"&limit=1");
        const sub=subs[0];
        if (sub && !newerPaid.length) {
          await sb("subscriptions?id=eq."+sub.id,{method:"PATCH",body:JSON.stringify({status:"cancelled",grace_ends_at:nowIso,ended_at:nowIso,updated_at:nowIso}),headers:{Prefer:"return=minimal"}});
          await sb("audit_logs",{method:"POST",body:JSON.stringify([{member_id:payment.member_id,action:"subscription.cancelled_after_kursinha_refund",entity_type:"subscription",entity_id:sub.id,old_values:{status:sub.status,expires_at:sub.expires_at},new_values:{status:"cancelled",ended_at:nowIso,sale_id:saleId}}]),headers:{Prefer:"return=minimal"}});
        } else if (sub && newerPaid.length) {
          await sb("audit_logs",{method:"POST",body:JSON.stringify([{member_id:payment.member_id,action:"renewal.refund_did_not_revoke_newer_paid_access",entity_type:"subscription",entity_id:sub.id,old_values:{status:sub.status},new_values:{status:sub.status,newer_paid_payment_id:newerPaid[0].id,cancelled_sale_id:saleId}}]),headers:{Prefer:"return=minimal"}});
        }
      }
    }
    if (eventRow?.id) await sb("webhook_events?id=eq."+eventRow.id,{method:"PATCH",body:JSON.stringify({processing_status:"processed",processed_at:nowIso}),headers:{Prefer:"return=minimal"}});
    return json(200,{received:true,processed:true,event});
  } catch (error) {
    if (eventRow?.id) await sb("webhook_events?id=eq."+eventRow.id,{method:"PATCH",body:JSON.stringify({processing_status:"failed"}),headers:{Prefer:"return=minimal"}}).catch(()=>{});
    throw error;
  }
}

export default async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  const method = request.method || "GET";
  const url = new URL(request.url);
  const q = Object.fromEntries(url.searchParams.entries());
  const path = q.path || "/";
  try {
    if (path === "/health") { await sb("plans?select=id&limit=1"); return json(200,{status:"ok",supabase:"connected",time:iso(new Date())}); }
    if (path === "/public/communities" && method === "GET") return json(200,await publicCommunities());
    if (path === "/public/plan" && method === "GET") return json(200,await publicPlan());
    if (path === "/public/interests" && method === "GET") return json(200,await publicInterests());
    if (path === "/public/registrations/continue" && method === "GET") {
      const continuation = await loadRegistrationContinuation(q.token);
      if (!continuation) return json(410,{message:"Este link de continuação é inválido ou expirou. Não faça uma nova inscrição; contacte a equipa Encontre+ para recuperar a inscrição existente."});
      return json(200,{reference:continuation.subscription.id,whatsapp:continuation.phone,full_name:continuation.member.full_name});
    }
    if (path === "/public/registrations/continue" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const continuation = await loadRegistrationContinuation(body.token);
      if (!continuation) return json(410,{message:"Este link de continuação é inválido ou expirou. Não faça uma nova inscrição; contacte a equipa Encontre+ para recuperar a inscrição existente."});
      const {payload,subscription,phone} = continuation;
      const groups = await sb("whatsapp_groups?select=id,external_group_id&community_id=eq." + payload.community_id + "&group_type=eq.community&is_active=eq.true&sync_status=eq.synced&limit=1");
      const mainGroup = groups[0];
      if (!mainGroup) return json(409,{message:"A Comunidade WhatsApp ainda não está sincronizada. A inscrição existente foi preservada."});
      const memberships = await sb("group_memberships?select=id,status&member_id=eq." + payload.member_id + "&whatsapp_group_id=eq." + mainGroup.id + "&limit=1");
      const membership = memberships[0];
      if (!membership) return json(409,{message:"Não foi encontrada a associação original desta inscrição. A equipa Encontre+ terá de a verificar."});
      if (membership.status === "joined") return json(200,{reference:subscription.id,whatsapp:phone,status:"already_joined"});
      if (!["pending_invitation","invited","failed","removed"].includes(membership.status)) return json(409,{message:"A inscrição está num estado que não permite retomar automaticamente. Contacte a equipa Encontre+."});

      const operationKey = "renewal-add:registration:" + membership.id;
      const operations = await sb("access_operations?select=id,status&idempotency_key=eq." + encodeURIComponent(operationKey) + "&limit=1");
      const operation = operations[0];
      const now = new Date();
      if (!operation) {
        await sb("access_operations",{
          method:"POST",
          body:JSON.stringify([{member_id:payload.member_id,whatsapp_group_id:mainGroup.id,operation_type:"add",status:"cancelled",idempotency_key:operationKey,attempts:0,last_error:"Aguarda adição manual pelo administrador da Encontre+."}]),
          headers:{Prefer:"return=minimal"},
        });
      } else if (operation.status !== "succeeded") {
        await sb("access_operations?id=eq." + operation.id,{
          method:"PATCH",
          body:JSON.stringify({status:"cancelled",next_retry_at:null,last_error:"Aguarda adição manual pelo administrador da Encontre+.",updated_at:now.toISOString()}),
          headers:{Prefer:"return=minimal"},
        });
      }
      await sb("group_memberships?id=eq." + membership.id,{
        method:"PATCH",
        body:JSON.stringify({status:"pending_invitation",external_participant_id:phone+"@s.whatsapp.net",removed_at:null,updated_at:now.toISOString()}),
        headers:{Prefer:"return=minimal"},
      });
      return json(202,{reference:subscription.id,whatsapp:phone,status:"awaiting_manual_whatsapp_add",message:"A sua inscrição foi recuperada. A equipa Encontre+ irá adicionar o seu número manualmente e confirmar a entrada no painel. Não precisa de preencher outra inscrição."});      return json(202,{reference:subscription.id,whatsapp:phone,status:"retry_queued"});
    }

    if (path === "/webhooks/kursinha" && method === "POST") return await handleKursinhaWebhook(request);

    const publicRoute = (path === "/public/registrations" && method === "POST") || (path === "/public/registrations/continue" && (method === "GET" || method === "POST")) || (path.startsWith("/public/registrations/") && method === "GET") || (path.startsWith("/public/registrations/") && path.endsWith("/renewal") && method === "POST");
    const user = await requireSuperAdmin(request);
    if (!publicRoute && !user) return json(401,{message:"Sessão inválida ou sem permissão de Super Admin."});

    if (path === "/admin/communities" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const result = await adminCreateCommunity(body, user);
      return json(result.status, result.body);
    }
    const communityRestore = path.match(/^\/admin\/communities\/([0-9a-f-]{36})\/restore$/i);
    if (communityRestore && method === "POST") {
      const result = await adminRestoreCommunity(communityRestore[1], user);
      return json(result.status, result.body);
    }
    const communityAction = path.match(/^\/admin\/communities\/([0-9a-f-]{36})$/i);
    if (communityAction && method === "DELETE") {
      const result = await adminArchiveCommunity(communityAction[1], user);
      return json(result.status, result.body);
    }
    if (communityAction && method === "PATCH") {
      const body = await request.json().catch(() => ({}));
      const result = await adminUpdateCommunity(communityAction[1], body, user);
      return json(result.status, result.body);
    }
    if (path === "/admin/dashboard" && method === "GET") return json(200,await adminDashboard());
    if (path === "/admin/access/orchestrator" && method === "GET") {
      try { return json(200, await bridge("/access/orchestrator")); }
      catch (error) { return json(503, { message: error instanceof Error ? error.message : "Coordenador WhatsApp indisponível." }); }
    }
    if (path === "/admin/access/orchestrator" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      if (typeof body.paused !== "boolean") return json(422, { message: "Indique se pretende pausar ou retomar a fila." });
      try {
        const result = await bridge("/access/orchestrator/pause", "POST", {
          paused: body.paused,
          reason: String(body.reason || (body.paused ? "Pausa solicitada no Superadmin" : "")).slice(0, 300),
        });
        await writeAudit(user, body.paused ? "access.orchestrator_paused" : "access.orchestrator_resumed", "whatsapp_access_orchestrator", "global", null, result?.data || result);
        return json(200, { message: body.paused ? "Fila WhatsApp pausada. As inscrições continuam a ser recebidas." : "Fila WhatsApp retomada.", data: result?.data || result });
      } catch (error) {
        return json(503, { message: error instanceof Error ? error.message : "Não foi possível alterar o estado do coordenador." });
      }
    }
    const resourceMatch = path.match(/^\/admin\/resources\/(subscriptions|audit|communities|access|registrations|notifications|plans|users|reports)$/);
    if (resourceMatch && method === "GET") return json(200,await adminResource(resourceMatch[1],q));
    const manualRemove = path.match(/^\/admin\/members\/([0-9a-f-]{36})\/remove$/i);
    if (manualRemove && method === "POST") {
      const memberId = manualRemove[1];
      const [memberRows, subs] = await Promise.all([
        sb("members?select=id,full_name,phone,phone_e164&id=eq." + memberId + "&limit=1"),
        sb("subscriptions?select=id,community_id,status,expires_at,grace_ends_at&member_id=eq." + memberId + "&order=created_at.desc&limit=1"),
      ]);
      const member = memberRows[0];
      const subscription = subs[0];
      if (!member) return json(404,{message:"Membro não encontrado."});
      if (!subscription) return json(409,{message:"Este membro não tem uma subscrição para revogar."});
      const phone = digits(member.phone_e164 || member.phone);
      if (!/^\d{8,15}$/.test(phone)) return json(409,{message:"O número WhatsApp deste membro não é válido. Corrija o contacto antes de revogar o acesso."});
      const now = iso(new Date());
      await sb("subscriptions?id=eq." + subscription.id, {
        method:"PATCH",
        body:JSON.stringify({status:"cancelled",grace_ends_at:now,ended_at:now,updated_at:now}),
        headers:{Prefer:"return=minimal"},
      });
      const groups = await sb("whatsapp_groups?select=id,external_group_id,group_type,is_active&community_id=eq." + subscription.community_id);
      const groupIds = groups.map((group) => group.id);
      const existingMemberships = groupIds.length
        ? await sb("group_memberships?select=id,whatsapp_group_id,status&member_id=eq." + memberId + "&whatsapp_group_id=in.(" + groupIds.join(",") + ")")
        : [];
      const membershipByGroup = new Map(existingMemberships.map((membership) => [membership.whatsapp_group_id, membership]));
      let queued = 0;
      for (const group of groups) {
        let membership = membershipByGroup.get(group.id);
        if (!membership) {
          const inserted = await sb("group_memberships", {
            method:"POST",
            body:JSON.stringify([{
              member_id:memberId,
              whatsapp_group_id:group.id,
              external_participant_id:phone+"@s.whatsapp.net",
              status:"removal_pending",
            }]),
            headers:{Prefer:"return=representation"},
          });
          membership = inserted[0];
        } else {
          await sb("group_memberships?id=eq." + membership.id, {
            method:"PATCH",
            body:JSON.stringify({
              status:"removal_pending",
              external_participant_id:phone+"@s.whatsapp.net",
              removed_at:null,
              updated_at:now,
            }),
            headers:{Prefer:"return=minimal"},
          });
        }
        const key = "manual-remove:" + subscription.id + ":" + group.id;
        const existing = await sb("access_operations?select=id&idempotency_key=eq." + encodeURIComponent(key) + "&limit=1");
        if (existing[0]) {
          await sb("access_operations?id=eq." + existing[0].id, {
            method:"PATCH",
            body:JSON.stringify({status:"queued",attempts:0,last_error:null,next_retry_at:null,updated_at:now}),
            headers:{Prefer:"return=minimal"},
          });
        } else {
          await sb("access_operations", {
            method:"POST",
            body:JSON.stringify([{
              member_id:memberId,
              whatsapp_group_id:group.id,
              operation_type:"remove",
              status:"queued",
              idempotency_key:key,
              attempts:0,
            }]),
            headers:{Prefer:"return=minimal"},
          });
        }
        queued++;
      }
      if (groupIds.length) {
        await sb("access_operations?member_id=eq." + memberId + "&whatsapp_group_id=in.(" + groupIds.join(",") + ")&operation_type=eq.add&status=in.(queued,retry_pending,processing)", {
          method:"PATCH",
          body:JSON.stringify({status:"cancelled",last_error:"Acesso revogado pelo Super Admin.",next_retry_at:null,updated_at:now}),
          headers:{Prefer:"return=minimal"},
        });
      }
      await writeAudit(user,"member.access_revoked_manually","subscription",subscription.id,
        {status:subscription.status,expires_at:subscription.expires_at,grace_ends_at:subscription.grace_ends_at},
        {status:"cancelled",grace_ends_at:now,removal_queued:true,groups_queued:queued},memberId);
      return json(202,{message:queued
        ? "Acesso revogado imediatamente na plataforma. A conta administradora está a remover o membro da Comunidade e dos subgrupos; o painel só marcará a remoção como concluída após confirmação do WhatsApp."
        : "Acesso revogado na plataforma. Não existem grupos activos associados a esta comunidade."});
    }
    if (path === "/admin/members" && method === "GET") return json(200,await adminMembers(q));
    if (path === "/admin/payments" && method === "GET") return json(200,await adminPayments());
    const paymentAction = path.match(/^\/admin\/payments\/([0-9a-f-]{36})\/(confirm|reject)$/i);
    if (paymentAction && method === "POST") {
      if (paymentAction[2] === "confirm") {
        const result = await confirmRenewalPayment(paymentAction[1]);
        return json(result.status,result.body);
      }
      const rows = await sb("payments?select=id,status,member_id&id=eq."+paymentAction[1]+"&limit=1");
      const payment = rows[0];
      if (!payment) return json(404,{message:"Pagamento não encontrado."});
      if (!["pending","initiated","under_review"].includes(payment.status)) return json(409,{message:"Só é possível rejeitar pagamentos pendentes."});
      const body = await request.json().catch(() => ({}));
      const reason = String(body.reason || "Pagamento não confirmado.").slice(0,500);
      await sb("payments?id=eq."+paymentAction[1],{
        method:"PATCH",
        body:JSON.stringify({status:"rejected",rejection_reason:reason,verified_at:iso(new Date()),updated_at:iso(new Date())}),
        headers:{Prefer:"return=minimal"},
      });
      await sb("audit_logs",{
        method:"POST",
        body:JSON.stringify([{member_id:payment.member_id,action:"renewal.payment_rejected",entity_type:"payment",entity_id:payment.id,new_values:{status:"rejected",reason}}]),
        headers:{Prefer:"return=minimal"},
      });
      return json(200,{message:"Pagamento rejeitado."});
    }
    if (path === "/admin/whatsapp/status" && method === "GET") {
      const rows=await sb("whatsapp_connections?select=id,name,connection_status,phone_e164,is_selected,is_admin_verified,last_connected_at,last_disconnected_at,last_error,updated_at&order=updated_at.desc&limit=20");
      const connection=rows.find((row)=>row.is_selected) || rows[0] || {};
      let live={state:"disconnected",connected:false,has_qr:false,has_pairing_code:false,last_error:connection.last_error || null,phone:connection.phone_e164 || null};
      try { live=await bridge("/status"); } catch(error) {
        live.last_error=error instanceof Error?error.message:"Serviço WhatsApp indisponível.";
      }
      return json(200,{...live,connection_id:connection.id || null,connection_name:connection.name || null,community_is_admin:connection.is_admin_verified===true,community_name:null});
    }
    if (path === "/admin/whatsapp/connections" && method === "GET") {
      const rows=await sb("whatsapp_connections?select=id,community_id,name,provider,connection_status,phone_e164,is_selected,is_admin_verified,admin_verified_at,last_connected_at,last_disconnected_at,last_error,created_at,updated_at&order=created_at.asc");
      let live=null;
      try { live=await bridge("/status"); } catch(error) { live={state:"unavailable",connected:false,last_error:error instanceof Error?error.message:"Serviço WhatsApp indisponível."}; }
      return json(200,{data:rows.map((row)=>({...row,runtime:row.is_selected?live:null}))});
    }
    if (path === "/admin/whatsapp/connections" && method === "POST") {
      const body=await request.json().catch(()=>({}));
      const communityId=String(body.community_id || "");
      const name=String(body.name || "").trim().slice(0,80);
      if(!isUuid(communityId) || name.length<3) return json(422,{message:"Indique uma comunidade válida e um nome com pelo menos 3 caracteres."});
      const [communities,roots]=await Promise.all([
        sb("communities?select=id,name,status&id=eq."+communityId+"&status=eq.active&limit=1"),
        sb("whatsapp_groups?select=id,external_group_id&community_id=eq."+communityId+"&group_type=eq.community&is_active=eq.true&sync_status=eq.synced&limit=1"),
      ]);
      if(!communities[0] || !roots[0]?.external_group_id) return json(409,{message:"A comunidade precisa de ter um grupo principal WhatsApp ativo e sincronizado."});
      try {
        const created=await sb("whatsapp_connections",{
          method:"POST",
          body:JSON.stringify([{community_id:communityId,name,provider:"baileys",connection_status:"disconnected",session_reference:randomUUID(),phone_e164:null,is_selected:false,is_admin_verified:false,admin_verified_at:null,last_error:null}]),
          headers:{Prefer:"return=representation"},
        });
        const row=created[0];
        await writeAudit(user,"whatsapp.admin_connection_profile_created","whatsapp_connection",row.id,null,{community_id:communityId,name,provider:"baileys"});
        return json(201,{data:{id:row.id,community_id:row.community_id,name:row.name,provider:row.provider,connection_status:row.connection_status,is_selected:false,is_admin_verified:false},message:"Perfil de administrador criado. Liga-o para gerar o QR Code."});
      } catch(error) {
        const message=error instanceof Error?error.message:"Não foi possível criar o perfil.";
        return json(/duplicate|unique/i.test(message)?409:500,{message:/duplicate|unique/i.test(message)?"Já existe um perfil com esse nome nesta comunidade.":message});
      }
    }
    const connectionAction=path.match(/^\/admin\/whatsapp\/connections\/([0-9a-f-]{36})\/(connect|qr|pairing-code|disconnect|verify-admin)$/i);
    if(connectionAction){
      const id=connectionAction[1], action=connectionAction[2].toLowerCase();
      if(action==="qr" && method!=="GET") return json(405,{message:"Método não permitido."});
      if(action!=="qr" && method!=="POST") return json(405,{message:"Método não permitido."});
      if(action==="pairing-code"){
        const body=await request.json().catch(()=>({}));
        const phone=digits(body.phone || body.phoneNumber);
        if(!/^\d{8,15}$/.test(phone)) return json(422,{message:"Indica um número com indicativo internacional válido."});
        return json(200,await bridge("/connections/"+id+"/pairing-code","POST",{phoneNumber:phone}));
      }
      return json(200,await bridge("/connections/"+id+"/"+action,action==="qr"?"GET":"POST"));
    }
    if (path === "/admin/whatsapp/groups" && method === "GET") {
      const [groups,memberships,members]=await Promise.all([
        sb("whatsapp_groups?select=id,name,description,external_group_id,group_type,sync_status,is_active,community_id,image_url,linked_parent_id,whatsapp_participants_count,whatsapp_participants_synced_at,admin_is_participant,admin_is_group_admin,metadata_sync_status,metadata_sync_error&order=name.asc"),
        sb("group_memberships?select=member_id,whatsapp_group_id,status,external_participant_id"),
        sb("members?select=id,full_name,phone_e164,phone,email"),
      ]);
      return json(200,{data:groups.map((g)=>({
        ...g,
        participants:memberships.filter((m)=>m.whatsapp_group_id===g.id && m.status==="joined").map((m)=>{
          const person=members.find((p)=>p.id===m.member_id);
          return person ? {id:person.id,name:person.full_name,phone:person.phone_e164 || person.phone,email:person.email,status:"joined"} : null;
        }).filter(Boolean),
        registered_members_count:memberships.filter((m)=>m.whatsapp_group_id===g.id && m.status==="joined").length,
        participants_count:Number.isInteger(g.whatsapp_participants_count)?g.whatsapp_participants_count:memberships.filter((m)=>m.whatsapp_group_id===g.id && m.status==="joined").length,
        participants_count_source:Number.isInteger(g.whatsapp_participants_count)?"whatsapp_live":"registered_memberships",
      })),community_participants:[],community_participants_available:false,community_participants_error:null,community_participants_checked_at:null});
    }
    if(path==="/admin/whatsapp/external-participants" && method==="GET") return json(200,await adminListExternalParticipants(q));
    if(path==="/admin/whatsapp/participants/import" && method==="POST"){
      const body=await request.json().catch(()=>({}));
      const result=await adminImportExternalParticipants(body,user);
      return json(result.status,result.body);
    }
    const externalProtection=path.match(/^\/admin\/whatsapp\/external-participants\/([0-9a-f-]{36})\/protection$/i);
    if(externalProtection && method==="PATCH"){
      const body=await request.json().catch(()=>({}));
      if(typeof body.is_protected!=="boolean") return json(422,{message:"Indique se o participante deve ficar protegido."});
      const rows=await sb("whatsapp_external_participants?select=id,is_protected,phone_e164&id=eq."+externalProtection[1]+"&limit=1");
      const current=rows[0];
      if(!current) return json(404,{message:"Participante externo não encontrado."});
      await sb("whatsapp_external_participants?id=eq."+current.id,{method:"PATCH",body:JSON.stringify({is_protected:body.is_protected,updated_at:iso(new Date())}),headers:{Prefer:"return=minimal"}});
      await writeAudit(user,body.is_protected?"whatsapp.external_participant_protected":"whatsapp.external_participant_unprotected","whatsapp_external_participant",current.id,{is_protected:current.is_protected},{is_protected:body.is_protected,phone:current.phone_e164});
      return json(200,{message:body.is_protected?"Participante protegido.":"Proteção removida."});
    }
    const manualConfirm=path.match(/^\/admin\/members\/([0-9a-f-]{36})\/confirm-whatsapp-entry$/i);
    if(manualConfirm && method==="POST"){
      const body=await request.json().catch(()=>({}));
      const result=await adminConfirmWhatsAppMembership(manualConfirm[1],body,user);
      return json(result.status,result.body);
    }
    if(path==="/admin/whatsapp/communities" && method==="GET"){
      const selected=await sb("whatsapp_connections?select=id,community_id,connection_status,is_selected,is_admin_verified&is_selected=eq.true&limit=1");
      const connection=selected[0];
      if(!connection)return json(409,{message:"Seleciona primeiro um número administrador na aba Integração WhatsApp."});
      if(connection.connection_status!=="connected" || !connection.is_admin_verified)return json(403,{message:"O número selecionado precisa estar ligado e validado como administrador antes de consultar as comunidades."});
      const live=await bridge("/status");
      if(live?.connected!==true)return json(409,{message:"A sessão do número selecionado não está ligada no WhatsApp."});
      return json(200,await bridge("/communities?refresh_images=true"));
    }
    if(path==="/admin/whatsapp/sync" && method==="POST"){
      const body=await request.json().catch(()=>({}));
      const communityId=String(body.community_id||"");
      const whatsappCommunityId=String(body.whatsapp_community_id||"");
      if(!isUuid(communityId)||!whatsappCommunityId.endsWith("@g.us"))return json(422,{message:"Escolhe uma comunidade da plataforma e a Comunidade WhatsApp correspondente."});
      const [selected,platformRows]=await Promise.all([
        sb("whatsapp_connections?select=id,community_id,connection_status,is_selected,is_admin_verified&is_selected=eq.true&limit=1"),
        sb("communities?select=id,name,status,whatsapp_community_id,image_url&id=eq."+communityId+"&status=eq.active&limit=1"),
      ]);
      const connection=selected[0],platform=platformRows[0];
      if(!connection||!platform)return json(409,{message:"A comunidade ativa ou o perfil administrador selecionado não foi encontrado."});
      if(connection.community_id!==communityId)return json(409,{message:"O número administrador selecionado está associado a outra comunidade da plataforma."});
      if(connection.connection_status!=="connected"||!connection.is_admin_verified)return json(403,{message:"Liga e valida o número selecionado como administrador antes de sincronizar."});
      const live=await bridge("/status");
      if(live?.connected!==true)return json(409,{message:"A sessão do número selecionado não está ligada no WhatsApp."});
      const discovery=await bridge("/communities?refresh_images=true");
      const found=(discovery?.communities||[]).find(item=>String(item.id)===whatsappCommunityId);
      if(!found)return json(404,{message:"A Comunidade WhatsApp escolhida não foi encontrada na sessão do administrador selecionado. Atualiza a lista e tenta novamente."});
      if(found.isAdmin!==true)return json(403,{message:"O WhatsApp não confirmou permissões de administrador para esta comunidade. Nenhum grupo foi alterado."});
      const now=iso(new Date());
      const existingRows=await sb("whatsapp_groups?select=id,name,description,external_group_id,group_type,community_id,is_active,sync_status,whatsapp_connection_id,image_url,linked_parent_id&community_id=eq."+communityId+"&group_type=eq.subgroup&sync_status=neq.removed");
      const candidates=new Map();
      for(const item of (Array.isArray(found.subgroups)?found.subgroups:[])){
        const id=String(item.id||"");
        if(id.endsWith("@g.us"))candidates.set(id,{...item,linked_parent_id:whatsappCommunityId,_discoveredInCommunity:true});
      }
      // The WhatsApp participating-groups snapshot can be briefly incomplete
      // after a member is added to a subgroup. Reconcile known JIDs as well,
      // using live group metadata rather than trusting the old cached list.
      for(const row of existingRows){
        if(row.external_group_id && !candidates.has(row.external_group_id)){
          candidates.set(row.external_group_id,{id:row.external_group_id,subject:row.name,description:row.description,linked_parent_id:row.linked_parent_id,_discoveredInCommunity:false});
        }
      }
      const existingByJid=new Map(existingRows.map(row=>[row.external_group_id,row]));
      const syncItem=async(item,groupType,parentId)=>{
        const externalId=String(item.id||"");
        if(!externalId.endsWith("@g.us"))return {synced:false,member:false};
        const existing=existingByJid.get(externalId)||null;
        let diagnostic;
        try{
          diagnostic=await bridge("/groups/"+encodeURIComponent(externalId)+"/diagnostics");
        }catch(error){
          if(existing)await sb("whatsapp_groups?id=eq."+existing.id,{method:"PATCH",body:JSON.stringify({metadata_sync_status:"failed",metadata_sync_error:String(error?.message||"Falha ao consultar metadados reais do WhatsApp.").slice(0,300),updated_at:now}),headers:{Prefer:"return=minimal"}});
          return {synced:false,member:false,error:String(error?.message||error)};
        }
        const liveParent=String(diagnostic.linkedParentId||"");
        const expectedParent=String(parentId||"");
        if(groupType==="subgroup" && liveParent && liveParent!==expectedParent){
          const error="O JID devolveu outro linkedParent; a associação foi preservada sem alteração.";
          if(existing)await sb("whatsapp_groups?id=eq."+existing.id,{method:"PATCH",body:JSON.stringify({metadata_sync_status:"failed",metadata_sync_error:error,updated_at:now}),headers:{Prefer:"return=minimal"}});
          return {synced:false,member:false,error};
        }
        if(groupType==="subgroup" && !liveParent && item._discoveredInCommunity!==true){
          const error="WhatsApp não confirmou ao vivo que este grupo continua ligado à Comunidade principal.";
          if(existing)await sb("whatsapp_groups?id=eq."+existing.id,{method:"PATCH",body:JSON.stringify({metadata_sync_status:"failed",metadata_sync_error:error,updated_at:now}),headers:{Prefer:"return=minimal"}});
          return {synced:false,member:false,error};
        }
        const isParticipant=diagnostic.connectedAccountIsParticipant===true;
        const patch={
          whatsapp_connection_id:connection.id,
          community_id:communityId,
          external_group_id:externalId,
          name:String(diagnostic.subject||item.subject||existing?.name||"Grupo WhatsApp").slice(0,160),
          description:diagnostic.description?String(diagnostic.description).slice(0,4000):null,
          group_type:groupType,
          linked_parent_id:groupType==="community"?null:(liveParent||expectedParent),
          sync_status:existing?.sync_status==="removed"?"removed":"synced",
          whatsapp_participants_count:Number.isInteger(diagnostic.participantCount)?diagnostic.participantCount:null,
          whatsapp_participants_synced_at:now,
          admin_is_participant:isParticipant,
          admin_is_group_admin:diagnostic.connectedAccountIsAdmin===true,
          metadata_sync_status:isParticipant?"verified":"not_member",
          metadata_sync_error:null,
          // A successful picture lookup returning null means the old cached URL
          // is stale/broken; clear it so the panel shows its placeholder.
          image_url:typeof diagnostic.profile_picture_url==="string"&&diagnostic.profile_picture_url?diagnostic.profile_picture_url:null,
          updated_at:now,
        };
        if(existing){
          await sb("whatsapp_groups?id=eq."+existing.id,{method:"PATCH",body:JSON.stringify(patch),headers:{Prefer:"return=minimal"}});
        }else{
          await sb("whatsapp_groups",{method:"POST",body:JSON.stringify([{...patch,is_active:groupType==="community",invite_link:null}]),headers:{Prefer:"return=minimal"}});
        }
        return {synced:true,member:isParticipant,participantCount:patch.whatsapp_participants_count};
      };
      const rootResult=await syncItem(found,"community",null);
      let subgroupSynced=0,subgroupMemberVerified=0,subgroupNotMember=0,subgroupFailed=0,participantCountsRefreshed=0;
      for(const item of candidates.values()){
        const result=await syncItem(item,"subgroup",whatsappCommunityId);
        if(result.synced){
          subgroupSynced++;
          if(result.member)subgroupMemberVerified++;else subgroupNotMember++;
          if(Number.isInteger(result.participantCount))participantCountsRefreshed++;
        }else subgroupFailed++;
      }
      const communityPatch={whatsapp_community_id:whatsappCommunityId,updated_at:now};
      if(rootResult.synced){
        const rootRows=await sb("whatsapp_groups?select=image_url&external_group_id=eq."+encodeURIComponent(whatsappCommunityId)+"&community_id=eq."+communityId+"&limit=1");
        if(rootRows[0])communityPatch.image_url=rootRows[0].image_url||null;
      }
      await sb("communities?id=eq."+communityId,{method:"PATCH",body:JSON.stringify(communityPatch),headers:{Prefer:"return=minimal"}});
      const groupsSeen=(rootResult.synced?1:0)+subgroupSynced;
      await writeAudit(user,"whatsapp.community_resynced", "community",communityId,
        {whatsapp_community_id:platform.whatsapp_community_id},
        {whatsapp_community_id:whatsappCommunityId,connection_id:connection.id,groups_seen:groupsSeen,subgroups_seen:candidates.size,subgroups_verified:subgroupMemberVerified,subgroups_not_member:subgroupNotMember,subgroups_failed:subgroupFailed,participant_counts_refreshed:participantCountsRefreshed,images_refresh_attempted:true,images_refreshed:rootResult.synced&&subgroupFailed===0});
      return json(200,{
        groups_imported:groupsSeen,
        subgroups_imported:subgroupSynced,
        subgroups_verified:subgroupMemberVerified,
        subgroups_not_member:subgroupNotMember,
        subgroups_failed:subgroupFailed,
        participant_counts_refreshed:participantCountsRefreshed,
        contacts_imported:0,
        participants_skipped:0,
        images_refresh_attempted:true,
        images_refreshed:rootResult.synced&&subgroupFailed===0,
        community_name:found.subject,
        connection_id:connection.id,
        message:"Reconciliação concluída: "+subgroupSynced+" subgrupos consultados; "+subgroupMemberVerified+" com o administrador confirmado; "+subgroupNotMember+" sem o administrador na lista; "+subgroupFailed+" com consulta falhada. Contagens e imagens foram atualizadas quando o WhatsApp respondeu. Membros e inscrições preservados."
      });
    }
    if(path==="/admin/whatsapp/connect" || path==="/admin/whatsapp/qr" || path==="/admin/whatsapp/pairing-code" || path==="/admin/whatsapp/disconnect"){
      return json(423,{message:"Utiliza a gestão de perfis na aba Integração WhatsApp."});
    }
    const groupRestore = path.match(/^\/admin\/whatsapp\/groups\/([0-9a-f-]{36})\/restore$/i);
    if (groupRestore && method === "POST") {
      const result = await adminRestoreWhatsAppGroup(groupRestore[1], user);
      return json(result.status, result.body);
    }
    const groupAction = path.match(/^\/admin\/whatsapp\/groups\/([0-9a-f-]{36})$/i);
    if (groupAction && method === "DELETE") {
      const result = await adminRemoveWhatsAppGroup(groupAction[1], user);
      return json(result.status, result.body);
    }
    const groupSettings = path.match(/^\/admin\/whatsapp\/groups\/([0-9a-f-]{36})\/settings$/i);
    if (groupSettings && method === "PATCH") {
      const body = await request.json().catch(() => ({}));
      const result = await adminUpdateGroup(groupSettings[1], body, user);
      return json(result.status, result.body);
    }
    if (path.startsWith("/admin/whatsapp/groups/") && path.endsWith("/type") && method === "PATCH") {
      const groupId = path.slice("/admin/whatsapp/groups/".length, -"/type".length);
      const body = await request.json().catch(() => ({}));
      const result = await adminUpdateGroup(groupId, { group_type: body.group_type }, user);
      return json(result.status, result.body);
    }
    if (path === "/public/registrations" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const phone = digits(body.whatsapp);
      const rawSubgroupIds = Array.isArray(body.subgroup_ids) ? body.subgroup_ids : [body.subgroup_id];
      const subgroupIds = [...new Set(rawSubgroupIds.filter(isUuid))];
      if (!body.full_name || String(body.full_name).trim().length < 3 || !/^\d{8,15}$/.test(phone) || !isUuid(body.community_id) || rawSubgroupIds.length === 0 || subgroupIds.length === 0 || subgroupIds.length > 20 || rawSubgroupIds.some((id)=>!isUuid(id))) {
        return json(422,{message:"Dados da inscrição inválidos. Escolha pelo menos um subgrupo."});
      }
      const [community,subgroups,mainGroups,plans] = await Promise.all([
        sb("communities?select=id,status&id=eq."+body.community_id+"&status=eq.active"),
        sb("whatsapp_groups?select=id,name,community_id,external_group_id,group_type,is_active,image_url&id=in.("+subgroupIds.join(",")+")&is_active=eq.true&group_type=eq.subgroup"),
        sb("whatsapp_groups?select=id,name,external_group_id,group_type,is_active,image_url&community_id=eq."+body.community_id+"&is_active=eq.true&group_type=eq.community"),
        sb("plans?select=id,initial_price,renewal_price,duration_days,grace_days&community_id=eq."+body.community_id+"&is_active=eq.true&limit=1"),
      ]);
      if (!community.length || subgroups.length !== subgroupIds.length || subgroups.some((g)=>g.community_id !== body.community_id || !g.external_group_id) || !plans.length) return json(422,{message:"Comunidade, subgrupos ou plano indisponíveis. Todos os grupos escolhidos precisam estar sincronizados."});
      if (mainGroups.length !== 1 || !mainGroups[0].external_group_id) return json(409,{message:"Esta comunidade ainda não tem uma Comunidade WhatsApp associada e ativa. Contacte a equipa Encontre +."});
      const now = new Date();
      const plan = plans[0];
      if (Number(plan.initial_price) !== 0) return json(409,{message:"O plano ainda não está configurado para adesão gratuita."});
      const memberRows = await sb("members?on_conflict=phone_e164", {
        method:"POST",
        body:JSON.stringify([{full_name:String(body.full_name).trim(),phone,phone_e164:phone,email:body.email || null,province:body.province || null,city:body.city || null,country:"Angola",registration_source:"web",terms_accepted_at:iso(now),privacy_consent_at:iso(now)}]),
        headers:{Prefer:"resolution=merge-duplicates,return=representation"},
      });
      const member = memberRows[0];
      const interestSlugs = Array.isArray(body.interests) ? [...new Set(body.interests.map((v)=>String(v).trim()).filter(Boolean))] : [];
      if (interestSlugs.length) {
        const foundInterests = await sb("interests?select=id,slug&is_active=eq.true&slug=in.("+interestSlugs.map(encodeURIComponent).join(",")+")");
        if (foundInterests.length) {
          await sb("member_interests?on_conflict=member_id,interest_id",{
            method:"POST",
            body:JSON.stringify(foundInterests.map((interest)=>({member_id:member.id,interest_id:interest.id}))),
            headers:{Prefer:"resolution=ignore-duplicates,return=minimal"},
          });
        }
      }
      const previousSubs = await sb("subscriptions?select=id,status,expires_at,grace_ends_at&member_id=eq."+member.id+"&community_id=eq."+body.community_id+"&order=created_at.desc&limit=1");
      let subscriptionId = previousSubs[0]?.id;
      if (previousSubs[0] && (["expired","cancelled","suspended","grace_period"].includes(previousSubs[0].status) || (previousSubs[0].expires_at && new Date(previousSubs[0].expires_at).getTime() <= now.getTime() + 3 * 86400000))) {
        if (Number(plan.renewal_price) !== 1000) return json(409,{message:"O plano de renovação não está configurado para 1.000 Kz."});
        if (!KURSINHA_PRODUCT_ID || !KURSINHA_CHECKOUT_URL) return json(503,{message:"O pagamento Kursinha ainda não está configurado."});
        const renewals = await sb("payments?select=id,status,payment_reference,amount,metadata,provider&subscription_id=eq."+subscriptionId+"&payment_type=eq.renewal&provider=eq.kursinha&order=created_at.desc&limit=50");
        const pendingRenewal = renewals.find((p)=>["initiated","pending","under_review"].includes(p.status));
        if (pendingRenewal) return json(200,{reference:subscriptionId,status:"pending_payment",payment:{reference:pendingRenewal.payment_reference,amount_kz:Number(pendingRenewal.amount),status:"pending",instructions:[],checkout_url:pendingRenewal.metadata?.checkout_url || KURSINHA_CHECKOUT_URL,proof_upload_enabled:false,proof_submitted_at:null}});
        const cycleKey = String(previousSubs[0]?.expires_at || "initial").replace(/[^0-9]/g,"");
        const referenceCode = "EN-R-" + crypto.randomUUID().slice(0,8).toUpperCase();
        const createdPayment = await sb("payments",{
          method:"POST",
          body:JSON.stringify([{member_id:member.id,subscription_id:subscriptionId,amount:1000,currency:"AOA",payment_type:"renewal",provider:"kursinha",status:"pending",payment_reference:referenceCode,idempotency_key:"renewal:"+subscriptionId+":"+cycleKey+":"+String(renewals.length+1),metadata:{product_id:KURSINHA_PRODUCT_ID,checkout_url:KURSINHA_CHECKOUT_URL}}]),
          headers:{Prefer:"return=representation"},
        });
        return json(201,{reference:subscriptionId,status:"pending_payment",payment:{reference:createdPayment[0].payment_reference,amount_kz:Number(createdPayment[0].amount),status:"pending",instructions:[],checkout_url:KURSINHA_CHECKOUT_URL,proof_upload_enabled:false,proof_submitted_at:null}});
      }
      if (!subscriptionId) {
        const createdSubscription = await sb("subscriptions",{method:"POST",body:JSON.stringify([{member_id:member.id,community_id:body.community_id,plan_id:plan.id,status:"pending",starts_at:null,expires_at:null,grace_ends_at:null,activated_at:null,whatsapp_activated_at:null}]),headers:{Prefer:"return=representation"}});
        subscriptionId = createdSubscription[0].id;
      }
      const targets = [
        {group:mainGroups[0],kind:"community"},
        ...subgroups.map((group)=>({group,kind:"subgroup"})),
      ];
      const accessResults = [];
      // The public registration endpoint never opens, reads or distributes a
      // WhatsApp invite. It only records authorised memberships as pending.
      // The scheduled registration-access worker adds each participant through
      // the linked administrator account and confirms them against WhatsApp.
      for (const target of targets) {
        const found = await sb("group_memberships?select=id,status,external_participant_id&member_id=eq."+member.id+"&whatsapp_group_id=eq."+target.group.id+"&limit=1");
        let membership = found[0];
        if (!membership) {
          const inserted = await sb("group_memberships", {
            method:"POST",
            body:JSON.stringify([{
              member_id:member.id,
              whatsapp_group_id:target.group.id,
              external_participant_id:phone+"@s.whatsapp.net",
              status:"pending_invitation",
            }]),
            headers:{Prefer:"return=representation"},
          });
          membership = inserted[0];
        } else if (membership.status !== "joined") {
          await sb("group_memberships?id=eq."+membership.id, {
            method:"PATCH",
            body:JSON.stringify({
              status:"pending_invitation",
              external_participant_id:phone+"@s.whatsapp.net",
              removed_at:null,
              updated_at:iso(now),
            }),
            headers:{Prefer:"return=minimal"},
          });
          membership.status = "pending_invitation";
        }
        // The database trigger queues the Community; the signed join RPC queues selected subgroups after confirmation.
        accessResults.push({
          id:target.group.id,
          name:target.group.name,
          kind:target.kind,
          status:membership.status === "joined" ? "joined" : "pending_invitation",
        });
      }
      // The database trigger enqueues the main Community. After its real
      // WhatsApp join event, the signed confirmation RPC queues selected subgroups.
      // The Railway worker executes one operation at a time and parks it awaiting confirmation.
      const communityAccess = accessResults.find((item)=>item.kind==="community");
      const subgroupAccess = accessResults.filter((item)=>item.kind==="subgroup");
      const accessState = {
        community: communityAccess?.status || "pending_invitation",
        subgroups: subgroupAccess,
        community_invite_url: null,
        subgroup_invite_url: null,
        subgroup_invite_urls: [],
      };
      await writeAudit(null,"registration.created","registration",subscriptionId,null,{member_id:member.id,community_id:body.community_id,subgroup_ids:subgroupIds,access:accessState},member.id);
      return json(201,{reference:subscriptionId,status:"approved",payment:{reference:subscriptionId,amount_kz:0,status:"confirmed",instructions:[],checkout_url:null,proof_upload_enabled:false,proof_submitted_at:null},access:accessState});
    }
    if (path.startsWith("/public/registrations/") && path.endsWith("/renewal") && method === "POST") {
      const reference = path.slice("/public/registrations/".length).replace(/\/renewal$/, "");
      const body = await request.json().catch(() => ({}));
      const phone = digits(body.whatsapp);
      if (!isUuid(reference) || !/^\d{8,15}$/.test(phone)) return json(404,{message:"Inscrição não encontrada."});
      const subs = await sb("subscriptions?select=id,member_id,community_id,plan_id,expires_at,status&id=eq."+reference+"&limit=1");
      const sub = subs[0];
      if (!sub) return json(404,{message:"Inscrição não encontrada."});
      const members = await sb("members?select=id,full_name,phone_e164,phone&id=eq."+sub.member_id+"&limit=1");
      const member = members[0];
      if (!member || digits(member.phone_e164 || member.phone) !== phone) return json(404,{message:"Inscrição não encontrada."});
      const plans = await sb("plans?select=renewal_price,duration_days,grace_days&id=eq."+sub.plan_id+"&limit=1");
      const plan = plans[0];
      if (!plan || Number(plan.renewal_price) !== 1000) return json(409,{message:"O preço de renovação não está configurado para 1.000 Kz."});
      const expiresAt = sub.expires_at ? new Date(sub.expires_at).getTime() : 0;
      if (!["expired","grace_period"].includes(sub.status) && expiresAt > Date.now() + 3 * 86400000) return json(409,{message:"A renovação estará disponível nos últimos 3 dias do acesso."});
      if (!KURSINHA_PRODUCT_ID || !KURSINHA_CHECKOUT_URL) return json(503,{message:"O pagamento Kursinha ainda não está configurado."});
      const renewals = await sb("payments?select=id,payment_reference,amount,status,metadata&subscription_id=eq."+sub.id+"&provider=eq.kursinha&payment_type=eq.renewal&order=created_at.desc&limit=50");
      const pending = renewals.find((p)=>["pending","under_review","initiated"].includes(p.status));
      if (pending) return json(200,{reference:sub.id,status:"pending",payment:{reference:pending.payment_reference,amount_kz:Number(pending.amount),status:"pending",instructions:[],checkout_url:pending.metadata?.checkout_url || KURSINHA_CHECKOUT_URL,proof_upload_enabled:false,proof_submitted_at:null}});
      const cycleKey = String(sub.expires_at || "initial").replace(/[^0-9]/g,"");
      const referenceCode = "EN-R-" + crypto.randomUUID().slice(0,8).toUpperCase();
      const idempotencyKey = "renewal:" + sub.id + ":" + cycleKey + ":" + String(renewals.length+1);
      const created = await sb("payments",{
        method:"POST",
        body:JSON.stringify([{
          member_id:sub.member_id,subscription_id:sub.id,amount:1000,currency:"AOA",payment_type:"renewal",
          provider:"kursinha",status:"pending",payment_reference:referenceCode,idempotency_key:idempotencyKey,
          metadata:{product_id:KURSINHA_PRODUCT_ID,checkout_url:KURSINHA_CHECKOUT_URL},
        }]),
        headers:{Prefer:"return=representation"},
      });
      return json(201,{reference:sub.id,status:"pending",payment:{reference:created[0].payment_reference,amount_kz:Number(created[0].amount),status:"pending",instructions:[],checkout_url:KURSINHA_CHECKOUT_URL,proof_upload_enabled:false,proof_submitted_at:null}});
    }
    if (path.startsWith("/public/registrations/") && method === "GET") {
      const reference = path.slice("/public/registrations/".length);
      const phone = digits(q.whatsapp);
      if (!isUuid(reference) || !/^\d{8,15}$/.test(phone)) return json(404,{message:"Inscrição não encontrada."});
      const subs = await sb("subscriptions?select=id,member_id,community_id,status,expires_at,created_at&id=eq."+reference+"&limit=1");
      const sub = subs[0];
      if (!sub) return json(404,{message:"Inscrição não encontrada."});
      const [members,communities,groups,memberships,payments] = await Promise.all([
        sb("members?select=id,full_name,phone_e164,phone,created_at&id=eq."+sub.member_id+"&limit=1"),
        sb("communities?select=id,name,slug&id=eq."+sub.community_id+"&limit=1"),
        sb("whatsapp_groups?select=id,name,group_type,external_group_id&community_id=eq."+sub.community_id+"&is_active=eq.true"),
        sb("group_memberships?select=whatsapp_group_id,status,joined_at,removed_at&member_id=eq."+sub.member_id+"&order=created_at.desc"),
        sb("payments?select=payment_reference,amount,status,created_at,paid_at,payment_type,provider,metadata&subscription_id=eq."+sub.id+"&order=created_at.desc&limit=1"),
      ]);
      const member = members[0], community = communities[0];
      if (!member || digits(member.phone_e164 || member.phone) !== phone || !community) return json(404,{message:"Inscrição não encontrada."});
      const selectedSubgroups = memberships
        .filter((m)=>groups.some((g)=>g.id===m.whatsapp_group_id && g.group_type==="subgroup"))
        .map((m)=>groups.find((g)=>g.id===m.whatsapp_group_id))
        .filter(Boolean);
      const mainGroup = groups.find((g)=>g.group_type==="community") || null;
      const communityMembership = mainGroup ? memberships.find((m)=>m.whatsapp_group_id===mainGroup.id) : null;
      const communityJoined = communityMembership?.status === "joined";
      const communityFailed = communityMembership?.status === "failed";
      const communityManualPending = !communityJoined && communityMembership?.status === "pending_invitation";
      const communityError = communityManualPending
        ? "A sua inscrição está registada. Um administrador irá adicioná-lo manualmente à Comunidade e confirmar a entrada. Não precisa de preencher outra inscrição nem de procurar um link de convite."
        : communityFailed ? "A equipa Encontre+ precisa de rever manualmente esta entrada." : null;
      const communityInviteUrl = null;
      const subgroupInviteUrls = [];
      const subgroupAccessReady = selectedSubgroups.length > 0 && selectedSubgroups.every((g)=>memberships.some((m)=>m.whatsapp_group_id===g.id && m.status==="joined"));
      const subgroupInvite = null;
      const subgroup = selectedSubgroups[0] || null;
      const latestPayment = payments[0];
      const payment = latestPayment ? {
        reference:latestPayment.payment_reference,amount_kz:Number(latestPayment.amount),
        status:latestPayment.status==="paid"?"confirmed":latestPayment.status==="rejected"?"rejected":latestPayment.status==="cancelled"?"cancelled":"pending",
        instructions:[],checkout_url:latestPayment.metadata?.checkout_url || null,proof_upload_enabled:false,proof_submitted_at:null,
      } : {reference:sub.id,amount_kz:0,status:"confirmed",instructions:[],checkout_url:null,proof_upload_enabled:false,proof_submitted_at:null};
      const isRenewalPayment = latestPayment?.payment_type === "renewal";
      const registrationStatus = latestPayment && !isRenewalPayment && ["pending","initiated","under_review"].includes(latestPayment.status) ? "pending_payment" : latestPayment?.status === "cancelled" && !isRenewalPayment ? "cancelled" : "approved";
      return json(200,{
        reference:sub.id,status:registrationStatus,full_name:member.full_name,created_at:sub.created_at,
        community:{name:community.name,slug:community.slug},
        subgroup:{name:subgroup?.name || "Subgrupo",slug:subgroup?.id || ""},
        subgroups:selectedSubgroups.map((g)=>({name:g.name,slug:g.id})),
        payment,
        subscription:{status:sub.status,due_at:sub.expires_at},
        access:{
          community:communityJoined ? "active" : communityManualPending ? "awaiting_manual_confirmation" : communityFailed ? "failed" : "pending",
          community_joined_at:communityMembership?.joined_at || null,
          community_retry_at:null,
          community_error:communityError,
          subgroup:subgroupAccessReady ? "active" : "pending",
          community_invite_url:communityInviteUrl,
          subgroup_invite_url:null,
          subgroup_invite_urls:[],
          groups:selectedSubgroups.map((g)=>{
            const membership=memberships.find((m)=>m.whatsapp_group_id===g.id);
            return {id:g.id,name:g.name,status:membership?.status || "pending_invitation",joined_at:membership?.joined_at || null,removed_at:membership?.removed_at || null};
          }),
        },
        rejection_reason:null,
      });
    }
    return json(404,{message:"Endpoint não encontrado."});
  } catch (error) {
    const status = error.statusCode || 500;
    return json(status,{message:error.message || "Erro interno.",code:"integration_error"});
  }
};
