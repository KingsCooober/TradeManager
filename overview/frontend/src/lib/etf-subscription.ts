import type { SourceMeta } from './backend';
import { type ETFChartPoint } from './national-team';
export type ETFSubscriptionPoint = {
 date: string; previous_date: string; shares: number | null; previous_shares: number | null;
 share_change: number | null; close: number | null; price_date: string; estimated_net: number | null; verification: string;
};
export type ETFSubscriptionSeries = {
 code: string; name: string; index: string; exchange: string; points: ETFSubscriptionPoint[];
 latest_price: number | null; change_percent: number | null; quote_time: string | null;
};
export type ETFSubscriptionDay = { date: string; previous_date: string; estimated_net: number | null; inflow: number | null; outflow: number | null; coverage: number; subscribed: number; redeemed: number };
export type ETFSubscriptionDashboard = {
 today_trial?: ETFSubscriptionTrial | null;
 start_date: string; source_date: string; source_generated_at: string | null; report_date: string;
 latest_date: string; latest_complete_date: string; expected: number;
 days: ETFSubscriptionDay[]; series: ETFSubscriptionSeries[];
 checks: Array<{ code: string; date: string; snapshot_shares: number | null; official_shares: number | null; status: string }>;
 warnings: string[];
};
export type ETFSubscriptionRange = { start: string; end: string };
export type ETFSubscriptionPeriod = '1m' | '3m' | '6m' | '1y' | 'custom';

export function subscriptionMonthsBefore(date: string, months: number): string {
 const [year, month, day] = date.split('-').map(Number);
 const last = new Date(Date.UTC(year, month - months, 0));
 last.setUTCDate(Math.min(day, last.getUTCDate()));
 return last.toISOString().slice(0, 10);
}

export function subscriptionRangeBounds(data: ETFSubscriptionDashboard): ETFSubscriptionRange {
 const end = data.latest_date || data.source_date;
 return { start: [data.start_date, subscriptionMonthsBefore(end, 12)].sort().at(-1)!, end };
}

export function subscriptionPresetRange(bounds: ETFSubscriptionRange, period: Exclude<ETFSubscriptionPeriod, 'custom'>): ETFSubscriptionRange {
 const months = { '1m': 1, '3m': 3, '6m': 6, '1y': 12 }[period];
 return { start: [bounds.start, subscriptionMonthsBefore(bounds.end, months)].sort().at(-1)!, end: bounds.end };
}

export function subscriptionRangeError(range: ETFSubscriptionRange, bounds: ETFSubscriptionRange): string {
 const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
 if (!validDate(range.start) || !validDate(range.end)) return '请选择完整的起止日期';
 if (range.start > range.end) return '开始日期不能晚于结束日期';
 if (range.start < subscriptionMonthsBefore(range.end, 12)) return '时间范围最长为 1 年';
 if (range.start < bounds.start || range.end > bounds.end) return `可选日期为 ${bounds.start} 至 ${bounds.end}`;
 return '';
}

// Filter before accumulating so amounts and gaps outside the selected interval
// cannot affect its total. Daily deltas retain their prior-disclosure baseline.
export function subscriptionWindow(data: ETFSubscriptionDashboard, range: ETFSubscriptionRange): ETFSubscriptionDashboard {
 const includes = (date: string) => date >= range.start && date <= range.end;
 const days = data.days.filter((day) => includes(day.date));
 return {
  ...data, start_date: range.start, latest_date: days.at(-1)?.date || '',
  latest_complete_date: days.filter((day) => day.estimated_net != null).at(-1)?.date || '', days,
  series: data.series.map((item) => ({ ...item, points: item.points.filter((point) => includes(point.date)) })),
  checks: data.checks.filter((check) => includes(check.date)),
 };
}
export function subscriptionChartPoints(data: ETFSubscriptionDashboard, code: string, cumulative: boolean): ETFChartPoint[] {
 const individual = new Map(data.series.find((item) => item.code === code)?.points.map((item) => [item.date, item.estimated_net]) || []);
 let total: number | null = 0;
 return data.days.filter((day) => code !== 'pool' || !data.latest_complete_date || day.date <= data.latest_complete_date).map((day) => {
  const value = code === 'pool' ? day.estimated_net : individual.get(day.date) ?? null;
  if (value == null || !Number.isFinite(value)) total = null;
  else if (total != null) total += value;
  return { time: day.date, net: cumulative ? total : value, coverage: code === 'pool' ? `${day.coverage}/${data.expected}` : undefined };
 });
}
export function subscriptionWindowNet(data: ETFSubscriptionDashboard): number | null {
 const days = data.days.filter((day) => data.latest_complete_date && day.date <= data.latest_complete_date);
 if (!days.length || days.some((day) => day.estimated_net == null || !Number.isFinite(day.estimated_net))) return null;
 return days.reduce((sum, day) => sum + day.estimated_net!, 0);
}

export type ETFSubscriptionTrialItem = {
 code: string; name: string; share_date: string; shares: number | null; previous_shares: number | null;
 share_change: number | null; price: number | null; quote_time: string | null; estimated_net: number | null; status: string;
};
export type ETFSubscriptionTrial = {
 date: string; previous_date: string; expected: number; share_coverage: number; baseline_coverage: number;
 price_coverage: number; coverage: number; estimated_net: number | null; covered_net: number | null; status: string;
 items: ETFSubscriptionTrialItem[];
};
export function subscriptionTrialStatus(trial: ETFSubscriptionTrial, meta: SourceMeta, now = Date.now()): string {
 const local = new Date(now + 8 * 60 * 60 * 1000);
 if (trial.date !== local.toISOString().slice(0, 10)) return '历史试算，非今日';
 if (meta.stale) return '缓存试算，等待刷新';
 const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
 const weekday = local.getUTCDay();
 const trading = weekday > 0 && weekday < 6 && ((minute >= 570 && minute <= 690) || (minute >= 780 && minute <= 900));
 const expired = trial.items.some((item) => {
  if (item.estimated_net == null) return false;
  const stamp = item.quote_time ? Date.parse(item.quote_time) : NaN;
  if (!Number.isFinite(stamp) || stamp > now + 60_000) return true;
  const quoteLocal = new Date(stamp + 8 * 60 * 60 * 1000);
  if (quoteLocal.toISOString().slice(0, 10) !== trial.date) return true;
  const sourceMinute = quoteLocal.getUTCHours() * 60 + quoteLocal.getUTCMinutes();
  if (trading) return now - stamp > 180_000;
  if (minute > 900) return sourceMinute < 900;
  if (minute > 690 && minute < 780) return sourceMinute < 685;
  return true;
 });
 if (expired) return '试算价格已过期，等待刷新';
 return trial.status;
}
