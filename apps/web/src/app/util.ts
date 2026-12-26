export const timeAgo = (iso: string) => {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 0) { const m = Math.round(-s / 60); return m < 60 ? `in ${m} min` : `in ${Math.round(m / 60)} h`; }
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
};
export const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
/** First name, or '' while the user hasn't set one (the server's placeholder is "there"). */
export const firstName = (n?: string) => { const f = n?.trim().split(' ')[0] ?? ''; return f === 'there' ? '' : f; };
export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
/** 'recipient_email' → 'Recipient email'. */
export const plainKey = (key: string) => { const t = key.replace(/_cents$/, ' in cents').replace(/[_.]/g, ' ').trim(); return t ? t[0]!.toUpperCase() + t.slice(1) : key; };
/** Saves text as a file on the user's device. */
export function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
