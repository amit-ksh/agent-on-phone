import { useEffect, useMemo, useRef, useState } from 'react';
import { Popover as RPopover } from 'radix-ui';
import { Command } from 'cmdk';
import { Check, ChevronDown } from 'lucide-react';
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/min';

/* Imported from '@pah/ui/phone', not the main entry, so pages without a phone field don't load the number rules. */

const names = new Intl.DisplayNames(['en'], { type: 'region' });
const COUNTRIES = getCountries()
  .map((code) => ({ code, name: names.of(code) ?? code, dial: `+${getCountryCallingCode(code)}` }))
  .sort((a, b) => a.name.localeCompare(b.name));
const byCode = new Map(COUNTRIES.map((c) => [c.code, c]));
const searchValue = (c: (typeof COUNTRIES)[number]) => `${c.name} ${c.code} ${c.dial}`;

/** Plain matching (cmdk's default is fuzzy, so "india" would also find Trinidad): names that start with it come first. */
function match(value: string, search: string) {
  const v = value.toLowerCase();
  const s = search.trim().toLowerCase();
  return v.startsWith(s) ? 1 : v.includes(` ${s}`) ? 0.8 : v.includes(s) ? 0.4 : 0;
}

/** The digits after the country code, spaced the way that country writes them. */
const local = (p: { formatInternational(): string }) => p.formatInternational().replace(/^\+\d+\s*/, '');

/** "+14155550134" → "+1 415 555 0134"; anything that isn't a phone number is returned as it is. */
export const formatPhone = (e164: string) => parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;

type Flags = Record<string, string>;
let flags: Flags | undefined;

/** Flag images, loaded once as one small file. Not emoji: Windows shows those as two letters. */
function useFlags() {
  const [loaded, setLoaded] = useState(flags);
  useEffect(() => {
    if (loaded) return;
    let live = true;
    import('country-flag-icons/string/3x2').then((m) => { flags = m as unknown as Flags; if (live) setLoaded(flags); }, () => {});
    return () => { live = false; };
  }, [loaded]);
  return loaded;
}
/** Decorative: the country's name or code is always written next to it. */
const Flag = ({ svg }: { svg?: string }) => <span className="flag" aria-hidden="true">{svg && <img src={`data:image/svg+xml,${encodeURIComponent(svg)}`} alt="" />}</span>;

function guessCountry(): CountryCode {
  const region = new Intl.Locale(navigator.language).region as CountryCode | undefined;
  return region && byCode.has(region) ? region : 'US';
}

/**
 * Phone number with a searchable country picker. Pasting or autofilling a full number ("+91 98…") picks the
 * country by itself. Reports the number as E.164, or null while it isn't a valid number for the country.
 */
export function PhoneInput({ defaultValue, onChange, autoFocus, ...field }: {
  defaultValue?: string; onChange: (e164: string | null) => void; autoFocus?: boolean;
  id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean;
}) {
  const start = useMemo(() => parsePhoneNumberFromString(defaultValue ?? ''), [defaultValue]);
  const [country, setCountry] = useState<CountryCode>(() => start?.country ?? guessCountry());
  const [text, setText] = useState(() => (start ? local(start) : ''));
  const [open, setOpen] = useState(false);
  const svg = useFlags();
  const input = useRef<HTMLInputElement>(null);
  const picked = useRef(false);
  const chosen = byCode.get(country)!;

  const update = (nextText: string, nextCountry: CountryCode) => {
    const p = parsePhoneNumberFromString(nextText, nextCountry);
    const full = nextText.trim().startsWith('+') && p?.country && p.isValid();
    setCountry(full ? p.country! : nextCountry);
    setText(full ? local(p) : nextText);
    onChange(p?.isValid() ? p.number : null);
  };

  return (
    <div className="input-group phone-input" data-invalid={field['aria-invalid'] || undefined}>
      <RPopover.Root open={open} onOpenChange={setOpen} modal>
        <RPopover.Trigger className="phone-country" aria-label={`Country: ${chosen.name}, ${chosen.dial}`}>
          <Flag svg={svg?.[country]} />
          <span className="num">{chosen.dial}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </RPopover.Trigger>
        <RPopover.Portal>
          <RPopover.Content className="popover country-list" align="start" sideOffset={8} collisionPadding={12} aria-label="Choose a country"
            // After picking a country the number comes next; closing without picking goes back to the button.
            onCloseAutoFocus={(e) => { if (picked.current) { e.preventDefault(); input.current?.focus(); } picked.current = false; }}>
            <Command label="Countries" filter={match} defaultValue={searchValue(chosen)}>
              <Command.Input placeholder="Search country or code" />
              <Command.List>
                <Command.Empty>No country found.</Command.Empty>
                {COUNTRIES.map((c) => (
                  <Command.Item key={c.code} value={searchValue(c)} onSelect={() => { picked.current = true; update(text, c.code); setOpen(false); }}>
                    <Flag svg={svg?.[c.code]} />
                    <span className="country-name">{c.name}</span>
                    {c.code === country && <><Check aria-hidden="true" /><span className="sr-only">(selected)</span></>}
                    <span className="num country-dial">{c.dial}</span>
                  </Command.Item>
                ))}
              </Command.List>
            </Command>
          </RPopover.Content>
        </RPopover.Portal>
      </RPopover.Root>
      <input ref={input} {...field} className="input num" type="tel" inputMode="tel" autoComplete="tel" autoFocus={autoFocus} value={text}
        onChange={(e) => update(e.target.value, country)}
        onBlur={() => { const p = parsePhoneNumberFromString(text, country); if (p?.isValid()) setText(local(p)); }} />
    </div>
  );
}
