import { Fragment } from "react";

const URL_RE = /https:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g;

export function extractLinks(text: string | null | undefined): string[] {
  return text ? Array.from(text.matchAll(URL_RE), (m) => m[0]) : [];
}

/** "Drive", "Docs", "Sheets", "Slides" for Google links; the hostname otherwise. */
export function linkLabel(url: string) {
  try {
    const u = new URL(url);
    if (u.hostname === "drive.google.com") return "Google Drive";
    if (u.hostname === "docs.google.com") {
      if (u.pathname.startsWith("/spreadsheets")) return "Google Sheets";
      if (u.pathname.startsWith("/presentation")) return "Google Slides";
      if (u.pathname.startsWith("/forms")) return "Google Forms";
      return "Google Docs";
    }
    return u.hostname.replace(/^www\./, "");
  } catch {
    return "Link";
  }
}

export const isGoogle = (url: string) => /^https:\/\/(drive|docs)\.google\.com\//.test(url);

/** Text with https links made clickable (opened in a new tab). Only https is linked. */
export function Linkify({ text }: { text: string }) {
  const parts: (string | { url: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    parts.push({ url: m[0] });
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return (
    <>
      {parts.map((p, i) =>
        typeof p === "string" ? <Fragment key={i}>{p}</Fragment> : (
          <a key={i} href={p.url} target="_blank" rel="noopener noreferrer"
            className="break-all font-medium text-blue-700 underline decoration-blue-300 underline-offset-2 hover:decoration-blue-700">
            {isGoogle(p.url) && <span className="mr-1 rounded bg-blue-50 px-1 py-px text-[11px] font-bold text-blue-800 no-underline">{linkLabel(p.url)}</span>}
            {p.url}
          </a>
        ),
      )}
    </>
  );
}
