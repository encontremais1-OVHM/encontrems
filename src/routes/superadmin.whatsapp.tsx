import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, ClipboardCheck, FileUp, LockKeyhole, Search, ShieldCheck, Users } from "lucide-react";

import { ApiErrorNotice } from "@/components/app/ApiStatus";
import { PageHeader } from "@/components/app/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest, describeApiError } from "@/lib/api/client";
import type { Member, Paginated } from "@/lib/api/types";

type Group = {
  id: string;
  name: string;
  community_id: string;
  group_type: "community" | "subgroup";
  is_active: boolean;
  sync_status: string;
  external_group_id: string;
};
type GroupsResponse = { data: Group[] };
type MemberForConfirmation = Member & {
  community_group_id: string | null;
  community_membership_status: string | null;
  groups: Array<{ id: string; name: string; status: string; joined_at: string | null }>;
};
type ExternalParticipant = {
  id: string;
  phone_e164: string;
  display_name: string | null;
  is_protected: boolean;
  member: { full_name: string } | null;
  group: { name: string } | null;
};
type ExternalResponse = { data: ExternalParticipant[] };

export const Route = createFileRoute("/superadmin/whatsapp")({
  head: () => ({ meta: [{ title: "Participantes — Encontre +" }] }),
  component: ParticipantsPage,
});

function digits(value: string) {
  return value.replace(/\\D/g, "");
}

