import * as React from 'react';
import { act, render } from '@testing-library/react';
import { isRefreshBusy, resetRefreshActivity, setRefreshBusy, subscribeRefreshBusy, useReportRefreshBusy } from '../refresh-activity';

beforeEach(() => resetRefreshActivity());

function Reporter({ busy }: { busy: boolean }) {
  useReportRefreshBusy(busy);
  return null;
}

describe('refresh activity', () => {
  it('is busy while any reporter is busy', () => {
    setRefreshBusy('a', true);
    setRefreshBusy('b', true);
    setRefreshBusy('a', false);
    expect(isRefreshBusy()).toBe(true);
    setRefreshBusy('b', false);
    expect(isRefreshBusy()).toBe(false);
  });

  it('notifies on change only', () => {
    const l = jest.fn();
    const off = subscribeRefreshBusy(l);
    setRefreshBusy('a', true);
    setRefreshBusy('a', true);
    setRefreshBusy('a', false);
    off();
    setRefreshBusy('a', true);
    expect(l).toHaveBeenCalledTimes(2);
  });

  it('stops counting a component that unmounts while busy', () => {
    const view = render(<Reporter busy />);
    expect(isRefreshBusy()).toBe(true);
    view.rerender(<Reporter busy={false} />);
    expect(isRefreshBusy()).toBe(false);
    view.rerender(<Reporter busy />);
    act(() => view.unmount());
    expect(isRefreshBusy()).toBe(false);
  });
});
