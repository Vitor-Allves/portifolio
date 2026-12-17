import type { Metadata } from "next";
import { renderCrmPage } from "./crm-page";

export const metadata: Metadata = {
  title: "CRM · Legado",
  robots: { index: false, follow: false },
};

export default function CrmPage() {
  return renderCrmPage();
}
