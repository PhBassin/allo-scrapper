import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ScheduleModal from './ScheduleModal';
import { CRON_PRESETS } from '../../utils/cron';
import type { ScrapeSchedule } from '../../types';

const makeSchedule = (overrides: Partial<ScrapeSchedule> = {}): ScrapeSchedule => ({
  id: 1,
  name: 'Friday scrape',
  description: 'Before the weekend',
  cron_expression: '30 6 * * 5',
  enabled: false,
  target_theaters: null,
  created_by: null,
  updated_by: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  last_run_at: null,
  last_run_status: null,
  ...overrides,
});

function renderModal(initial: { isOpen: boolean; schedule?: ScrapeSchedule | null }) {
  const onSave = vi.fn<React.ComponentProps<typeof ScheduleModal>['onSave']>().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const modal = (props: typeof initial) => <ScheduleModal {...props} onSave={onSave} onClose={onClose} />;
  const { rerender } = render(modal(initial));
  return { onSave, onClose, update: (props: typeof initial) => rerender(modal(props)) };
}

const nameInput = () => screen.getByPlaceholderText('e.g., Weekly Wednesday Scrape');
const descriptionInput = () => screen.getByPlaceholderText('Optional description');
const cronInput = () => screen.getByPlaceholderText('0 3 * * 3');
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const selectOption = (current: string, value: string) =>
  fireEvent.change(screen.getByDisplayValue(current), { target: { value } });

