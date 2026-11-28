export const APP_TZ = 'Asia/Kolkata';

/** Format a UTC date for display in IST. Storage always stays UTC. */
export const formatIST = (
  d: Date,
  opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
) => new Intl.DateTimeFormat('en-IN', { timeZone: APP_TZ, ...opts }).format(d);

/** Today's calendar date in IST as YYYY-MM-DD (for attendance and due dates). */
export const todayIST = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ }).format(new Date());
