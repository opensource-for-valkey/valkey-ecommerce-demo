import { useSyncExternalStore } from 'react';

// Mock sign-in for the demo shop. Accounts live in this browser's localStorage; nothing is sent
// to a server. Passwords are still never stored in plain text: each account keeps a random salt and
// a PBKDF2-SHA-256 hash, the same shape a real backend would keep (feature 01, user authentication).
const USERS_KEY = 'valkey-shop:users:v1';
const SESSION_KEY = 'valkey-shop:session:v1';
const ITERATIONS = 100_000;
const REMEMBER_DAYS = 30;
const SESSION_HOURS = 12; // without "Remember me" the session also ends when the tab closes
export const MAX_FAILURES = 5;
export const LOCKOUT_SECONDS = 30;
export const MIN_PASSWORD = 8;

export const DEMO_USER = { email: 'demo@valkeymarket.example', password: 'valkey-demo', firstName: 'Alex', lastName: 'Rivera' };

const failures = new Map(); // email -> { count, lockedUntil }; in memory, like a Valkey INCR + EXPIRE counter

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const normalize = (email) => String(email ?? '').trim().toLowerCase();
export const validEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email ?? '').trim());

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256));
}

// Compare without stopping at the first different character.
function sameHash(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function readJson(storage, key, fallback) {
  try {
    const v = JSON.parse(storage.getItem(key) ?? 'null');
    return v && typeof v === 'object' ? v : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(storage, key, value) {
  try {
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage disabled: the change lasts for this page view.
  }
}

const readUsers = () => readJson(window.localStorage, USERS_KEY, {});

function readSession() {
  const now = Date.now();
  for (const storage of [window.sessionStorage, window.localStorage]) {
    const s = readJson(storage, SESSION_KEY, null);
    if (s && typeof s.email === 'string' && s.expiresAt > now && readUsers()[s.email]) {
      const u = readUsers()[s.email];
      return { email: s.email, firstName: u.firstName, lastName: u.lastName };
    }
  }
  return null;
}

let session = readSession();
const listeners = new Set();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const getSession = () => session;
export const useSession = () => useSyncExternalStore(subscribe, getSession);

// Other tabs signing in or out.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === SESSION_KEY || e.key === USERS_KEY) {
      session = readSession();
      notify();
    }
  });
}

function startSession(email, remember) {
  const user = readUsers()[email];
  const ms = remember ? REMEMBER_DAYS * 86_400_000 : SESSION_HOURS * 3_600_000;
  writeJson(window.localStorage, SESSION_KEY, null);
  writeJson(window.sessionStorage, SESSION_KEY, null);
  writeJson(remember ? window.localStorage : window.sessionStorage, SESSION_KEY, { email, expiresAt: Date.now() + ms });
  session = { email, firstName: user.firstName, lastName: user.lastName };
  notify();
  return session;
}

async function createUser({ email, password, firstName, lastName }) {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await hashPassword(password, salt);
  const users = readUsers();
  users[email] = { firstName: firstName.trim(), lastName: (lastName ?? '').trim(), salt, hash, createdAt: Date.now() };
  writeJson(window.localStorage, USERS_KEY, users);
}

// Returns { ok: true, session } or { ok: false, error, field? }.
export async function register({ email, password, firstName, lastName, remember = true }) {
  const e = normalize(email);
  if (!String(firstName ?? '').trim()) return { ok: false, field: 'firstName', error: 'Enter your first name.' };
  if (!validEmail(e)) return { ok: false, field: 'email', error: 'Enter a valid email address.' };
  if (String(password ?? '').length < MIN_PASSWORD) return { ok: false, field: 'password', error: `Use at least ${MIN_PASSWORD} characters for your password.` };
  if (readUsers()[e]) return { ok: false, field: 'email', error: 'An account with this email already exists. Log in instead.' };
  await createUser({ email: e, password, firstName, lastName });
  return { ok: true, session: startSession(e, remember), created: true };
}

export async function signIn({ email, password, remember = false }, now = Date.now()) {
  const e = normalize(email);
  const f = failures.get(e);
  if (f?.lockedUntil > now) {
    return { ok: false, locked: true, error: `Too many attempts. Try again in ${Math.ceil((f.lockedUntil - now) / 1000)} seconds.` };
  }
  // The demo account is created the first time someone signs in with it.
  if (e === DEMO_USER.email && !readUsers()[e]) await createUser(DEMO_USER);
  const user = readUsers()[e];
  const ok = user ? sameHash(await hashPassword(String(password ?? ''), user.salt), user.hash) : false;
  if (!ok) {
    const count = (f && f.lockedUntil <= now && f.lockedUntil ? 0 : f?.count ?? 0) + 1;
    const lockedUntil = count >= MAX_FAILURES ? now + LOCKOUT_SECONDS * 1000 : 0;
    failures.set(e, { count: lockedUntil ? 0 : count, lockedUntil });
    // Same message for unknown email and wrong password, so the form doesn't reveal who has an account.
    return lockedUntil
      ? { ok: false, locked: true, error: `Too many attempts. Try again in ${LOCKOUT_SECONDS} seconds.` }
      : { ok: false, error: 'Email or password is incorrect.', attemptsLeft: MAX_FAILURES - count };
  }
  failures.delete(e);
  return { ok: true, session: startSession(e, remember) };
}

export function signOut() {
  writeJson(window.localStorage, SESSION_KEY, null);
  writeJson(window.sessionStorage, SESSION_KEY, null);
  session = null;
  notify();
}

// Test helper: forget every account, session and lockout.
export function resetAuth() {
  writeJson(window.localStorage, USERS_KEY, null);
  signOut();
  failures.clear();
}
