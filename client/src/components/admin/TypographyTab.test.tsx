import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import TypographyTab from './TypographyTab';

// jsdom has no FontFaceSet; the font preview waits on it.
beforeAll(() => {
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve(), status: 'loaded', check: () => true },
  });
});

afterAll(() => {
  Reflect.deleteProperty(document, 'fonts');
});

function renderTab(value: Parameters<typeof TypographyTab>[0]['value']) {
  const onChange = vi.fn();
  render(<TypographyTab value={value} onChange={onChange} disabled={false} />);
  const [heading, body] = screen.getAllByRole<HTMLSelectElement>('combobox');
  return { heading, body, onChange };
}

describe('TypographyTab', () => {
  it('shows the saved fonts', () => {
    const { heading, body } = renderTab({ font_primary: 'Lora', font_secondary: 'Karla' });

    expect(heading).toHaveValue('Lora');
    expect(body).toHaveValue('Karla');
  });

  it('reports a new heading font as font_primary and a new body font as font_secondary', () => {
    const { heading, body, onChange } = renderTab({ font_primary: 'Lora', font_secondary: 'Karla' });

    fireEvent.change(heading, { target: { value: 'Oswald' } });
    fireEvent.change(body, { target: { value: 'Lato' } });

    expect(onChange.mock.calls).toEqual([
      ['font_primary', 'Oswald'],
      ['font_secondary', 'Lato'],
    ]);
  });

  it('shows a saved font that the list does not offer', () => {
    const { heading, body } = renderTab({ font_primary: 'Georgia', font_secondary: 'Arial, sans-serif' });

    expect(heading).toHaveValue('Georgia');
    expect(body).toHaveValue('Arial, sans-serif');
  });

  it('shows Inter, the factory font, when no font is set', () => {
    const { heading, body } = renderTab({});

    expect(heading).toHaveValue('Inter');
    expect(body).toHaveValue('Inter');
  });

  it('offers Inter for the headings after another font is chosen', () => {
    const { heading } = renderTab({ font_primary: 'Lora' });

    expect(within(heading).getByRole('option', { name: 'Inter' })).toBeInTheDocument();
  });
});
