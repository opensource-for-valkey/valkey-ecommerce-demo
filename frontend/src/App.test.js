import { render, screen } from '@testing-library/react';
// The headers use the select2 jQuery plugin. Under Jest (CommonJS) its module exports a
// factory that has to be called to attach it to jQuery.
import select2 from 'select2/dist/js/select2.min.js';
import App from './App';
import { ShopProvider } from './helper/shop';

// Smoke test: the home page renders with the Valkey logo. The catalog fetch is stubbed
// with an empty catalog, so product sections show their loading placeholders.
select2();

beforeEach(() => {
  window.scrollTo = jest.fn();
  global.fetch = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve([]) }));
});

test('renders the home page with the Valkey logo', () => {
  render(
    <ShopProvider>
      <App />
    </ShopProvider>,
  );
  expect(screen.getAllByAltText('Valkey').length).toBeGreaterThan(0);
});
