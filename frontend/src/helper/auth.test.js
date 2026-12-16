import { beforeEach, expect, test } from 'vitest';
import { DEMO_USER, LOCKOUT_SECONDS, MAX_FAILURES, getSession, register, resetAuth, signIn, signOut } from './auth';
import { safeNext } from './RequireAuth';

beforeEach(() => resetAuth());

test('register signs in and stores only a salted hash', async () => {
  const r = await register({ firstName: 'Sam', email: ' Sam@Example.com ', password: 'correct horse' });
  expect(r.ok).toBe(true);
  expect(getSession()).toMatchObject({ email: 'sam@example.com', firstName: 'Sam' });
  const stored = window.localStorage.getItem('valkey-shop:users:v1');
  expect(stored).not.toContain('correct horse');
  expect(JSON.parse(stored)['sam@example.com'].hash).toMatch(/^[0-9a-f]{64}$/);
});

test('register rejects short passwords, bad emails and duplicates', async () => {
  expect((await register({ firstName: 'A', email: 'a@b.co', password: 'short' })).field).toBe('password');
  expect((await register({ firstName: 'A', email: 'nope', password: 'longenough' })).field).toBe('email');
  await register({ firstName: 'A', email: 'a@b.co', password: 'longenough' });
  expect((await register({ firstName: 'B', email: 'A@B.CO', password: 'longenough' })).field).toBe('email');
});

test('sign in, wrong password and sign out', async () => {
  await register({ firstName: 'A', email: 'a@b.co', password: 'longenough' });
  signOut();
  expect(getSession()).toBeNull();
  const bad = await signIn({ email: 'a@b.co', password: 'wrong-pass' });
  expect(bad).toMatchObject({ ok: false, error: 'Email or password is incorrect.' });
  const unknown = await signIn({ email: 'who@b.co', password: 'longenough' });
  expect(unknown.error).toBe(bad.error);
  expect((await signIn({ email: 'a@b.co', password: 'longenough' })).ok).toBe(true);
});

test('demo account works on first sign-in', async () => {
  const r = await signIn({ email: DEMO_USER.email, password: DEMO_USER.password });
  expect(r.ok).toBe(true);
  expect(getSession().firstName).toBe('Alex');
});

test(`locks out after ${MAX_FAILURES} failures for ${LOCKOUT_SECONDS} s`, async () => {
  await register({ firstName: 'A', email: 'a@b.co', password: 'longenough' });
  signOut();
  const t = 1_800_000_000_000;
  let r;
  for (let i = 0; i < MAX_FAILURES; i++) r = await signIn({ email: 'a@b.co', password: 'nope-nope' }, t);
  expect(r.locked).toBe(true);
  expect((await signIn({ email: 'a@b.co', password: 'longenough' }, t + 1000)).locked).toBe(true);
  expect((await signIn({ email: 'a@b.co', password: 'longenough' }, t + LOCKOUT_SECONDS * 1000 + 1)).ok).toBe(true);
});

test('return targets stay on this site', () => {
  expect(safeNext('/orders?x=1')).toBe('/orders?x=1');
  expect(safeNext('//evil.example')).toBe('/profile');
  expect(safeNext('https://evil.example')).toBe('/profile');
  expect(safeNext('/\\evil.example')).toBe('/profile');
  expect(safeNext(null)).toBe('/profile');
});
