// Server-only: the "Estudo exclusivo" card that goes in the image header of a
// prospecting template — one PNG per contact, drawn at request time from the
// contact's company, segment and city (the same layout as the studies the
// team made by hand). Meta fetches it by link when the campaign sends, so
// each lead gets a card with its own name while the template text stays the
// one Meta approved.
//
// Copy rules (Vitor): never say where the Legado is based and never say how
// we found the contact (no Google rating, no "vi vocês no Maps").

import { promises as fs } from "node:fs";
import path from "node:path";
import { ImageResponse } from "next/og";

export const PROSPECT_CARD_SIZE = { width: 1080, height: 1350 } as const;

/** "da sua marcenaria" for each prospecting segment; anything else is "da sua empresa". */
const SEGMENT_TITLE: Record<string, string> = {
  marcenaria: "da sua marcenaria",
  "moveis planejados": "da sua loja de planejados",
  "arquitetura e interiores": "do seu escritório de arquitetura",
  "estetica automotiva": "da sua estética automotiva",
  "esquadrias e vidracaria": "da sua empresa de esquadrias",
  "energia solar": "da sua empresa de energia solar",
  "clinica odontologica": "da sua clínica odontológica",
  "clinica de estetica": "da sua clínica de estética",
};

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A Google Maps business name is often a whole ad ("City Car - Estética
 * Automotiva - Martelinho de Ouro - PPF…"): keep the part before the first
 * separator and cut at a word boundary, so the card shows a name, not a list.
 */
export function shortCompanyName(raw: string, max = 32): string {
  const full = raw.replace(/\s+/g, " ").trim();
  const first = full.split(/\s+[-–—|·•]\s+|\s*\|\s*|\s*\(/)[0]?.trim() ?? "";
  let name = first.length >= 3 ? first : full;
  if (name.length > max) {
    const cut = name.slice(0, max + 1);
    const space = cut.lastIndexOf(" ");
    name = space > max * 0.5 ? cut.slice(0, space) : cut.slice(0, max);
    // never end on a connector: "Montador de móveis Jundiaí e" → "Montador de móveis Jundiaí"
    name = name.replace(/(\s+(e|de|da|do|das|dos|em|para|&))+$/i, "");
  }
  return name.replace(/[\s,.;:–—-]+$/, "");
}

export type ProspectCardInput = { company: string | null; name: string; segment: string | null; city: string | null };

export type ProspectCardText = { kicker: string; title: string; subtitle: string };

export function prospectCardText(c: ProspectCardInput): ProspectCardText {
  const who = shortCompanyName(c.company?.trim() || c.name);
  const city = c.city?.trim().replace(/\s+/g, " ").slice(0, 40);
  return {
    kicker: who ? `Estudo exclusivo · ${who}` : "Estudo exclusivo",
    title: `O potencial ${SEGMENT_TITLE[fold(c.segment ?? "")] ?? "da sua empresa"}`,
    subtitle: city ? `em ${city}, para começar 2027` : "para começar 2027",
  };
}

// ---------- drawing ----------

type Assets = { logo: string; cinzel: Buffer; regular: Buffer; semibold: Buffer; bold: Buffer };
let assets: Promise<Assets> | null = null;

function loadAssets(): Promise<Assets> {
  assets ??= (async () => {
    const pub = (rel: string) => fs.readFile(path.join(process.cwd(), "public", rel));
    const [logo, cinzel, regular, semibold, bold] = await Promise.all([
      pub("brand/logo-legado-white.png"),
      pub("fonts/Cinzel-Bold.ttf"),
      pub("fonts/Montserrat-Regular.ttf"),
      pub("fonts/Montserrat-SemiBold.ttf"),
      pub("fonts/Montserrat-Bold.ttf"),
    ]);
    return { logo: `data:image/png;base64,${logo.toString("base64")}`, cinzel, regular, semibold, bold };
  })().catch((err) => {
    assets = null;
    throw err;
  });
  return assets;
}

const INK = "#ffffff";
const SOFT = "#d5def0";
const MUTED = "rgba(205, 216, 238, 0.72)";
const LINE = "rgba(170, 195, 235, 0.28)";

/**
 * "**bold** plain" → one box per word, so bold and plain wrap together on the
 * same lines; punctuation right after a bold run ("**seu**:") stays glued to it.
 */
function Rich({ text, size }: { text: string; size: number }) {
  const words: { w: string; bold: boolean }[][] = [];
  let afterSpace = true;
  text.split(/(\*\*[^*]+\*\*)/).forEach((part) => {
    const bold = part.startsWith("**");
    part
      .replace(/\*\*/g, "")
      .split(/(\s+)/)
      .forEach((w) => {
        if (!w) return;
        if (/^\s+$/.test(w)) {
          afterSpace = true;
          return;
        }
        if (!afterSpace && words.length > 0) words[words.length - 1].push({ w, bold });
        else words.push([{ w, bold }]);
        afterSpace = false;
      });
  });
  return (
    <div style={{ display: "flex", flexWrap: "wrap", fontSize: size, lineHeight: 1.36, color: SOFT }}>
      {words.map((pieces, i) => (
        <div key={i} style={{ display: "flex", marginRight: size * 0.27 }}>
          {pieces.map((x, j) => (
            <span key={j} style={{ fontWeight: x.bold ? 700 : 400, color: x.bold ? INK : SOFT }}>
              {x.w}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

function Card({ big, text, bigSize = 68 }: { big: string; text: string; bigSize?: number }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        width: "100%",
        padding: "28px 36px",
        borderRadius: 14,
        border: `1px solid ${LINE}`,
        backgroundImage: "linear-gradient(135deg, rgba(40, 70, 130, 0.42), rgba(20, 38, 82, 0.30))",
        marginTop: 16,
      }}
    >
      <div style={{ display: "flex", width: 300, flexShrink: 0, fontFamily: "Cinzel", fontSize: bigSize, color: INK, lineHeight: 1 }}>{big}</div>
      <div style={{ display: "flex", flex: 1 }}>
        <Rich text={text} size={26} />
      </div>
    </div>
  );
}

export async function renderProspectCard(c: ProspectCardInput): Promise<ImageResponse> {
  const a = await loadAssets();
  const { kicker, title, subtitle } = prospectCardText(c);
  const titleSize = title.length > 34 ? 52 : title.length > 26 ? 58 : 64;
  const kickerSize = kicker.length > 44 ? 17 : kicker.length > 36 ? 19 : 21;
  const subtitleSize = subtitle.length > 36 ? 28 : 33;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          position: "relative",
          fontFamily: "Montserrat",
          backgroundColor: "#081633",
          backgroundImage: "radial-gradient(circle at 50% 0%, #1d3f7a 0%, #0d2250 38%, #071329 100%)",
        }}
      >
        <div style={{ position: "absolute", top: 34, left: 34, right: 34, bottom: 34, border: "1px solid rgba(170, 195, 235, 0.32)", borderRadius: 6, display: "flex" }} />
        <div style={{ position: "absolute", top: 46, left: 46, right: 46, bottom: 46, border: "1px solid rgba(170, 195, 235, 0.14)", borderRadius: 4, display: "flex" }} />

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: "100%", height: "100%", padding: "52px 96px 64px" }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse draws plain <img> only */}
          <img src={a.logo} width={140} height={140} alt="" />
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              textAlign: "center",
              marginTop: 12,
              fontSize: kickerSize,
              fontWeight: 600,
              letterSpacing: kicker.length > 44 ? 4 : 6,
              color: SOFT,
              textTransform: "uppercase",
            }}
          >
            {kicker}
          </div>
          <div style={{ display: "flex", width: 120, height: 1, backgroundColor: "rgba(255,255,255,0.35)", marginTop: 22 }} />
          <div
            style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 22, fontFamily: "Cinzel", fontSize: titleSize, lineHeight: 1.12, color: INK }}
          >
            {title}
          </div>
          <div style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 8, fontFamily: "Cinzel", fontSize: subtitleSize, color: "#c3cee4" }}>
            {subtitle}
          </div>

          <div style={{ display: "flex", flexDirection: "column", width: "100%", marginTop: 22 }}>
            <Card big="28 a 66" text="**conversas no WhatsApp por mês** com R$ 1.000 em anúncios, na nossa estimativa" />
            <Card big="R$ 5,08" bigSize={66} text="por conversa num cliente da Legado: **1.261 conversas** de junho a setembro" />
            <Card big="100%" text="dos números num **painel só seu**: quanto investiu, quantas pessoas chamaram e o custo de cada conversa" />
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              width: "100%",
              marginTop: 46,
              padding: "42px 40px 28px",
              borderRadius: 14,
              border: "1px solid rgba(210, 218, 235, 0.55)",
              backgroundImage: "linear-gradient(135deg, rgba(40, 70, 130, 0.35), rgba(20, 38, 82, 0.25))",
              position: "relative",
            }}
          >
            <div
              style={{
                position: "absolute",
                top: -26,
                display: "flex",
                padding: "10px 30px",
                borderRadius: 999,
                backgroundImage: "linear-gradient(90deg, #c4cad6, #f6f7fa 50%, #c4cad6)",
                fontFamily: "Cinzel",
                fontSize: 27,
                letterSpacing: 2,
                color: "#0b1838",
              }}
            >
              Condição especial em dezembro
            </div>
            <div style={{ display: "flex", justifyContent: "center", textAlign: "center", fontSize: 26, fontWeight: 600, lineHeight: 1.4, color: INK }}>
              Fechando agora, estruturamos a campanha ainda este mês e vocês começam 2027 com tudo no ar.
            </div>
          </div>
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              textAlign: "center",
              marginTop: "auto",
              padding: "0 6px",
              fontSize: 15,
              lineHeight: 1.45,
              color: MUTED,
            }}
          >
            Conversas: estimativa da Legado com base no custo médio de R$ 15 a R$ 35 por conversa em campanhas de mensagens; resultados variam e não são garantidos. R$ 5,08: campanhas de um cliente da Legado de junho a setembro; resultados anteriores não garantem resultados futuros.
          </div>
        </div>

      </div>
    ),
    {
      ...PROSPECT_CARD_SIZE,
      fonts: [
        { name: "Cinzel", data: a.cinzel, weight: 700, style: "normal" },
        { name: "Montserrat", data: a.regular, weight: 400, style: "normal" },
        { name: "Montserrat", data: a.semibold, weight: 600, style: "normal" },
        { name: "Montserrat", data: a.bold, weight: 700, style: "normal" },
      ],
    }
  );
}
