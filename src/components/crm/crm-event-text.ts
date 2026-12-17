// The history line for a contact event ("Etapa de X: Novo → Ganho…"), shared
// by the contact panel, the Auditoria screen and each person's activity.

import { formatBRL, stageLabel, type CrmEvent } from "@/lib/crm-types";
import { TAG_VIA, WON_RESULTS, closeGroupLabel, isLostCloseGroup, isWonResult, type OptionKind } from "@/lib/crm-catalog";
import { shortDate, timeOfDay } from "./crm-format";

export function describeEvent(e: Pick<CrmEvent, "kind" | "payload">, label: (kind: OptionKind, id: string) => string): string {
  const p = e.payload;
  switch (e.kind) {
    case "created":
      if (p.via === "importacao")
        return `Contato importado da planilha "${String(p.fileName ?? "planilha")}"${p.prospect ? " para a base de prospecção (vira lead quando responder)" : ""}`;
      return p.via === "anuncio" ? "Contato criado por um anúncio de clique para o WhatsApp" : p.via === "whatsapp" ? "Contato criado ao mandar mensagem" : "Contato criado";
    case "stage":
      return `Etapa${p.dealTitle ? ` de "${String(p.dealTitle)}"` : ""}: ${stageLabel(String(p.from))} → ${stageLabel(String(p.to))}${
        p.why === "sem_conversa" ? " (automático: só resposta automática ou pedido para sair, sem conversa)" : p.auto ? " (automático, o lead respondeu)" : ""
      }${p.reopenReason ? ` · reaberta: ${String(p.reopenReason)}` : ""}${
        p.to === "perdido" && isLostCloseGroup(p.group) ? ` · ${closeGroupLabel(p.group)}` : ""
      }${p.lostReason ? ` · motivo: ${label("lost_reason", String(p.lostReason))}${p.lostNote ? ` (${String(p.lostNote)})` : ""}` : ""}${
        p.returnOn ? ` · retomar em ${String(p.returnOn).split("-").reverse().join("/")}` : ""
      }${p.to === "ganho" && isWonResult(p.wonResult) ? ` · ${WON_RESULTS.find((r) => r.id === p.wonResult)!.label}` : ""}${
        p.wonReason ? ` · motivo: ${label("won_reason", String(p.wonReason))}${p.wonNote ? ` (${String(p.wonNote)})` : ""}` : ""
      }${p.to === "ganho" && typeof p.valueCents === "number" ? ` · ${formatBRL(p.valueCents)}` : ""}`;
    case "owner":
      return `Responsável${p.dealTitle ? ` de "${String(p.dealTitle)}"` : ""}: ${p.from ?? "ninguém"} → ${p.to ?? "ninguém"}${p.via === "carteira" ? " (carteira)" : p.via === "transferencia" ? " (transferência aprovada)" : p.via === "resposta" ? " (respondeu à campanha: fica com quem assumir a conversa)" : p.via === "assumir" ? " (assumiu a conversa)" : p.via === "atendimento" ? " (junto com a conversa transferida)" : p.via === "fila" ? " (voltou para a Fila sem resposta)" : ""}`;
    case "diagnosis":
      return `Diagnóstico comercial (versão ${String(p.version ?? "")}): ${String(p.need ?? "")}`;
    case "proposal": {
      const n = `Proposta nº ${String(p.number ?? "").padStart(4, "0")}`;
      const ch = { link: "link", whatsapp: "WhatsApp", email: "e-mail", pdf: "PDF", presencial: "em reunião" }[String(p.channel)] ?? String(p.channel ?? "");
      if (p.action === "created") return `${n} criada${typeof p.totalCents === "number" && p.totalCents > 0 ? ` (${formatBRL(p.totalCents)})` : ""}`;
      if (p.action === "version") return `${n}: versão ${String(p.version)} — ${String(p.reason ?? "")}`;
      if (p.action === "sent") return `${n} enviada (versão ${String(p.version)}, por ${ch})${typeof p.totalCents === "number" ? ` · ${formatBRL(p.totalCents)}` : ""}`;
      if (p.action === "resent") return `${n} reenviada (versão ${String(p.version)}, por ${ch})`;
      if (p.action === "viewed") return `${n} visualizada pelo cliente`;
      if (p.action === "discount") return `${n}: desconto de ${String(p.pct)}% autorizado`;
      if (p.action === "expired") return `${n} expirou (passou da validade)`;
      if (p.action === "aprovada" || p.action === "recusada")
        return `${n} ${String(p.action)}${p.via === "cliente" ? ` pelo cliente${p.name ? ` (${String(p.name)})` : ""}, online` : ` (registrada pela equipe)${p.reason ? `: ${String(p.reason)}` : ""}`}`;
      if (p.action === "em_negociacao") return `${n} em negociação`;
      if (p.action === "cancelada") return `${n} cancelada${p.reason ? `: ${String(p.reason)}` : ""}`;
      if (p.action === "formalized") return `${n} formalizada: contrato nº ${String(p.contractNumber ?? "").padStart(4, "0")}`;
      return n;
    }
    case "lgpd":
      return "Dados pessoais anonimizados a pedido do titular (LGPD)";
    case "scheduled_message": {
      const at = p.sendAt ? `${shortDate(String(p.sendAt))} às ${timeOfDay(String(p.sendAt))}` : "";
      const what = p.kind === "template" ? `Modelo "${String(p.templateName ?? "")}"` : "Mensagem";
      if (p.action === "scheduled") return `${what} agendado${p.kind === "template" ? "" : "a"} para ${at}`;
      if (p.action === "canceled") return `Mensagem agendada para ${at} cancelada`;
      if (p.action === "sent") return `Mensagem agendada para ${at} enviada`;
      return `Mensagem agendada para ${at} não enviada: ${String(p.error ?? "")}`;
    }
    case "file":
      return p.action === "archived" ? `Documento arquivado: ${String(p.name ?? "")}` : `Documento anexado: ${String(p.name ?? "")}`;
    case "transfer": {
      const who = `${p.from ? String(p.from) : "sem responsável"} → ${String(p.to ?? "")}`;
      if (p.action === "requested") return `Transferência pedida por ${String(p.requestedBy ?? "")} (${who}): ${String(p.reason ?? "")}`;
      if (p.action === "aprovada") return `Transferência aprovada (${who})${p.note ? `: ${String(p.note)}` : ""}`;
      if (p.action === "recusada") return `Transferência recusada (${who})${p.note ? `: ${String(p.note)}` : ""}`;
      return `Pedido de transferência cancelado (${who})`;
    }
    case "next_action":
      return p.text || p.at ? `Próxima ação: ${p.text ?? "sem descrição"}${p.at ? ` · ${shortDate(String(p.at))}` : ""}` : "Próxima ação removida";
    case "note":
      return String(p.text ?? "");
    case "edited": {
      const changes = Array.isArray(p.changes) ? (p.changes as { field: string; from: string | null; to: string | null }[]) : [];
      return changes.map((c) => `${c.field}: ${c.from ?? "vazio"} → ${c.to ?? "vazio"}`).join(" · ") || "Dados editados";
    }
    case "consent":
      return p.to === "sim" ? "Consentimento: aceitou ser contatado" : "Consentimento: não informado";
    case "opt_out":
      if (p.value && p.auto) return `Descadastrado automaticamente (respondeu "${typeof p.text === "string" ? p.text : "SAIR"}" no WhatsApp)`;
      return p.value ? "Marcado como descadastrado (não quer mais contato)" : "Descadastro removido";
    case "ending": {
      if (p.action === "reopened") return "Contato reaberto: volta para Contatos, o funil e Conversas";
      if (p.action === "returned")
        return `Voltou: mandou mensagem depois do encerramento${p.newDeal ? " · nova oportunidade em Novo lead" : ""}`;
      const group = String(p.group ?? "");
      const reason = p.reason ? label(group === "positivo" ? "won_reason" : "lost_reason", String(p.reason)) : null;
      return `Atendimento encerrado: ${closeGroupLabel(group)}${reason ? ` · ${reason}` : ""}${p.note ? ` (${String(p.note)})` : ""} · saiu das listas`;
    }
    case "prospect":
      if (p.action === "lead")
        return p.via === "oportunidade"
          ? "Virou lead: oportunidade aberta pela equipe"
          : `Virou lead: respondeu no WhatsApp${p.newDeal ? " · nova oportunidade em Novo lead" : ""}`;
      return typeof p.leadAt === "string"
        ? `Importação "${String(p.fileName ?? "planilha")}" marcada como base de prospecção · já tinha respondido: lead desde ${shortDate(p.leadAt)}`
        : `Entrou na base de prospecção (importação "${String(p.fileName ?? "planilha")}") · vira lead quando responder`;
    case "auto_reply":
      return p.action === "pessoa"
        ? "Mensagem marcada como de uma pessoa (não era resposta automática)"
        : `Só respostas automáticas do WhatsApp dele: voltou para a base de prospecção${p.dealRemoved ? " · oportunidade em Novo lead removida" : ""}`;
    case "archived":
      return "Contato arquivado";
    case "restored":
      return p.auto ? "Voltou ao funil (mandou mensagem)" : "Contato restaurado";
    case "deal": {
      if (p.action === "created")
        return `Nova oportunidade: ${String(p.title)}${typeof p.valueCents === "number" ? ` · ${formatBRL(p.valueCents)}` : ""}${
          p.parallelTo ? ` · segunda negociação (além de "${String(p.parallelTitle ?? "")}") autorizada por ${String(p.authorizedBy ?? "")}` : ""
        }`;
      const changes = Array.isArray(p.changes) ? (p.changes as { field: string; from: string | null; to: string | null }[]) : [];
      const show = (c: { field: string }, v: string | null) =>
        v === null
          ? "vazio"
          : c.field === "Valor" || c.field === "Valor negociado"
            ? formatBRL(Number(v))
            : c.field === "Previsão de fechamento"
              ? shortDate(v)
              : v;
      return `Oportunidade "${String(p.title)}": ${changes.map((c) => `${c.field} ${show(c, c.from)} → ${show(c, c.to)}`).join(" · ")}`;
    }
    case "task": {
      const what = `${label("task_kind", String(p.kind))}: ${String(p.title)}`;
      const when = typeof p.dueAt === "string" ? ` · ${shortDate(p.dueAt)}${p.allDay === false ? ` ${timeOfDay(p.dueAt)}` : ""}` : "";
      const result = p.result ? ` — ${String(p.result)}` : "";
      switch (p.action) {
        case "created":
          return `Tarefa agendada · ${what}${when}`;
        case "logged":
          return `Registrou ${what}${result}`;
        case "done":
          return `Concluiu ${what}${result}`;
        case "rescheduled":
          return `Reagendou ${what}${when || " · sem data"}`;
        case "reopened":
          return `Reabriu ${what}`;
        case "canceled":
          return `Cancelou ${what}`;
        default:
          return what;
      }
    }
    case "automation":
      return `Automação: ${String(p.text ?? "")}`;
    case "attendance":
      switch (p.action) {
        case "assumed":
          return `${String(p.to)} assumiu o atendimento${p.via === "resposta" ? " (ao responder)" : ""}`;
        case "takeover":
          return `${String(p.to)} assumiu o atendimento no lugar de ${String(p.from)}`;
        case "transferred":
          return `Atendimento transferido${p.from ? ` de ${String(p.from)}` : ""} para ${String(p.to)}`;
        case "ended":
          return `Atendimento encerrado${p.from ? ` (era de ${String(p.from)})` : ""}`;
        case "returned":
          return `Voltou para a Fila: mais de ${String(p.minutes ?? 10)} min sem resposta${p.from ? ` (era de ${String(p.from)})` : ""}`;
        default:
          return "Atendimento";
      }
    case "tag": {
      const via = p.via && p.via !== "manual" ? ` (${TAG_VIA.find((v) => v.id === p.via)?.label ?? String(p.via)})` : "";
      return p.action === "removed" ? `Etiqueta removida: ${String(p.label)}` : `Etiqueta adicionada: ${String(p.label)}${via}`;
    }
  }
}
