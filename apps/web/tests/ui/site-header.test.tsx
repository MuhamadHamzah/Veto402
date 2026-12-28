// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SiteHeader } from '@/components/LandingMotion';

afterEach(cleanup);

it('takes the section out of the address after a click on its link, and nothing else', async () => {
  window.history.replaceState(null, '', '/attack?from=test');
  render(<SiteHeader />);
  window.location.hash = 'add-rule';
  await waitFor(() => expect(window.location.hash).toBe(''));
  expect(window.location.pathname + window.location.search).toBe('/attack?from=test');
});

it('takes it out after a visitor came from another page too, and only then scrolls smoothly', () => {
  delete document.documentElement.dataset.loaded;
  window.history.replaceState(null, '', '/#proofs');
  render(<SiteHeader />);
  expect(window.location.href.endsWith('/')).toBe(true);
  expect(document.documentElement.dataset.loaded).toBeDefined();
});
