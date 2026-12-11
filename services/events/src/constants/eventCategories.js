// Single source of truth for event categories.
// When adding one, also add a migration that updates the events_category_check constraint.
export const EVENT_CATEGORIES = /** @type {const} */ ([
  'music',
  'comedy',
  'theatre',
  'dance',
  'circus',
  'gallery',
  'rally',
  'sports',
  'festival',
  'conference',
  'cinema',
  'family',
  'other',
]);

export const EVENT_STATUSES = /** @type {const} */ (['draft', 'published', 'finished', 'cancelled']);
