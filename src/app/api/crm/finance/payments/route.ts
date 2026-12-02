import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { createPayment, getPaymentsMonth, type PaymentInput } from "@/lib/crm-payments";

export const runtime = "nodejs";

/** Recebimentos of ?month=YYYY-MM (default: this month): each client's monthly fee, what was received and the payments. */
export async function GET(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json(await getPaymentsMonth(actor, req.nextUrl.searchParams.get("month")));
  } catch (err) {
    return crmErrorResponse(err, "api/crm/finance/payments GET");
  }
}

/** Registrar pagamento: { clientId, amount, paidOn, refMonth, method, notes }. */
export async function POST(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const body = (await req.json().catch(() => null)) as PaymentInput | null;
  if (!body) return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  try {
    return NextResponse.json({ id: await createPayment(actor, body) }, { status: 201 });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/finance/payments POST");
  }
}
