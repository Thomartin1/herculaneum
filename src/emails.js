export const cleanEmail = (e) => String(e ?? '').trim().toLowerCase();
export const isEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
