import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Database } from "lucide-react";

import { ApiErrorNotice } from "@/components/app/ApiStatus";
import { EmptyState } from "@/components/app/EmptyState";
import { PageHeader } from "@/components/app/PageHeader";
import { Badge } from "@/components/ui/badge";
import { apiRequest, describeApiError } from "@/lib/api/client";
import { formatDate, formatKz } from "@/lib/format";
import { Button } from "@/components/ui/button";

type Row = Record<string, unknown>;
type Column = { key: string; label: string };
type ResourceResponse = { data: Row[]; meta?: { page?: number; per_page?: number; total?: number; last_page?: number }; summary?: Record<string, number | boolean>; orchestrator?: Record<string, unknown> };

const STATUS_LABELS: Record<string, string> = {
  joined: "Entrada confirmada",
  pending_invitation: "A aguardar confirmação do WhatsApp",
  invited: "A adicionar pelo WhatsApp",
  queued: "Na fila de processamento",
  processing: "A processar",
  retry_pending: "Nova tentativa agendada",
  succeeded: "Concluída",
  pending: "Pendente",
  active: "Ativa",
  grace_period: "Em período de tolerância",
  expired: "Expirada",
  suspended: "Suspensa",
  cancelled: "Cancelada",
  failed: "Falhou",
  invalid: "Inválido",
  removed: "Removido",
  removal_pending: "Remoção pendente",
};

function displayValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (key === "selected_subgroups" && Array.isArray(value)) {
    return value.map((item) => {
      if (!item || typeof item !== "object") return String(item);
      const subgroup = item as { name?: string; status?: string };
      return `${subgroup.name || "Subgrupo"} — ${STATUS_LABELS[subgroup.status || ""] || subgroup.status || "Estado desconhecido"}`;
    }).join(" · ");
  }
  if (key === "community_access" && value === "joined") return "Entrada confirmada na Comunidade";
  if (key === "community_access" && value === "pending") return "A aguardar entrada na Comunidade";
  if (typeof value === "number" && (key.includes("price") || key.includes("amount") || key.endsWith("_kz"))) return formatKz(value);
  if (typeof value === "string" && (key.endsWith("_at") || key === "created_at" || key === "expires_at")) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : formatDate(value, true);
  }
  if (typeof value === "string" && STATUS_LABELS[value]) return STATUS_LABELS[value];
  if (typeof value === "object") {
    const serialized = JSON.stringify(value);
    return serialized.length > 160 ? serialized.slice(0,157) + "…" : serialized;
  }
  return String(value);
}

