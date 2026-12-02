/** The times Mail offers for snoozing, scheduling and following up. */

const at = (date: Date, hour: number) => {
  const copy = new Date(date);
  copy.setHours(hour, 0, 0, 0);
  return copy;
};

export function laterToday() {
  const now = new Date();
  const evening = at(now, 18);
  if (evening.getTime() > now.getTime() + 60_000) return evening;
  return new Date(now.getTime() + 3 * 60 * 60 * 1000);
}

export function tomorrowMorning() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return at(date, 8);
}

export function nextWeek() {
  const date = new Date();
  date.setDate(date.getDate() + ((8 - date.getDay()) % 7 || 7));
  return at(date, 8);
}

export function thisEvening() {
  const now = new Date();
  const evening = at(now, 17);
  return evening.getTime() > now.getTime() ? evening : tomorrowMorning();
}

/** A value for a datetime-local field, one hour from now. */
export function anHourFromNow() {
  const date = new Date(Date.now() + 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