describe('ScheduleModal', () => {
  it('renders nothing while closed', () => {
    renderModal({ isOpen: false });

    expect(screen.queryByText('Create Schedule')).not.toBeInTheDocument();
  });

  it('starts a new schedule from the defaults', () => {
    renderModal({ isOpen: true });

    expect(screen.getByText('Create Schedule')).toBeInTheDocument();
    expect(nameInput()).toHaveValue('');
    expect(descriptionInput()).toHaveValue('');
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByText('0 3 * * 3')).toBeInTheDocument();
  });

  it.each([
    { case: 'mounted closed, then opened', mountedOpen: false },
    { case: 'mounted open', mountedOpen: true },
  ])('fills the form from the edited schedule ($case)', async ({ mountedOpen }) => {
    const schedule = makeSchedule();
    const { onSave, onClose, update } = renderModal({ isOpen: mountedOpen, schedule: mountedOpen ? schedule : null });
    update({ isOpen: true, schedule });

    expect(screen.getByText('Edit Schedule')).toBeInTheDocument();
    expect(nameInput()).toHaveValue('Friday scrape');
    expect(descriptionInput()).toHaveValue('Before the weekend');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByText('30 6 * * 5')).toBeInTheDocument();

    click('Save');

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      name: 'Friday scrape',
      description: 'Before the weekend',
      cron_expression: '30 6 * * 5',
      enabled: false,
    });
  });

  // The simple controls cannot represent these crons: saving must not rebuild
  // them from the controls.
  it.each(['0 */6 * * *', '0 3 * * 1-5', '0 3 * * 3-5'])('keeps the cron %s saved without any edit', async (cron) => {
    const { onSave, update } = renderModal({ isOpen: false, schedule: null });
    update({ isOpen: true, schedule: makeSchedule({ cron_expression: cron }) });
    expect(screen.getByText(cron)).toBeInTheDocument();

    click('Save');

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ cron_expression: cron })));
  });

  it('keeps a cron the simple controls cannot represent when only the other fields change', async () => {
    const { onSave } = renderModal({ isOpen: true, schedule: makeSchedule({ cron_expression: '0 3 * * 1-5' }) });
    fireEvent.change(nameInput(), { target: { value: 'Weekdays' } });
    fireEvent.change(descriptionInput(), { target: { value: 'Working days' } });
    fireEvent.click(screen.getByRole('checkbox'));

    click('Save');

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        name: 'Weekdays',
        description: 'Working days',
        cron_expression: '0 3 * * 1-5',
        enabled: true,
      })
    );
  });

  it('drops the unsaved input, the errors and the advanced mode when reopened', () => {
    const { update } = renderModal({ isOpen: true });
    click('Create');
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    fireEvent.change(nameInput(), { target: { value: 'Unsaved' } });
    click('Advanced');
    fireEvent.change(cronInput(), { target: { value: '15 4 * * *' } });

    update({ isOpen: false });
    update({ isOpen: true });

    expect(nameInput()).toHaveValue('');
    expect(screen.queryByText('Name is required')).not.toBeInTheDocument();
    expect(screen.getByText('0 3 * * 3')).toBeInTheDocument();
  });

  it('refills the form when the schedule changes while open', () => {
    const { update } = renderModal({ isOpen: true, schedule: makeSchedule() });
    fireEvent.change(nameInput(), { target: { value: 'Unsaved' } });

    update({ isOpen: true, schedule: makeSchedule({ id: 2, name: 'Monthly scrape', cron_expression: '0 5 2 * *' }) });

    expect(nameInput()).toHaveValue('Monthly scrape');
    expect(screen.getByText('0 5 2 * *')).toBeInTheDocument();
  });

  it('goes back to the simple mode when the schedule changes, however many clicks opened the advanced one', () => {
    const { update } = renderModal({ isOpen: true, schedule: makeSchedule() });
    for (let i = 0; i < 4; i++) click('Advanced');

    update({ isOpen: true, schedule: makeSchedule({ id: 2, cron_expression: '0 5 2 * *' }) });

    expect(screen.getByDisplayValue('Monthly')).toBeInTheDocument();
  });

  it('keeps the unsaved input when the parent re-renders with the same schedule', () => {
    const schedule = makeSchedule();
    const { update } = renderModal({ isOpen: true, schedule });
    fireEvent.change(nameInput(), { target: { value: 'Unsaved' } });

    update({ isOpen: true, schedule });

    expect(nameInput()).toHaveValue('Unsaved');
  });

  it('updates the cron with every simple control', () => {
    renderModal({ isOpen: true });

    click('Mon');
    expect(screen.getByText('0 3 * * 1,3')).toBeInTheDocument();
    click('Wed');
    expect(screen.getByText('0 3 * * 1')).toBeInTheDocument();
    selectOption('03', '7');
    selectOption('00', '15');
    expect(screen.getByText('15 7 * * 1')).toBeInTheDocument();
    selectOption('Weekly', 'monthly');
    selectOption('1', '12');
    expect(screen.getByText('15 7 12 * *')).toBeInTheDocument();
    selectOption('Monthly', 'daily');
    expect(screen.getByText('15 7 * * *')).toBeInTheDocument();
  });

  it('rebuilds from the controls a cron they cannot represent, as soon as one changes', async () => {
    const { onSave } = renderModal({ isOpen: true, schedule: makeSchedule({ cron_expression: '0 3 * * 1-5' }) });

    selectOption('00', '15');
    expect(screen.getByText('15 3 * * 1')).toBeInTheDocument();
    click('Save');

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ cron_expression: '15 3 * * 1' })));
  });

  it('applies a preset to the cron and to the simple controls', () => {
    renderModal({ isOpen: true });

    click('1st of month at 3am');

    expect(screen.getByText('0 3 1 * *')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Monthly')).toBeInTheDocument();
  });

  it.each(CRON_PRESETS)('saves the exact cron of the preset "$label"', async ({ label, value }) => {
    const { onSave } = renderModal({ isOpen: true, schedule: makeSchedule() });

    click(label);
    click('Save');

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ cron_expression: value })));
  });

  it('saves the cron typed in advanced mode', async () => {
    const { onSave } = renderModal({ isOpen: true, schedule: makeSchedule() });
    click('Advanced');
    expect(cronInput()).toHaveValue('30 6 * * 5');

    fireEvent.change(cronInput(), { target: { value: '0 */6 * * *' } });
    click('Save');

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ cron_expression: '0 */6 * * *' })));
  });

  it('goes back to the cron of the simple controls when leaving the advanced mode', () => {
    renderModal({ isOpen: true, schedule: makeSchedule() });
    click('Advanced');
    fireEvent.change(cronInput(), { target: { value: '0 */6 * * *' } });

    click('Simple');

    expect(screen.getByText('30 6 * * 5')).toBeInTheDocument();
  });

  it.each([
    { typed: 'nothing typed', edit: () => {} },
    { typed: 'another cron typed', edit: () => fireEvent.change(cronInput(), { target: { value: '15 4 * * *' } }) },
  ])('goes back to a cron the simple controls cannot represent when leaving the advanced mode ($typed)', async ({ edit }) => {
    const { onSave } = renderModal({ isOpen: true, schedule: makeSchedule({ cron_expression: '0 3 * * 3-5' }) });
    click('Advanced');
    edit();

    click('Simple');
    expect(screen.getByText('0 3 * * 3-5')).toBeInTheDocument();
    click('Save');

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ cron_expression: '0 3 * * 3-5' })));
  });

  it('goes back to the last cron of the simple mode, not to the one of the opened schedule', () => {
    renderModal({ isOpen: true, schedule: makeSchedule() });
    click('Every 6 hours');
    click('Advanced');
    click('Simple');
    expect(screen.getByText('0 */6 * * *')).toBeInTheDocument();

    selectOption('Daily', 'monthly');
    click('Advanced');
    click('Simple');
    expect(screen.getByText('0 0 1 * *')).toBeInTheDocument();
  });

  it('refuses an invalid cron and an empty name', () => {
    const { onSave } = renderModal({ isOpen: true });
    click('Advanced');
    fireEvent.change(cronInput(), { target: { value: '0 3 *' } });

    click('Create');

    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(screen.getByText('Cron expression must have 5 parts')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('says in simple mode why an opened schedule with an invalid cron is not saved', () => {
    const { onSave, update } = renderModal({ isOpen: true, schedule: makeSchedule() });
    update({ isOpen: true, schedule: makeSchedule({ id: 2, cron_expression: '0 0 3 * * *' }) });

    click('Save');

    expect(screen.getByText('Cron expression must have 5 parts')).toBeInTheDocument();
    expect(screen.getByText('0 0 3 * * *')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it.each([
    { fix: 'a preset is chosen', apply: () => click('Every 6 hours') },
    { fix: 'a simple control changes', apply: () => selectOption('Weekly', 'daily') },
  ])('drops the cron error of the simple mode once $fix', ({ apply }) => {
    renderModal({ isOpen: true, schedule: makeSchedule({ cron_expression: '0 0 3 * * *' }) });
    click('Save');
    expect(screen.getByText('Cron expression must have 5 parts')).toBeInTheDocument();

    apply();

    expect(screen.queryByText('Cron expression must have 5 parts')).not.toBeInTheDocument();
  });

  it('drops the error of the cron typed in advanced mode when going back to a valid simple one', () => {
    renderModal({ isOpen: true, schedule: makeSchedule() });
    click('Advanced');
    fireEvent.change(cronInput(), { target: { value: '0 3 *' } });
    click('Save');
    expect(screen.getByText('Cron expression must have 5 parts')).toBeInTheDocument();

    click('Simple');

    expect(screen.queryByText('Cron expression must have 5 parts')).not.toBeInTheDocument();
  });

  it('stays open and shows the error when the save fails', async () => {
    const { onSave, onClose } = renderModal({ isOpen: true, schedule: makeSchedule() });
    onSave.mockRejectedValue(new Error('Name already used'));

    click('Save');

    expect(await screen.findByText('Name already used')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
