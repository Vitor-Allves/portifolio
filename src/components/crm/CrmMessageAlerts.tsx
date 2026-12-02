"use client";

// Avisos de mensagem (asked by Vitor, dez/2026): when a WhatsApp message
// arrives that is mine to answer (my lead, a conversation I'm attending, or
// a new lead nobody took yet), the CRM shows a pop-up on any screen, plays a
// short sound (it can be turned off) and, with the tab in the background, a
// browser notification (after the person allows it). The tab's title carries
// the number of unread conversations, like "(3) CRM". Nothing works with the
// CRM closed: the page asks the server every few seconds while it's open.

import { useCallback, useEffect, useRef, useState } from "react";
import type { CrmMessageAlert } from "@/lib/crm-types";
import { CRM_BTN_OUTLINE, CRM_BTN_PRIMARY, CRM_LINK_BTN, CRM_POPOVER } from "./crm-styles";

const POLL_MS = 10_000;
const SHOW_MS = 12_000;
const MAX_TOASTS = 4;
const SOUND_KEY = "crm-alert-sound";
const ASKED_KEY = "crm-alert-asked";
const PREFS_EVENT = "crm-alert-prefs";

type Permission = "default" | "granted" | "denied" | "unsupported";
type Toast = { contactId: string; name: string; preview: string; count: number; shownAt: number | null };

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private window / blocked storage: the choice lasts until the page closes.
  }
  window.dispatchEvent(new Event(PREFS_EVENT));
}
function permissionNow(): Permission {
  return typeof window !== "undefined" && "Notification" in window ? (Notification.permission as Permission) : "unsupported";
}
const soundOn = () => readStorage(SOUND_KEY) !== "off";

/**
 * Follows the notification permission and the sound choice (changed here or
 * in another part of the page). `fromStart`: read them on the first render —
 * only for what's never in the server's HTML (the bell's popover).
 */
function usePrefs(fromStart = false) {
  const [permission, setPermission] = useState<Permission>(() => (fromStart ? permissionNow() : "unsupported"));
  const [sound, setSound] = useState(() => (fromStart ? soundOn() : true));
  const [asked, setAsked] = useState(() => (fromStart ? readStorage(ASKED_KEY) === "1" : true));
  useEffect(() => {
    const sync = () => {
      setPermission(permissionNow());
      setSound(soundOn());
      setAsked(readStorage(ASKED_KEY) === "1");
    };
    sync();
    window.addEventListener(PREFS_EVENT, sync);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener(PREFS_EVENT, sync);
      window.removeEventListener("focus", sync);
    };
  }, []);
  return { permission, sound, asked };
}

async function askPermission(): Promise<void> {
  if (!("Notification" in window)) return;
  try {
    await Notification.requestPermission();
  } finally {
    writeStorage(ASKED_KEY, "1");
  }
}