function parseParticipantLines(value: string) {
  const result: Array<{ name: string | null; phone: string }> = [];
  for (const rawLine of value.split(/\\r?\\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(/[;,\\t]/).map((part) => part.trim().replace(/^["']|["']$/g, ""));
    if (fields.length === 1) {
      result.push({ name: null, phone: fields[0] });
    } else if (digits(fields[0]).length >= 8) {
      result.push({ name: fields.slice(1).join(" ") || null, phone: fields[0] });
    } else {
      result.push({ name: fields[0] || null, phone: fields[1] || "" });
    }
  }
  return result;
}

function canConfirm(status: string | null | undefined) {
  return ["pending_invitation", "invited", "failed", "removed"].includes(String(status || ""));
}

function ParticipantsPage() {
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [importText, setImportText] = useState("");
  const [sourceLabel, setSourceLabel] = useState("Lista manual");
  const [importSummary, setImportSummary] = useState<string | null>(null);

  const groups = useQuery({
    queryKey: ["manual-whatsapp-groups"],
    queryFn: () => apiRequest<GroupsResponse>("/admin/whatsapp/groups"),
    retry: false,
  });
  const communityGroups = useMemo(
    () => (groups.data?.data || []).filter((group) => group.group_type === "community" && group.is_active && group.sync_status === "synced"),
    [groups.data],
  );

  useEffect(() => {
    if (!selectedGroupId && communityGroups[0]) setSelectedGroupId(communityGroups[0].id);
  }, [selectedGroupId, communityGroups]);

  const members = useQuery({
    queryKey: ["manual-members", search.trim()],
    queryFn: () => apiRequest<Paginated<MemberForConfirmation>>("/admin/members", { query: { search: search.trim(), page: 1 } }),
    enabled: search.trim().length >= 2,
    retry: false,
  });
  const external = useQuery({
    queryKey: ["manual-external-participants", selectedGroupId],
    queryFn: () => apiRequest<ExternalResponse>("/admin/whatsapp/external-participants", { query: { group_id: selectedGroupId } }),
    enabled: Boolean(selectedGroupId),
    retry: false,
  });

  const confirm = useMutation({
    mutationFn: ({ memberId, groupId }: { memberId: string; groupId: string }) =>
      apiRequest<{ message: string }>(`/admin/members/${memberId}/confirm-whatsapp-entry`, {
        method: "POST",
        body: { group_id: groupId, note: "Confirmação manual pelo painel Encontre+." },
      }),
    onSuccess: async (result) => {
      window.alert(result.message);
      await client.invalidateQueries({ queryKey: ["manual-members"] });
      await client.invalidateQueries({ queryKey: ["admin", "members"] });
      await client.invalidateQueries({ queryKey: ["admin", "dashboard"] });
    },
  });

  const importParticipants = useMutation({
    mutationFn: () => apiRequest<{
      message: string;
      rows_received: number;
      registered_matches: number;
      external_count: number;
    }>("/admin/whatsapp/participants/import", {
      method: "POST",
      body: {
        community_id: communityGroups.find((group) => group.id === selectedGroupId)?.community_id,
        group_id: selectedGroupId,
        source_label: sourceLabel,
        rows: parseParticipantLines(importText),
      },
    }),
    onSuccess: async (result) => {
      setImportSummary(`${result.rows_received} números importados · ${result.registered_matches} correspondem a inscritos · ${result.external_count} participantes externos.`);
      setImportText("");
      await client.invalidateQueries({ queryKey: ["manual-external-participants", selectedGroupId] });
    },
  });

  const protect = useMutation({
    mutationFn: ({ id, isProtected }: { id: string; isProtected: boolean }) =>
      apiRequest<{ message: string }>(`/admin/whatsapp/external-participants/${id}/protection`, {
        method: "PATCH",
        body: { is_protected: isProtected },
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["manual-external-participants", selectedGroupId] });
    },
  });

  function confirmEntry(member: MemberForConfirmation, groupId: string, groupName: string) {
    if (!window.confirm(`Confirmas que já adicionaste manualmente ${member.full_name} (${member.whatsapp}) em "${groupName}" no WhatsApp?

Só deves confirmar depois de veres a pessoa dentro do grupo.`)) return;
    confirm.mutate({ memberId: member.id, groupId });
  }

  const rows = members.data?.data || [];
  const externalRows = external.data?.data || [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Participantes WhatsApp"
        description="Confirma entradas feitas manualmente e importa listas de participantes sem manter o bot a consultar a comunidade."
      />

      <section className="flex gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" />
        <div className="space-y-1">
          <p className="font-semibold text-foreground">Automação WhatsApp suspensa por segurança</p>
          <p className="text-sm text-muted-foreground">
            Esta área não abre sessões, não gera QR Codes e não consulta participantes em segundo plano. A adição é feita pelo administrador diretamente no WhatsApp; o painel apenas regista a confirmação.
          </p>
        </div>
      </section>

      {groups.isError && <ApiErrorNotice message={describeApiError(groups.error)} onRetry={() => groups.refetch()} />}
      {confirm.isError && <ApiErrorNotice message={describeApiError(confirm.error)} onRetry={() => confirm.reset()} />}
      {importParticipants.isError && <ApiErrorNotice message={describeApiError(importParticipants.error)} onRetry={() => importParticipants.reset()} />}
      {protect.isError && <ApiErrorNotice message={describeApiError(protect.error)} onRetry={() => protect.reset()} />}

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-card">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="size-5 text-primary" />
          <h2 className="font-bold text-foreground">Confirmar entrada de um membro inscrito</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          Primeiro, adiciona a pessoa manualmente à Comunidade principal no WhatsApp. Depois procura o membro aqui e confirma a entrada. Só essa confirmação inicia os 30 dias gratuitos.
        </p>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Pesquisar por nome, telefone ou email (mínimo 2 caracteres)"
            className="pl-9"
          />
        </div>
        {search.trim().length >= 2 && members.isPending && <p className="text-sm text-muted-foreground">A procurar membros inscritos…</p>}
        {members.isError && <ApiErrorNotice message={describeApiError(members.error)} onRetry={() => members.refetch()} />}
        {search.trim().length >= 2 && !members.isPending && rows.length === 0 && (
          <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">Não foram encontrados membros com essa pesquisa.</p>
        )}
        <div className="space-y-3">
          {rows.map((member) => {
            const mainPending = canConfirm(member.community_membership_status);
            return (
              <article key={member.id} className="space-y-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold text-foreground">{member.full_name}</p>
                    <p className="text-sm text-muted-foreground">{member.whatsapp} · {member.community_name || "Sem comunidade"}</p>
                    <p className="mt-1 text-xs text-muted-foreground">Assinatura: {member.subscription_status || "não encontrada"} · Comunidade: {member.community_membership_status || "sem associação"}</p>
                  </div>
                  <Badge variant={member.community_membership_status === "joined" ? "success" : mainPending ? "warning" : "neutral"}>
                    {member.community_membership_status === "joined" ? "Entrada confirmada" : mainPending ? "A aguardar confirmação" : "Sem confirmação pendente"}
                  </Badge>
                </div>
                {mainPending && member.community_group_id && (
                  <Button
                    size="sm"
                    onClick={() => confirmEntry(member, member.community_group_id!, "Comunidade principal")}
                    disabled={confirm.isPending}
                  >
                    <CheckCircle2 /> Confirmar entrada na Comunidade
                  </Button>
                )}
                {member.groups?.length > 0 && (
                  <div className="space-y-2 border-t pt-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Subgrupos selecionados</p>
                    {member.groups.map((group) => (
                      <div key={group.id} className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm">
                          <span className="font-medium text-foreground">{group.name}</span>
                          <span className="ml-2 text-xs text-muted-foreground">{group.status === "joined" ? "Confirmado" : group.status}</span>
                        </div>
                        {canConfirm(group.status) && member.community_membership_status === "joined" && (
                          <Button size="sm" variant="outline" onClick={() => confirmEntry(member, group.id, group.name)} disabled={confirm.isPending}>
                            Confirmar subgrupo
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-card">
        <div className="flex items-center gap-2">
          <FileUp className="size-5 text-primary" />
          <h2 className="font-bold text-foreground">Importar lista de participantes externos</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          Cola uma lista obtida manualmente por um procedimento autorizado. O sistema compara os números com os inscritos e guarda os restantes como participantes externos. Importar não adiciona nem remove ninguém do WhatsApp.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm font-medium text-foreground">
            Comunidade principal
            <select
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              value={selectedGroupId}
              onChange={(event) => { setSelectedGroupId(event.target.value); setImportSummary(null); }}
            >
              <option value="">Escolher comunidade</option>
              {communityGroups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm font-medium text-foreground">
            Origem da lista
            <Input value={sourceLabel} onChange={(event) => setSourceLabel(event.target.value)} maxLength={120} />
          </label>
        </div>
        <textarea
          value={importText}
          onChange={(event) => { setImportText(event.target.value); setImportSummary(null); }}
          rows={7}
          placeholder={"Um número por linha:
244923000000

Ou Nome, número:
Maria Silva, 244923000000"}
          className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => importParticipants.mutate()} disabled={!selectedGroupId || !importText.trim() || importParticipants.isPending || communityGroups.length===0}>
            <FileUp /> {importParticipants.isPending ? "A importar…" : "Importar lista"}
          </Button>
          <span className="text-xs text-muted-foreground">Até 1.000 linhas por importação.</span>
        </div>
        {importSummary && <p className="flex items-center gap-2 rounded-lg bg-success-soft p-3 text-sm text-success"><CheckCircle2 className="size-4" />{importSummary}</p>}
        {communityGroups.length===0 && <p className="text-sm text-warning">Não existe uma Comunidade principal ativa e sincronizada no catálogo.</p>}
      </section>

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="size-5 text-primary" />
            <h2 className="font-bold text-foreground">Participantes externos e números protegidos</h2>
          </div>
          <Badge variant="neutral">{externalRows.length} registos</Badge>
        </div>
        {external.isError && <ApiErrorNotice message={describeApiError(external.error)} onRetry={() => external.refetch()} />}
        {!selectedGroupId ? (
          <p className="text-sm text-muted-foreground">Escolhe uma Comunidade principal para ver os participantes importados.</p>
        ) : external.isPending ? (
          <p className="text-sm text-muted-foreground">A carregar registos guardados…</p>
        ) : externalRows.length===0 ? (
          <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">Ainda não existem listas importadas para esta comunidade.</p>
        ) : (
          <div className="max-h-[28rem] divide-y overflow-y-auto rounded-lg border">
            {externalRows.map((participant) => (
              <div key={participant.id} className="flex flex-wrap items-center gap-3 px-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-foreground">{participant.member?.full_name || participant.display_name || "Participante externo"}</p>
                  <p className="text-xs text-muted-foreground">{participant.phone_e164} · {participant.group?.name || "Comunidade"}</p>
                  <p className="text-xs text-muted-foreground">{participant.member ? "Número corresponde a membro inscrito" : "Sem inscrição na plataforma"}</p>
                </div>
                {participant.is_protected && <Badge variant="success"><LockKeyhole className="mr-1 size-3" />Protegido</Badge>}
                <Button
                  size="sm"
                  variant={participant.is_protected ? "outline" : "secondary"}
                  onClick={() => protect.mutate({id:participant.id,isProtected:!participant.is_protected})}
                  disabled={protect.isPending}
                >
                  <ShieldCheck /> {participant.is_protected ? "Retirar proteção" : "Proteger número"}
                </Button>
              </div>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">Os participantes externos são mantidos separados dos membros inscritos. Os números protegidos não entram em qualquer processo de remoção automática.</p>
      </section>
    </div>
  );
}
