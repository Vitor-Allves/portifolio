/**
 * Respostas automáticas (asked by Vitor, dez/2026): after the prospecting
 * campaign, most "answers" were the phone answering on its own — the
 * WhatsApp Business greeting/away message ("Fulano agradece seu contato…"),
 * a bot's menu ("Digite 1 para…"). They filled the Atendimento and counted
 * as replies. Such a message stays in the conversation, marked, and nothing
 * else: no unread, no queue, no reply count, no lead, no notice.
 *
 * Only an answer to one of our templates (a campaign, a template sent from
 * the conversation) can be automatic, and only until the person answers for
 * real: once they write themselves, everything after is theirs until we
 * send another template. By its text or as part of a bot's burst after any
 * template; by how fast it came only after a campaign. A tapped button is
 * always a person.
 *
 * Pure: no database here (the webhook and the v41 cleanup both use it).
 */

/** An answer this soon after a campaign arrived is the phone's, not a person typing. */
export const AUTO_REPLY_SECONDS = 20;
/** A message this soon after an automatic one (the bot's menu, then its link) is part of the same burst. */
export const AUTO_BURST_SECONDS = 10;

/** Typical texts of greeting/away messages and bots, without accents, lower case. */
const PHRASES: RegExp[] = [
  // "Arquitetura FRS agradece seu contato", "Agradecemos a sua mensagem"
  /\bagradece(mos|u)?\b.{0,30}\b(contato|mensagem|preferencia)/,
  // "Obrigado pelo contato!", "Obrigada por entrar em contato"
  /\bobrigad[oa]s?\b.{0,12}\b(pelo|pela|por)\b.{0,20}\b(contato|mensagem)/,
  /\b(retornaremos|responderemos|entraremos em contato|daremos (um )?retorno|retornamos (assim|em breve|o mais))/,
  /\b(em breve|assim que possivel|o mais (breve|rapido) possivel)\b.{0,40}\b(retorn|respond|atend|contato)/,
  /\b(um|uma) de nossos?\b.{0,20}\b(atendentes?|consultor(es|as?)?|especialistas?|colaborador(es|as?)?)/,
  /\bhorarios? de (atendimento|funcionamento|expediente)/,
  /\bfora do (nosso )?(horario|expediente)/,
  /\b(mensagem|resposta) automatica/,
  /\b(seja|sejam) bem[- ]?vind[oa]s?/,
  /\bno momento\b.{0,20}\b(nao (estamos|podemos|conseguimos)|estamos (ausentes?|indisponive))/,
  /\bestamos (ausentes|indisponiveis|fora do)/,
  /\bsegunda a sexta\b.{0,40}\d{1,2} ?(h|:)/,
  /\bprotocolo (de atendimento|n[oº°]?\b|:|#)/,
  /\b(digite|selecione|escolha|responda com|envie)\b.{0,12}\b(o numero|a opcao|uma (das )?opc|um numero|\d\b)/,
];

/** A menu: lines starting with 1 and 2 ("1 - Agendar", "2️⃣ Orçamento"). */
const MENU_ONE = /(^|\n)\s*\*?(1|1️⃣)\*?\s*([-–.):]|️⃣)/;
const MENU_TWO = /(^|\n)\s*\*?(2|2️⃣)\*?\s*([-–.):]|️⃣)/;

function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[ \t]+/g, " ");
}

/** True when the text reads like a greeting/away message or a bot. */
export function looksAutomatic(body: string | null | undefined): boolean {
  if (!body || !body.trim()) return false;
  if (MENU_ONE.test(body) && MENU_TWO.test(body)) return true;
  const text = plain(body);
  return PHRASES.some((re) => re.test(text));
}

/** Message types a person produces by tapping: never automatic. */
const ALWAYS_PERSON = new Set(["button", "interactive", "reaction"]);

export type AutoReplyContext = {
  type: string;
  body: string | null;
  at: Date;
  /** "SAIR" / "Não quero": handled as the unsubscribe it is. */
  optingOut: boolean;
  /** Our last message before this one (reactions aside); null = they wrote first. `campaign`: it went in a campaign. */
  lastOut: { type: string; at: Date; deliveredAt: Date | null; campaign: boolean } | null;
  /** Their messages after lastOut and before this one, oldest first. */
  since: { autoReply: boolean; at: Date }[];
};

/** Whether this inbound message is the phone answering on its own. */
export function isAutoReply(c: AutoReplyContext): boolean {
  if (c.optingOut || ALWAYS_PERSON.has(c.type)) return false;
  // Only an answer to our template; a conversation in progress is people talking.
  if (!c.lastOut || c.lastOut.type !== "template") return false;
  // The person already answered for real: the rest is theirs.
  if (c.since.some((m) => !m.autoReply)) return false;
  if (looksAutomatic(c.body)) return true;
  const prev = c.since[c.since.length - 1];
  if (prev && c.at.getTime() - prev.at.getTime() <= AUTO_BURST_SECONDS * 1000) return true;
  // Seconds after a campaign: the phone's. (A template someone of the team sent from
  // the conversation may be answered that fast by a person who's expecting it.)
  if (!c.lastOut.campaign) return false;
  // Counted from when it reached the phone, when WhatsApp told us (it may have been off).
  const reached = Math.max(c.lastOut.at.getTime(), c.lastOut.deliveredAt?.getTime() ?? 0);
  return c.at.getTime() - reached <= AUTO_REPLY_SECONDS * 1000;
}
