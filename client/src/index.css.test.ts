/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Read from disk: Vitest processes CSS imports, which leaves them empty.
const css = readFileSync('src/index.css', 'utf8');

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const pattern = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/, /g, ',\\s*');
  return new RegExp(`(?:^|[{}/])\\s*${pattern}\\s*\\{([^{}]*)\\}`, 'm').exec(css)?.[1] ?? '';
}

// jsdom resolves no CSS variable, so this reads the stylesheet: e2e/theme-application.spec.ts
// checks the computed fonts.
describe('index.css fonts', () => {
  const FALLBACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

  it('takes the heading and body fonts from the theme variables, with Inter as fallback', () => {
    expect(rule(':root')).toContain(`--theme-font-heading: var(--font-primary, 'Inter'), ${FALLBACK};`);
    expect(rule(':root')).toContain(`--theme-font-body: var(--font-secondary, 'Inter'), ${FALLBACK};`);
  });

  it('applies the body font to the page and the heading font to the headings', () => {
    expect(rule('body')).toContain('font-family: var(--theme-font-body);');
    expect(rule('h1, h2, h3, h4, h5, h6')).toContain('font-family: var(--theme-font-heading);');
  });
});
