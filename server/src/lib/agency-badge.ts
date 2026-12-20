import type { AgencyBadge } from '@contracts/api-types';

const BADGE_COLORS = ['#F5C46B', '#9DB4F2', '#A7E3C4', '#F2A7A7', '#C9B6F2', '#F7D08A'];

export function agencyBadge(a: {
  id: string;
  slug: string;
  name: string;
  badgeUntil: Date | null;
  ratingAvg: number;
}): AgencyBadge {
  const initials = a.name
    .normalize('NFD')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');
  const hash = [...a.slug].reduce((value, char) => (value * 31 + (char.codePointAt(0) ?? 0)) >>> 0, 7);
  return {
    id: a.id,
    slug: a.slug,
    name: a.name,
    initials,
    color: BADGE_COLORS[hash % BADGE_COLORS.length],
    verified: !!a.badgeUntil && a.badgeUntil > new Date(),
    rating: Math.round(a.ratingAvg * 10) / 10,
  };
}
