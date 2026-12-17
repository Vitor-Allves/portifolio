import type { Metadata } from "next";
import { renderCrmPage } from "../crm-page";

export const metadata: Metadata = {
  title: "Atendimento · CRM · Legado",
  robots: { index: false, follow: false },
};

/** The Atendimento at its own address: open it in a browser tab of its own (dez/2026). */
export default function CrmAtendimentoPage() {
  return renderCrmPage("atendimento", "/crm/atendimento/");
}
