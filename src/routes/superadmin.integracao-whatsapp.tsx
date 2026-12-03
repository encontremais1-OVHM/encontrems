import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, Loader2, MessageCircle, Plus, QrCode, RefreshCw, ShieldCheck, Smartphone, Unplug } from "lucide-react";

import { ApiErrorNotice } from "@/components/app/ApiStatus";
import { PageHeader } from "@/components/app/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest, describeApiError } from "@/lib/api/client";

type Community = { id: string; name: string; status?: string };
type CommunitiesResponse = { data: Community[] };
type RuntimeStatus = { state: string; connected: boolean; has_qr?: boolean; has_pairing_code?: boolean; last_error?: string | null; phone?: string | null };
type Connection = {
  id: string; community_id: string; name: string; provider: string; connection_status: string;
  phone_e164: string | null; is_selected: boolean; is_admin_verified: boolean; admin_verified_at: string | null;
  last_connected_at: string | null; last_disconnected_at: string | null; last_error: string | null;
  runtime: RuntimeStatus | null;
};
type ConnectionsResponse = { data: Connection[] };
type QrResponse = { qr: string; qrDataUrl: string; expiresInSeconds: number };
type PairingResponse = { pairingCode: string };
type CreateResponse = { data: { id: string; name: string }; message: string };

export const Route = createFileRoute("/superadmin/integracao-whatsapp")({
  head: () => ({ meta: [{ title: "Integração WhatsApp — Encontre +" }] }),
  component: WhatsAppIntegrationPage,
});

function stateLabel(connection: Connection) {
  const state = connection.runtime?.state || connection.connection_status;
  if (state === "connected" || state === "open") return "Ligado";
  if (state === "connecting" || state === "qr") return "A aguardar associação";
  if (state === "error" || state === "logged_out") return "Sessão com erro";
  return "Desligado";
}

