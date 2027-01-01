// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SiteHeader } from '@/components/LandingMotion';

/** The header on a page with this section. */
const page = (section: string) =>
  render(
    <>
      <SiteHeader />
      <section id={section} />
    </>
  );

afterEach(cleanup);

it('takes the section out of the address after a click on its link, and nothing else', async () => {
  window.history.replaceState(null, '', '/attack?from=test');
  page('add-rule');
  window.location.hash = 'add-rule';
  await waitFor(() => expect(window.location.hash).toBe(''));
  expect(window.location.pathname + window.location.search).toBe('/attack?from=test');
});

it('takes it out after a visitor came from another page too, and only then scrolls smoothly', () => {
  delete document.documentElement.dataset.loaded;
  window.history.replaceState(null, '', '/#proofs');
  page('proofs');
  expect(window.location.href.endsWith('/')).toBe(true);
  expect(document.documentElement.dataset.loaded).toBeDefined();
});

it('leaves a section there that the page does not show yet, so that the page can still go to it', () => {
  window.history.replaceState(null, '', '/attack#computer');
  page('something-else');
  expect(window.location.hash).toBe('#computer');
});
