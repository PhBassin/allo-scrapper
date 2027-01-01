import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import TypographyTab from './TypographyTab';

// Like a browser, refuses a font shorthand it cannot parse.
const check = vi.fn((font: string) => {
  if (!/^12px "[^"\\\n]*"$/.test(font)) throw new SyntaxError(`Could not resolve '${font}' as a font.`);
  return true;
});

// jsdom has no FontFaceSet; the font preview waits on it.
beforeAll(() => {
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve(), status: 'loaded', check },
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

  it('previews the first family of a saved value that has quotes', () => {
    const { body } = renderTab({ font_secondary: '"Times New Roman", serif' });

    expect(body).toHaveValue('"Times New Roman", serif');
    expect(check).toHaveBeenCalledWith('12px "Times New Roman"');
  });

  it('still shows the tab when the browser refuses a saved font', () => {
    const accepting = check.getMockImplementation()!;
    // Every time: React renders again after a first error.
    check.mockImplementation(() => {
      throw new SyntaxError('refused');
    });

    try {
      const { heading } = renderTab({ font_primary: 'Lora' });

      expect(heading).toHaveValue('Lora');
    } finally {
      check.mockImplementation(accepting);
    }
  });
});