function WhatsAppIntegrationPage() {
  const client = useQueryClient();
  const [communityId, setCommunityId] = useState("");
  const [profileName, setProfileName] = useState("Administrador alternativo");
  const [pairingPhone, setPairingPhone] = useState("");
  const [pairingCode, setPairingCode] = useState<string | null>(null);

  const communities = useQuery({
    queryKey: ["whatsapp-connection-communities"],
    queryFn: () => apiRequest<CommunitiesResponse>("/admin/resources/communities"),
    retry: false,
  });

  // The generic Superadmin community resource intentionally includes archived
  // records for administration. The connection picker must show active ones only.
  const communityRows = (communities.data?.data || []).filter((community) => community.status === "active");
  const connections = useQuery({
    queryKey: ["whatsapp-admin-connections"],
    queryFn: () => apiRequest<ConnectionsResponse>("/admin/whatsapp/connections"),
    retry: false,
    refetchInterval: (query) => {
      const active = (query.state.data?.data || []).find((item) => item.is_selected);
      return active?.runtime?.state === "connecting" ? 2000 : false;
    },
  });

  const rows = connections.data?.data || [];
  const active = rows.find((item) => item.is_selected) || null;

  const createProfile = useMutation({
    mutationFn: () => apiRequest<CreateResponse>("/admin/whatsapp/connections", {
      method: "POST",
      body: { community_id: communityId, name: profileName.trim() },
    }),
    onSuccess: async (result) => {
      window.alert(result.message);
      await client.invalidateQueries({ queryKey: ["whatsapp-admin-connections"] });
    },
  });

  const connect = useMutation({
    mutationFn: (id: string) => apiRequest("/admin/whatsapp/connections/" + id + "/connect", { method: "POST", body: {} }),
    onSuccess: async (_result, id) => {
      setPairingCode(null);
      await client.invalidateQueries({ queryKey: ["whatsapp-admin-connections"] });
    },
  });

  const verifyAdmin = useMutation({
    mutationFn: (id: string) => apiRequest<{ communityName: string }>("/admin/whatsapp/connections/" + id + "/verify-admin", { method: "POST", body: {} }),
    onSuccess: async (result) => {
      window.alert("Permissões confirmadas na comunidade " + result.communityName + ". A fila de adições pode trabalhar.");
      await client.invalidateQueries({ queryKey: ["whatsapp-admin-connections"] });
    },
  });

  const disconnect = useMutation({
    mutationFn: (id: string) => apiRequest("/admin/whatsapp/connections/" + id + "/disconnect", { method: "POST", body: {} }),
    onSuccess: async () => {
      setPairingCode(null);
      await client.invalidateQueries({ queryKey: ["whatsapp-admin-connections"] });
    },
  });

  const pairing = useMutation({
    mutationFn: (id: string) => apiRequest<PairingResponse>("/admin/whatsapp/connections/" + id + "/pairing-code", {
      method: "POST",
      body: { phone: pairingPhone },
    }),
    onSuccess: (result) => setPairingCode(result.pairingCode),
  });

  const qr = useQuery({
    queryKey: ["whatsapp-admin-qr", active?.id],
    queryFn: () => apiRequest<QrResponse>("/admin/whatsapp/connections/" + active!.id + "/qr"),
    enabled: Boolean(active?.runtime?.has_qr),
    retry: false,
    refetchInterval: false,
  });

  const anyError = createProfile.error || connect.error || verifyAdmin.error || disconnect.error || pairing.error || connections.error || communities.error;
  const isBusy = createProfile.isPending || connect.isPending || verifyAdmin.isPending || disconnect.isPending || pairing.isPending;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Integração WhatsApp"
        description="Liga números administradores diferentes, escolhe qual executa a fila e mantém as sessões guardadas para voltar a utilizá-las."
      />

      <section className="flex gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" />
        <div className="space-y-1">
          <p className="font-semibold text-foreground">Um número ativo de cada vez</p>
          <p className="text-sm text-muted-foreground">
            Podes guardar vários números administradores, mas só o perfil selecionado mantém uma sessão ativa e executa as adições. Trocar de perfil preserva a sessão anterior; não apaga as credenciais.
          </p>
        </div>
      </section>

      {anyError && <ApiErrorNotice message={describeApiError(anyError)} onRetry={() => connections.refetch()} />}

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-card">
        <div className="flex items-center gap-2">
          <Plus className="size-5 text-primary" />
          <h2 className="font-bold text-foreground">Adicionar outro número administrador</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          Cria um perfil para o número alternativo que já é administrador da Comunidade Encontre+. Depois liga-o por QR Code ou código de associação.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm font-medium text-foreground">
            Comunidade
            <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={communityId} onChange={(event) => setCommunityId(event.target.value)}>
              <option value="">Escolher comunidade</option>
              {communityRows.map((community) => <option key={community.id} value={community.id}>{community.name}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm font-medium text-foreground">
            Identificação do número
            <Input value={profileName} onChange={(event) => setProfileName(event.target.value)} maxLength={80} />
          </label>
        </div>
        <Button onClick={() => createProfile.mutate()} disabled={!communityId || profileName.trim().length < 3 || createProfile.isPending}>
          {createProfile.isPending ? <Loader2 className="animate-spin" /> : <Plus />} Criar perfil de ligação
        </Button>
        {communityRows.length === 0 && <p className="text-sm text-warning">Não foi encontrada uma comunidade ativa com grupo WhatsApp sincronizado.</p>}
      </section>

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Smartphone className="size-5 text-primary" />
            <h2 className="font-bold text-foreground">Números administradores guardados</h2>
          </div>
          <Button variant="outline" size="sm" onClick={() => connections.refetch()} disabled={connections.isFetching}>
            {connections.isFetching ? <Loader2 className="animate-spin" /> : <RefreshCw />} Atualizar estado
          </Button>
        </div>
        {connections.isPending ? (
          <p className="text-sm text-muted-foreground">A carregar perfis guardados…</p>
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">Ainda não existem perfis de ligação registados.</p>
        ) : (
          <div className="space-y-3">
            {rows.map((connection) => (
              <article key={connection.id} className="space-y-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground">{connection.name}</p>
                    <p className="text-sm text-muted-foreground">{connection.phone_e164 || connection.runtime?.phone || "Número ainda não identificado"} · {stateLabel(connection)}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {connection.is_selected ? "Este número está selecionado para executar a fila." : "Perfil guardado; não executa operações neste momento."}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {connection.is_selected && <Badge variant="info">Selecionado</Badge>}
                    {connection.is_admin_verified ? <Badge variant="success">Administrador confirmado</Badge> : <Badge variant="warning">Permissões por validar</Badge>}
                  </div>
                </div>
                {connection.last_error && <p className="text-xs text-warning">{connection.last_error}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={() => connect.mutate(connection.id)}
                    disabled={isBusy || (connection.is_selected && (connection.runtime?.connected === true || connection.runtime?.state === "connecting" || connection.runtime?.state === "qr"))}
                  >
                    {connect.isPending && connect.variables === connection.id ? <Loader2 className="animate-spin" /> : <MessageCircle />}
                    {connection.is_selected
                      ? connection.runtime?.connected ? "Número já ligado" : connection.runtime?.state === "connecting" || connection.runtime?.state === "qr" ? "A ligar…" : "Reconectar este número"
                      : "Selecionar e ligar"}
                  </Button>
                  {connection.is_selected && connection.runtime?.connected && (
                    <Button size="sm" variant="outline" onClick={() => verifyAdmin.mutate(connection.id)} disabled={isBusy || connection.is_admin_verified}>
                      <ShieldCheck /> {connection.is_admin_verified ? "Administrador validado" : "Validar administrador"}
                    </Button>
                  )}
                  {connection.is_selected && (
                    <Button size="sm" variant="outline" onClick={() => disconnect.mutate(connection.id)} disabled={isBusy}>
                      <Unplug /> Desligar sem apagar sessão
                    </Button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {active?.runtime?.has_qr && qr.data?.qrDataUrl && (
        <section className="space-y-4 rounded-xl border bg-card p-5 shadow-card">
          <div className="flex items-center gap-2">
            <QrCode className="size-5 text-primary" />
            <h2 className="font-bold text-foreground">Associar o número selecionado</h2>
          </div>
          <div className="flex flex-col items-center gap-3">
            <img src={qr.data.qrDataUrl} alt="QR Code de ligação do WhatsApp" className="size-64 rounded-xl border bg-white p-2" />
            <p className="max-w-xl text-center text-sm text-muted-foreground">
              No telemóvel do número administrador, abre WhatsApp → Dispositivos associados → Associar dispositivo e lê este QR Code.
            </p>
          </div>
        </section>
      )}

      {active?.is_selected && active.runtime?.connected && !active.is_admin_verified && (
        <p className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm text-warning">
          O WhatsApp está ligado, mas a fila permanece parada até confirmares que este número é administrador da Comunidade.
        </p>
      )}

      {active?.is_selected && !active.runtime?.connected && (
        <section className="space-y-3 rounded-xl border bg-card p-5 shadow-card">
          <h2 className="font-bold text-foreground">Associar por código</h2>
          <div className="flex flex-wrap gap-2">
            <Input value={pairingPhone} onChange={(event) => setPairingPhone(event.target.value)} placeholder="244923000000" />
            <Button onClick={() => pairing.mutate(active.id)} disabled={!pairingPhone.trim() || isBusy}>Gerar código</Button>
          </div>
          {pairingCode && <p className="rounded-lg bg-muted p-3 text-center font-mono text-xl tracking-widest">{pairingCode}</p>}
        </section>
      )}

      <p className="text-xs text-muted-foreground">
        A fila consulta o Supabase para encontrar operações pendentes. Só executa uma ação no WhatsApp quando existe uma inscrição válida, um número administrador ligado e uma operação pronta. Depois de enviar o pedido, aguarda a confirmação real do WhatsApp sem repetir a adição nem consultar continuamente os participantes.
      </p>
    </div>
  );
}