// A short two-note chime made on the spot (no audio file). Browsers only let
// a page play sound after the person has clicked or typed on it.
let audio: AudioContext | null = null;
function unlockAudio() {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    audio ??= new AC();
    if (audio.state === "suspended") void audio.resume();
  } catch {
    audio = null;
  }
}
function chime() {
  if (!audio || audio.state !== "running") return;
  const t = audio.currentTime;
  [880, 1318.5].forEach((freq, i) => {
    const osc = audio!.createOscillator();
    const gain = audio!.createGain();
    const at = t + i * 0.13;
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
    osc.connect(gain).connect(audio!.destination);
    osc.start(at);
    osc.stop(at + 0.3);
  });
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export default function CrmMessageAlerts({
  openContactId,
  unreadConversations,
  onOpen,
}: {
  /** The conversation on screen now: no pop-up for it. */
  openContactId: string | null;
  /** Unread conversations (the Conversas badge): goes in the tab's title. */
  unreadConversations: number;
  onOpen: (contactId: string) => void;
}) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const { permission, asked } = usePrefs();
  const cursor = useRef<number | null>(null);
  const seen = useRef<Set<string>>(new Set());
  const busy = useRef(false);
  const openRef = useRef(openContactId);
  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    openRef.current = openContactId;
    onOpenRef.current = onOpen;
  });

  const arrived = useCallback((alerts: CrmMessageAlert[]) => {
    const visible = document.visibilityState === "visible";
    const away = !visible || !document.hasFocus();
    const fresh = alerts.filter((a) => {
      if (seen.current.has(a.id)) return false;
      seen.current.add(a.id);
      // Already reading this conversation.
      return !(visible && openRef.current === a.contactId);
    });
    if (fresh.length === 0) return;
    if (seen.current.size > 500) seen.current = new Set([...seen.current].slice(-200));

    const byContact = new Map<string, { name: string; preview: string; count: number }>();
    for (const a of fresh) {
      const prev = byContact.get(a.contactId);
      byContact.set(a.contactId, { name: a.contactName, preview: a.preview, count: (prev?.count ?? 0) + 1 });
    }
    setToasts((list) => {
      let next = [...list];
      for (const [contactId, m] of byContact) {
        const old = next.find((t) => t.contactId === contactId);
        next = next.filter((t) => t.contactId !== contactId);
        next.unshift({ contactId, name: m.name, preview: m.preview, count: (old?.count ?? 0) + m.count, shownAt: visible ? Date.now() : null });
      }
      return next.slice(0, MAX_TOASTS);
    });
    if (soundOn()) chime();
    if (away && permissionNow() === "granted") {
      for (const [contactId, m] of byContact) {
        try {
          const n = new Notification(m.name, {
            body: m.count > 1 ? `${m.count} mensagens novas · ${m.preview}` : m.preview,
            tag: `crm-msg-${contactId}`,
            icon: "/icon.png",
          });
          n.onclick = () => {
            window.focus();
            onOpenRef.current(contactId);
            setToasts((list) => list.filter((t) => t.contactId !== contactId));
            n.close();
          };
        } catch {
          // Some browsers only notify from a service worker (Android): the pop-up stays.
        }
      }
    }
  }, []);

  // Ask the server every few seconds while the CRM is open.
  useEffect(() => {
    let stop = false;
    async function check() {
      if (busy.current || stop) return;
      busy.current = true;
      try {
        const qs = cursor.current === null ? "" : `?after=${cursor.current}`;
        const res = await fetch(`/api/crm/alerts/messages/${qs}`, { cache: "no-store" });
        if (res.ok) {
          const body = (await res.json()) as { cursor: number; alerts: CrmMessageAlert[] };
          if (!stop) {
            cursor.current = body.cursor;
            if (body.alerts.length > 0) arrived(body.alerts);
          }
        }
      } catch {
        // Offline for a moment: the next check catches up (within 15 minutes).
      } finally {
        busy.current = false;
      }
    }
    void check();
    const timer = setInterval(() => void check(), POLL_MS);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [arrived]);

  // The pop-ups count their time only while someone can see them.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      setToasts((list) => {
        const next = list.map((t) => (t.shownAt === null ? { ...t, shownAt: now } : t)).filter((t) => now - (t.shownAt ?? now) < SHOW_MS);
        return next.length === list.length && next.every((t, i) => t === list[i]) ? list : next;
      });
    };
    const timer = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  // Sound needs a first click or key on the page.
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  // "(3) CRM" in the tab.
  const baseTitle = useRef<string | null>(null);
  useEffect(() => {
    baseTitle.current ??= document.title.replace(/^\(\d+\+?\)\s*/, "");
    document.title = unreadConversations > 0 ? `(${unreadConversations > 99 ? "99+" : unreadConversations}) ${baseTitle.current}` : baseTitle.current;
  }, [unreadConversations]);
  useEffect(
    () => () => {
      if (baseTitle.current !== null) document.title = baseTitle.current;
    },
    []
  );

  const close = (contactId: string) => setToasts((list) => list.filter((t) => t.contactId !== contactId));
  const pause = (contactId: string, paused: boolean) =>
    setToasts((list) => list.map((t) => (t.contactId === contactId ? { ...t, shownAt: paused ? null : Date.now() } : t)));
  const showAsk = permission === "default" && !asked;

  if (toasts.length === 0 && !showAsk) return null;
  return (
    <div className="fixed z-[55] top-[68px] left-3 right-3 sm:left-auto sm:right-5 sm:w-[340px] flex flex-col gap-2 pointer-events-none">
      {showAsk && (
        <div role="region" aria-label="Ativar avisos de mensagem" className={`${CRM_POPOVER} pointer-events-auto p-3`}>
          <p className="text-[12.5px] text-crm-text">Quer um aviso no computador quando chegar mensagem, mesmo com o CRM em segundo plano?</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => void askPermission()} className={`${CRM_BTN_PRIMARY} !py-1.5 !text-[12px]`}>
              Ativar notificações
            </button>
            <button type="button" onClick={() => writeStorage(ASKED_KEY, "1")} className={`${CRM_BTN_OUTLINE} !py-1.5 !text-[12px]`}>
              Agora não
            </button>
          </div>
        </div>
      )}
      {toasts.length > 0 && (
        <section aria-label="Mensagens novas" aria-live="polite" className="flex flex-col gap-2">
          {toasts.map((t) => (
            <article
              key={t.contactId}
              aria-label={`Mensagem de ${t.name}`}
              onMouseEnter={() => pause(t.contactId, true)}
              onMouseLeave={() => pause(t.contactId, false)}
              className={`${CRM_POPOVER} crm-toast-in pointer-events-auto relative flex items-start gap-3 p-3 pr-8`}
            >
              <span aria-hidden="true" className="h-9 w-9 shrink-0 rounded-full bg-crm-accent/[0.12] text-crm-accent text-[12.5px] font-semibold inline-flex items-center justify-center">
                {initials(t.name)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold truncate">{t.name}</p>
                <p className="text-[12px] text-crm-dim line-clamp-2 break-words">
                  {t.count > 1 && <span className="font-semibold text-crm-text">{t.count} mensagens · </span>}
                  {t.preview}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    close(t.contactId);
                    onOpen(t.contactId);
                  }}
                  className={`${CRM_LINK_BTN} mt-1`}
                >
                  Abrir conversa
                </button>
              </div>
              <button
                type="button"
                onClick={() => close(t.contactId)}
                aria-label={`Fechar aviso de ${t.name}`}
                className="absolute top-2 right-2.5 text-crm-faint hover:text-crm-text text-[16px] leading-none"
              >
                ×
              </button>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}

/** "Avisos de mensagem" in the bell: the browser notification and the sound. */
export function CrmAlertSettings() {
  const { permission, sound } = usePrefs(true);
  return (
    <section aria-label="Avisos de mensagem nova" className="px-4 py-2.5 space-y-1.5 text-[12px]">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-crm-faint">Avisos de mensagem nova</h3>
      <div className="flex items-center justify-between gap-2">
        <span className="text-crm-dim">Notificação no computador</span>
        {permission === "granted" ? (
          <span className="text-crm-green font-semibold">Ativada</span>
        ) : permission === "default" ? (
          <button type="button" onClick={() => void askPermission()} className={CRM_LINK_BTN}>
            Ativar
          </button>
        ) : permission === "denied" ? (
          <span className="text-crm-faint text-right">Bloqueada: libere nas configurações do site, no navegador</span>
        ) : (
          <span className="text-crm-faint">Este navegador não mostra</span>
        )}
      </div>
      <label className="flex items-center justify-between gap-2 cursor-pointer">
        <span className="text-crm-dim">Tocar um som</span>
        <input
          type="checkbox"
          checked={sound}
          onChange={(e) => {
            writeStorage(SOUND_KEY, e.target.checked ? "on" : "off");
            if (e.target.checked) {
              unlockAudio();
              chime();
            }
          }}
          aria-label="Tocar um som quando chegar mensagem"
        />
      </label>
    </section>
  );
}
