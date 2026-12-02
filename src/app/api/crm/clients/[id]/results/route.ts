import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { getClientMonthResult, saveClientMonthResult, type MonthResultInput } from "@/lib/crm-client-results";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** ?month=YYYY-MM → Resultado do cliente no mês: vendas, faturamento, the success-fee closings and faturamento ÷ investimento. */
export async function GET(req: NextRequest, { params }: Ctx) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    return NextResponse.json({ result: await getClientMonthResult(actor, id, req.nextUrl.searchParams.get("month") ?? "") });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/clients/[id]/results GET");
  }
}

/** { month, salesCount, revenue, notes } → saves the month's result (an empty field clears it). */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as MonthResultInput | null;
  if (!body) return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  try {
    return NextResponse.json({ result: await saveClientMonthResult(actor, id, body) });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/clients/[id]/results PUT");
  }
}
