/** When something chosen now ends. null: it stays until changed. */
export type EndChoice = '30m' | '1h' | '2h' | '4h' | 'today' | 'tomorrow' | 'week' | 'never';

export const END_LABEL: Record<EndChoice, string> = {
  '30m': '30 minutes',
  '1h': '1 hour',
  '2h': '2 hours',
  '4h': '4 hours',
  today: 'Today',
  tomorrow: 'Until tomorrow morning',
  week: 'This week',
  never: "Don't clear",
};

export function endOf(choice: EndChoice, now = new Date()): string | null {
  const minutes = { '30m': 30, '1h': 60, '2h': 120, '4h': 240 }[choice as '30m'];
  if (minutes) return new Date(now.getTime() + minutes * 60_000).toISOString();
  const day = new Date(now);
  if (choice === 'today') day.setHours(23, 59, 59, 0);
  else if (choice === 'tomorrow') {
    // After midnight, "tomorrow morning" is the one that is coming.
    if (day.getHours() >= 5) day.setDate(day.getDate() + 1);
    day.setHours(9, 0, 0, 0);
  } else if (choice === 'week') {
    day.setDate(day.getDate() + ((7 - day.getDay()) % 7));
    day.setHours(23, 59, 59, 0);
  } else return null;
  return day.toISOString();
}

export interface StatusPreset {
  emoji: string;
  text: string;
  ends: EndChoice;
}

export const STATUS_PRESETS: StatusPreset[] = [
  { emoji: '📅', text: 'In a meeting', ends: '1h' },
  { emoji: '🍽️', text: 'Lunch break', ends: '1h' },
  { emoji: '🕌', text: 'Prayer break', ends: '30m' },
  { emoji: '🚗', text: 'Commuting', ends: '30m' },
  { emoji: '🏡', text: 'Working remotely', ends: 'today' },
  { emoji: '🤒', text: 'Out sick', ends: 'today' },
  { emoji: '🌴', text: 'On leave', ends: 'never' },
];

export const STATUS_EMOJI = [
  '💬', '📅', '🎧', '🍽️', '☕', '🕌', '🚗', '🏡', '🤒', '🌴', '✈️', '🏃',
  '💻', '🧠', '📞', '📝', '🛠️', '🐛', '🚀', '🔥', '⏳', '⛔', '🎯', '📚',
  '🎉', '🙂', '😴', '🤔', '💪', '👀', '❤️', '✅',
];

/** Focus mode: a status others see, with notifications paused for as long. */
export const FOCUS = { emoji: '🎯', text: 'Focusing' };
export const FOCUS_CHOICES: EndChoice[] = ['30m', '1h', '2h', '4h', 'tomorrow'];
export const PAUSE_CHOICES: EndChoice[] = ['30m', '1h', '2h', '4h', 'tomorrow'];
export const CLEAR_CHOICES: EndChoice[] = ['never', '30m', '1h', '4h', 'today', 'week'];
