import { baileysRequest } from "../lib/baileys.mjs";
const SUPABASE_URL = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

async function db(path, init = {}) {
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
  if (!response.ok) throw new Error(data?.message || data?.details || `Supabase returned ${response.status}`);
  return data;
}

async function bridge(path, body) {
  return baileysRequest(path, { method: body ? "POST" : "GET", body });
}

const iso = (date) => date.toISOString();

export default async () => {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return Response.json({ ok: false, error: "supabase_not_configured" }, { status: 500 });
  }
  const now = new Date();
  const nowIso = iso(now);
  const operations = await db("access_operations?select=id,member_id,whatsapp_group_id,idempotency_key,status,attempts,next_retry_at,updated_at&operation_type=eq.remove&status=in.(queued,retry_pending,processing)&or=(idempotency_key.like.manual-remove%,idempotency_key.like.expiry-remove%)&order=created_at.asc&limit=100");
  const due = operations.filter((operation) =>
    (!operation.next_retry_at || new Date(operation.next_retry_at).getTime() <= now.getTime()) &&
    (operation.status !== "processing" || !operation.updated_at || now.getTime() - new Date(operation.updated_at).getTime() >= 10 * 60 * 1000)
  ).slice(0, 1);
  if (!due.length) return Response.json({ ok: true, succeeded: 0, pending: 0 });

  let connected = false;
  try { connected = (await bridge("/status")).connected === true; } catch {}
  let succeeded = 0;
  let pending = 0;

  for (const operation of due) {
    const [groups, memberships, members] = await Promise.all([
      db("whatsapp_groups?select=id,community_id,external_group_id,group_type&id=eq." + operation.whatsapp_group_id + "&limit=1"),
      db("group_memberships?select=id,status,external_participant_id&member_id=eq." + operation.member_id + "&whatsapp_group_id=eq." + operation.whatsapp_group_id + "&limit=1"),
      db("members?select=phone_e164,phone&id=eq." + operation.member_id + "&limit=1"),
    ]);
    const group = groups[0];
    const membership = memberships[0];
    const phone = String(members[0]?.phone_e164 || members[0]?.phone || "").replace(/\D/g, "");
    const attempt = Number(operation.attempts || 0) + 1;

    // Guard against the SQL expiry-enqueue bug: expiry removals must respect
    // the configured grace period even if grace_ends_at was overwritten.
    if (String(operation.idempotency_key || "").startsWith("expiry-remove:")) {
      const subscriptions = group?.community_id
        ? await db("subscriptions?select=id,status,plan_id,expires_at,grace_ends_at&member_id=eq." + operation.member_id + "&community_id=eq." + group.community_id + "&order=created_at.desc&limit=1")
        : [];
      const subscription = subscriptions[0];
      const plans = subscription?.plan_id
        ? await db("plans?select=grace_days&id=eq." + subscription.plan_id + "&limit=1")
        : [];
      const expiresAt = subscription?.expires_at ? new Date(subscription.expires_at).getTime() : Number.NaN;
      const configuredGraceDays = Math.max(0, Number(plans[0]?.grace_days || 0));
      const calculatedGraceEnd = Number.isFinite(expiresAt) ? expiresAt + configuredGraceDays * 86400000 : Number.NaN;
      const storedGraceEnd = subscription?.grace_ends_at ? new Date(subscription.grace_ends_at).getTime() : Number.NaN;
      const effectiveGraceEnd = Math.max(Number.isFinite(calculatedGraceEnd) ? calculatedGraceEnd : Number.NEGATIVE_INFINITY, Number.isFinite(storedGraceEnd) ? storedGraceEnd : Number.NEGATIVE_INFINITY);
      const immediatelyRevoked = subscription && ["cancelled", "suspended"].includes(subscription.status);
      const hasTimedSubscription = Boolean(subscription)
        && ["active", "grace_period", "expired"].includes(subscription.status)
        && Number.isFinite(effectiveGraceEnd);

      if (!immediatelyRevoked && !hasTimedSubscription) {
        await db("access_operations?id=eq." + operation.id, {
          method: "PATCH",
          body: JSON.stringify({
            status: "cancelled",
            next_retry_at: null,
            last_error: !subscription
              ? "Remoção de expiração cancelada: não existe subscrição actual para validar o prazo."
              : "Remoção de expiração cancelada: estado ou datas da subscrição não permitem validar a expiração.",
            updated_at: nowIso,
          }),
          headers: { Prefer: "return=minimal" },
        });
        if (membership?.status === "removal_pending") {
          await db("group_memberships?id=eq." + membership.id, {
            method: "PATCH",
            body: JSON.stringify({ status: "joined", updated_at: nowIso }),
            headers: { Prefer: "return=minimal" },
          });
        }
        continue;
      }

      if (!immediatelyRevoked && effectiveGraceEnd > now.getTime()) {
        await db("access_operations?id=eq." + operation.id, {
          method: "PATCH",
          body: JSON.stringify({
            status: "retry_pending",
            next_retry_at: new Date(effectiveGraceEnd).toISOString(),
            last_error: "A remoção foi adiada até ao fim da tolerância configurada no plano.",
            updated_at: nowIso,
          }),
          headers: { Prefer: "return=minimal" },
        });
        if (membership?.status === "removal_pending") {
          await db("group_memberships?id=eq." + membership.id, {
            method: "PATCH",
            body: JSON.stringify({ status: "joined", updated_at: nowIso }),
            headers: { Prefer: "return=minimal" },
          });
        }
        await db("audit_logs", {
          method: "POST",
          body: JSON.stringify([{
            member_id: operation.member_id,
            action: "whatsapp.expiry_removal_delayed_by_grace_guard",
            entity_type: "access_operation",
            entity_id: operation.id,
            new_values: { operation_status: "retry_pending", next_retry_at: new Date(effectiveGraceEnd).toISOString(), subscription_status: subscription.status },
          }]),
          headers: { Prefer: "return=minimal" },
        });
        continue;
      }
    }

    if (!group || !membership) {
      await db("access_operations?id=eq." + operation.id, {
        method: "PATCH",
        body: JSON.stringify({ status: "failed", last_error: "O grupo ou a associação do membro já não existe.", next_retry_at: null, updated_at: nowIso }),
        headers: { Prefer: "return=minimal" },
      });
      pending++;
      continue;
    }

    // Do not revoke a member while a renewal payment is initiated, pending,
    // or under review. There is no authoritative checkout-expiry field in the
    // current provider contract, so keep the operation pending instead of
    // inventing a payment TTL.
    const currentSubscriptions = group?.community_id
      ? await db("subscriptions?select=id,status&member_id=eq." + operation.member_id + "&community_id=eq." + group.community_id + "&order=created_at.desc&limit=1")
      : [];
    const currentSubscription = currentSubscriptions[0];
    const pendingRenewalPayments = currentSubscription
      ? await db("payments?select=id,status,created_at&subscription_id=eq." + currentSubscription.id + "&payment_type=eq.renewal&status=in.(initiated,pending,under_review)&order=created_at.desc&limit=20")
      : [];
    if (pendingRenewalPayments.length) {
      await db("access_operations?id=eq." + operation.id, {
        method: "PATCH",
        body: JSON.stringify({
          status: "retry_pending",
          last_error: "Remoção protegida: existe um pagamento de renovação pendente ou em análise. A operação será reavaliada após a decisão do pagamento.",
          next_retry_at: iso(new Date(now.getTime() + 30 * 60_000)),
          updated_at: nowIso,
        }),
        headers: { Prefer: "return=minimal" },
      });
      if (membership.status === "removal_pending") {
        await db("group_memberships?id=eq." + membership.id, {
          method: "PATCH",
          body: JSON.stringify({ status: "joined", updated_at: nowIso }),
          headers: { Prefer: "return=minimal" },
        });
      }
      pending++;
      continue;
    }

    const participant = String(membership.external_participant_id || (phone ? phone + "@s.whatsapp.net" : ""));
    if (!/^\d+@s\.whatsapp\.net$/.test(participant)) {
      await db("access_operations?id=eq." + operation.id, {
        method: "PATCH",
        body: JSON.stringify({ status: "failed", last_error: "Não foi possível identificar o participante WhatsApp para remoção.", next_retry_at: null, updated_at: nowIso }),
        headers: { Prefer: "return=minimal" },
      });
      pending++;
      continue;
    }

    await db("group_memberships?id=eq." + membership.id, {
      method: "PATCH",
      body: JSON.stringify({ status: "removal_pending", external_participant_id: participant, updated_at: nowIso }),
      headers: { Prefer: "return=minimal" },
    });

    if (!connected || !group.external_group_id) {
      const delay = Math.min(360, 5 * (2 ** Math.min(attempt - 1, 6)));
      await db("access_operations?id=eq." + operation.id, {
        method: "PATCH",
        body: JSON.stringify({
          status: "retry_pending",
          attempts: attempt,
          last_error: !connected ? "WhatsApp desconectado; a remoção será retomada quando a conta administradora voltar a ligar." : "Identificador externo do grupo indisponível.",
          next_retry_at: iso(new Date(now.getTime() + delay * 60 * 1000)),
          updated_at: nowIso,
        }),
        headers: { Prefer: "return=minimal" },
      });
      pending++;
      continue;
    }

    await db("access_operations?id=eq." + operation.id, {
      method: "PATCH",
      body: JSON.stringify({ status: "processing", attempts: attempt, next_retry_at: null, updated_at: nowIso }),
      headers: { Prefer: "return=minimal" },
    });

    try {
      await db("audit_logs", {
        method: "POST",
        body: JSON.stringify([{
          member_id: operation.member_id,
          action: "whatsapp.access_operation_attempted",
          entity_type: "access_operation",
          entity_id: operation.id,
          new_values: { operation_type: "remove", attempt, whatsapp_group_id: group.id, executor: "netlify_manual_removals" },
        }]),
        headers: { Prefer: "return=minimal" },
      });
    } catch (auditError) {
      console.warn("Could not write WhatsApp manual-removal attempt audit log:", auditError instanceof Error ? auditError.message : "unknown");
    }

    try {
      const endpoint = group.group_type === "community"
        ? "/communities/" + encodeURIComponent(group.external_group_id) + "/participants"
        : "/groups/" + encodeURIComponent(group.external_group_id) + "/participants";
      let removalError = null;
      try {
        await bridge(endpoint + "/remove", { participant });
      } catch (error) {
        removalError = error;
      }
      const snapshot = await bridge(endpoint);
      const stillPresent = (snapshot.participants || []).some((item) => {
        const value = String(item.jid || item.phoneNumber || item.id || "");
        const digitsOnly = value.split("@")[0].split(":")[0].replace(/\D/g, "");
        return digitsOnly && digitsOnly === phone;
      });
      if (stillPresent) {
        throw removalError || new Error("O WhatsApp ainda apresenta este número como participante após a remoção.");
      }

      await db("group_memberships?id=eq." + membership.id, {
        method: "PATCH",
        body: JSON.stringify({ status: "removed", removed_at: nowIso, last_synced_at: nowIso, updated_at: nowIso }),
        headers: { Prefer: "return=minimal" },
      });
      await db("access_operations?id=eq." + operation.id, {
        method: "PATCH",
        body: JSON.stringify({ status: "succeeded", executed_at: nowIso, last_error: null, next_retry_at: null, updated_at: nowIso }),
        headers: { Prefer: "return=minimal" },
      });
      await db("audit_logs", {
        method: "POST",
        body: JSON.stringify([{
          member_id: operation.member_id,
          action: String(operation.idempotency_key || "").startsWith("expiry-remove:") ? "whatsapp.member_removed_after_expiry" : "whatsapp.member_removed_manually",
          entity_type: "group_membership",
          entity_id: membership.id,
          old_values: { status: membership.status },
          new_values: { status: "removed", whatsapp_group_id: group.id, operation_id: operation.id, confirmed_by: "live_whatsapp_participant_snapshot" },
        }]),
        headers: { Prefer: "return=minimal" },
      });
      const expiryMatch = /^expiry-remove:([0-9a-f-]{36}):/i.exec(String(operation.idempotency_key || ""));
      if (expiryMatch) {
        const finalized = await db("rpc/finalize_subscription_expiry", {
          method: "POST",
          body: JSON.stringify({ p_subscription_id: expiryMatch[1] }),
        });
        if (finalized === true) {
          await db("audit_logs", {
            method: "POST",
            body: JSON.stringify([{
              member_id: operation.member_id,
              action: "subscription.expired_after_whatsapp_removal",
              entity_type: "subscription",
              entity_id: expiryMatch[1],
              new_values: { status: "expired", confirmed_by: "live_whatsapp_participant_snapshot" },
            }]),
            headers: { Prefer: "return=minimal" },
          });
        }
      }
      succeeded++;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : "WhatsApp participant removal failed";
      const delay = /bot_must_be_(community|group)_admin|forbidden/i.test(message)
        ? 30
        : Math.min(360, 5 * (2 ** Math.min(attempt - 1, 6)));
      await db("access_operations?id=eq." + operation.id, {
        method: "PATCH",
        body: JSON.stringify({ status: "retry_pending", attempts: attempt, last_error: message, next_retry_at: iso(new Date(now.getTime() + delay * 60 * 1000)), updated_at: nowIso }),
        headers: { Prefer: "return=minimal" },
      });
      pending++;
    }
  }
  return Response.json({ ok: true, succeeded, pending });
};

export const config = {
  schedule: "* * * * *",
};
