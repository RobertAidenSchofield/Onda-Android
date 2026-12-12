import { t } from '@lingui/core/macro';
import { Select } from '@aiostreams/ui/select';
import { dayLabel } from '@/lib/format';

const DAY_MS = 86_400_000;
/** The days ahead the guide offers, as far as servers keep programmes. */
const GUIDE_DAYS = 7;

export const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);

export function dayName(offset: number, dayStart: number): string {
  if (offset === 0) return t`Today`;
  if (offset === 1) return t`Tomorrow`;
  if (offset === -1) return t`Yesterday`;
  return dayLabel(new Date(dayStart).toISOString());
}

/** Days from today the guide covers, by the server's range where it has one. */
export function dayOffsets(
  today: number,
  range: { from: number; to: number } | undefined
): number[] {
  const count = (from: number, to: number) => Math.round((to - from) / DAY_MS);
  const back =
    range && range.from < today ? count(midnight(range.from), today) : 0;
  const ahead = range && range.to > today ? count(today, range.to) : GUIDE_DAYS;
  return Array.from({ length: back + ahead }, (_, i) => i - back);
}

export function DayPicker({
  days,
  value,
  onChange,
}: {
  days: { value: number; label: string }[];
  value: number;
  onChange(offset: number): void;
}) {
  return (
    <div className="w-44">
      <Select
        data-ui="live-day-picker"
        aria-label={t`Day`}
        className="rounded-full"
        options={days.map((d) => ({ value: String(d.value), label: d.label }))}
        value={String(value)}
        onValueChange={(next) => next && onChange(Number(next))}
      />
    </div>
  );
}