export function AdminResourceList({resource,title,description,columns}:{resource:string;title:string;description:string;columns:Column[]}) {
  const [page,setPage]=useState(1);
  const queryClient=useQueryClient();
  const query = useQuery({
    queryKey:["admin","resource",resource,page],
    queryFn:()=>apiRequest<ResourceResponse>(`/admin/resources/${resource}`,{query:resource==="access"?{page,per_page:50}:undefined}),
    retry:false,
    refetchInterval: resource === "access" || resource === "registrations" ? 30_000 : false,
  });
  const controlMutation=useMutation({
    mutationFn:(paused:boolean)=>apiRequest("/admin/access/orchestrator",{method:"POST",body:{paused,reason:paused?"Pausa manual solicitada no Superadmin":""}}),
    onSuccess:()=>queryClient.invalidateQueries({queryKey:["admin","resource",resource]}),
  });
  const rows=query.data?.data||[];
  const summary=query.data?.summary;
  const orchestrator=query.data?.orchestrator||{};
  const coordinatorUnavailable=orchestrator.unavailable===true;
  const paused=orchestrator.paused===true||orchestrator.circuit_state==="open";
  const total=query.data?.meta?.total??rows.length;
  const lastPage=query.data?.meta?.last_page??1;
  const metrics=[
    ["Na fila",summary?.queued],
    ["Em processamento",summary?.processing],
    ["Entradas confirmadas",summary?.additions_confirmed],
    ["Por adicionar",summary?.additions_pending],
    ["Entradas falhadas",summary?.additions_failed],
    ["Remoções pendentes",summary?.removals_pending],
    ["Remoções concluídas",summary?.removals_completed],
    ["Remoções falhadas",summary?.removals_failed],
  ] as const;
  return <div className="space-y-6">
    <PageHeader title={title} description={description}/>
    {query.isError&&<ApiErrorNotice message={describeApiError(query.error)} onRetry={()=>query.refetch()}/>}
    {resource==="access"&&summary&&<section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
        <div>
          <p className="font-medium text-foreground">Coordenador da sessão WhatsApp</p>
          <p className="text-sm text-muted-foreground">
            Estado: {coordinatorUnavailable?"Indisponível":paused?"Pausado":orchestrator.circuit_state==="half_open"?"Retoma controlada":"Activo"}
            {typeof orchestrator.cooldown_until==="string"&&orchestrator.cooldown_until? " · Retoma prevista: "+displayValue("next_retry_at",orchestrator.cooldown_until):""}
          </p>
          {typeof orchestrator.circuit_reason==="string"&&orchestrator.circuit_reason&&<p className="mt-1 text-xs text-muted-foreground">Motivo: {orchestrator.circuit_reason}</p>}
          {typeof orchestrator.pause_reason==="string"&&orchestrator.pause_reason&&<p className="mt-1 text-xs text-muted-foreground">Pausa: {orchestrator.pause_reason}</p>}
          {coordinatorUnavailable&&typeof orchestrator.error==="string"&&<p className="mt-1 text-xs text-destructive">Não foi possível consultar o serviço: {orchestrator.error}</p>}
          {typeof orchestrator.queue_depth==="number"&&<p className="mt-1 text-xs text-muted-foreground">A aguardar no executor: {orchestrator.queue_depth} · Em execução: {orchestrator.mutation_in_flight===true?"Sim":"Não"}</p>}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" disabled={controlMutation.isPending||paused||coordinatorUnavailable} onClick={()=>controlMutation.mutate(true)}>Pausar fila</Button>
          <Button disabled={controlMutation.isPending||!paused||coordinatorUnavailable} onClick={()=>controlMutation.mutate(false)}>Retomar fila</Button>
        </div>
      </div>
      {controlMutation.isError&&<p className="text-sm text-destructive">{describeApiError(controlMutation.error)}</p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {metrics.map(([label,value])=><div key={label} className="rounded-xl border bg-card p-4">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{typeof value==="number"?value:"—"}</p>
        </div>)}
      </div>
      <p className="text-xs text-muted-foreground">Totais calculados no servidor sobre todas as operações; a tabela abaixo mostra a página {query.data?.meta?.page??page} de {lastPage} ({total} operações no total).</p>
    </section>}
    {query.isPending?<div className="rounded-xl border bg-card p-10 text-center text-sm text-muted-foreground">A carregar dados reais do Supabase…</div>:rows.length?(
      <div className="overflow-hidden rounded-xl border bg-card shadow-card">
        <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
          <p className="text-sm font-medium text-foreground">{resource==="access"?total:rows.length} registos</p>
          <Badge variant="neutral">Dados do Supabase</Badge>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="bg-muted/60 text-xs uppercase tracking-wide text-muted-foreground">
              <tr>{columns.map((column)=><th key={column.key} className="px-4 py-3 font-semibold">{column.label}</th>)}</tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row,index)=><tr key={String(row["id"]||index)} className="align-top hover:bg-muted/30">
                {columns.map((column)=><td key={column.key} className="max-w-[360px] px-4 py-3 text-foreground">
                  {column.key==="status" ? <Badge variant={row[column.key]==="active"||row[column.key]==="paid"||row[column.key]==="succeeded"||row[column.key]==="joined"?"success":row[column.key]==="expired"||row[column.key]==="failed"||row[column.key]==="rejected"?"danger":"neutral"}>{displayValue(column.key,row[column.key])}</Badge> : <span className="break-words">{displayValue(column.key,row[column.key])}</span>}
                </td>)}
              </tr>)}
            </tbody>
          </table>
        </div>
        {resource==="access"&&lastPage>1&&<div className="flex items-center justify-between border-t px-4 py-3">
          <Button variant="outline" size="sm" disabled={page<=1} onClick={()=>setPage((current)=>Math.max(1,current-1))}>Anterior</Button>
          <span className="text-xs text-muted-foreground">Página {page} de {lastPage}</span>
          <Button variant="outline" size="sm" disabled={page>=lastPage} onClick={()=>setPage((current)=>Math.min(lastPage,current+1))}>Seguinte</Button>
        </div>}
      </div>
    ):<div className="rounded-xl border border-dashed bg-card p-10">
      <EmptyState icon={Database} title="Ainda não existem registos" description="Quando os dados forem criados ou sincronizados no Supabase, aparecerão aqui. Nenhum dado de demonstração é apresentado."/>
    </div>}
  </div>;
}
