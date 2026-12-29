import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useContext, type ReactNode } from 'react';
import type { AppSettings } from '../api/settings';
import { SettingsContext } from '../contexts/SettingsContext';
import { useSettingsForm } from './useSettingsForm';

const settings = (site_name: string) => ({ id: 1, site_name, email_from_name: 'Contact' }) as AppSettings;

function renderForm(initial: AppSettings | null) {
  let adminSettings = initial;
  const refreshAdminSettings = vi.fn(async () => {});
  function Wrapper({ children }: { children: ReactNode }) {
    const defaults = useContext(SettingsContext);
    return (
      <SettingsContext.Provider value={{ ...defaults, adminSettings, refreshAdminSettings }}>
        {children}
      </SettingsContext.Provider>
    );
  }
  const { result, rerender } = renderHook(() => useSettingsForm(), { wrapper: Wrapper });
  return {
    result,
    refreshAdminSettings,
    receive: (next: AppSettings | null) => {
      adminSettings = next;
      rerender();
    },
  };
}

describe('useSettingsForm - form data', () => {
  it('asks for the settings on mount and fills the form when they arrive', () => {
    const { result, refreshAdminSettings, receive } = renderForm(null);
    expect(refreshAdminSettings).toHaveBeenCalledTimes(1);
    expect(result.current.formData).toEqual({});

    receive(settings('Mon site'));

    expect(result.current.formData).toMatchObject({ site_name: 'Mon site', email_from_name: 'Contact' });
    expect(result.current.formData).not.toHaveProperty('id');
    expect(refreshAdminSettings).toHaveBeenCalledTimes(1);
  });

  it('starts from the settings that are already loaded', () => {
    const { result } = renderForm(settings('Mon site'));

    expect(result.current.formData.site_name).toBe('Mon site');
    expect(result.current.hasChanges).toBe(false);
  });

  it('keeps the edits on a re-render, and replaces them when new settings arrive', () => {
    const loaded = settings('Mon site');
    const { result, receive } = renderForm(loaded);
    act(() => result.current.handleFieldChange('site_name', 'Unsaved'));

    receive(loaded);
    expect(result.current.formData.site_name).toBe('Unsaved');

    receive(settings('From the server'));
    expect(result.current.formData.site_name).toBe('From the server');
  });
});
