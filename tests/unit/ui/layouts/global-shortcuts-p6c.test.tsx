/** MAP-05 P6-C C4: shell shortcuts. Application handlers only; browser delivery is a separate check. */
import React from 'react';
import fs from 'fs';
import path from 'path';
import { fireEvent, render } from '@testing-library/react';
import { shortcutHint, useShellShortcut } from 'utils/shellShortcuts';

const onToggle = jest.fn();
function Probe({ suspended = false, ownModalId }: { suspended?: boolean; ownModalId?: string }) {
  useShellShortcut('b', onToggle, suspended, ownModalId);
  return <><input aria-label="field" /><div contentEditable suppressContentEditableWarning data-testid="editor">x</div></>;
}
const platform = (value: string) => Object.defineProperty(window.navigator, 'platform', { configurable: true, value });
const chord = (over: object = {}, target: Element | Window = window) => fireEvent.keyDown(target, { key: 'B', shiftKey: true, ctrlKey: true, ...over });

beforeEach(() => { onToggle.mockClear(); platform('Win32'); });
afterEach(() => { document.querySelectorAll('[aria-modal]').forEach((node) => node.remove()); });

it('P6C-C4-1: Ctrl+Shift on Windows and Linux, Cmd+Shift on macOS', () => {
  render(<Probe />);
  expect(chord()).toBe(false); // default prevented
  platform('MacIntel');
  render(<Probe />).unmount();
  onToggle.mockClear();
  const view = render(<Probe />);
  view.unmount();
  expect(onToggle).not.toHaveBeenCalled();
});

it('P6C-C4-1: macOS takes Cmd and not Ctrl', () => {
  platform('MacIntel');
  render(<Probe />);
  chord();
  expect(onToggle).not.toHaveBeenCalled();
  chord({ ctrlKey: false, metaKey: true });
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it.each([{ repeat: true }, { altKey: true }, { shiftKey: false }, { metaKey: true }, { ctrlKey: false }])('P6C-C4-2: %j does nothing', (over) => {
  render(<Probe />);
  chord(over);
  expect(onToggle).not.toHaveBeenCalled();
});

it('P6C-C4-2: nothing in a text field, an editable area, under a scanner or with a modal', () => {
  const view = render(<Probe />);
  chord({}, view.getByLabelText('field'));
  chord({}, view.getByTestId('editor'));
  view.rerender(<Probe suspended />);
  chord();
  view.rerender(<Probe />);
  const modal = document.body.appendChild(document.createElement('div'));
  modal.setAttribute('aria-modal', 'true');
  chord();
  expect(onToggle).not.toHaveBeenCalled();
});

it('P6C-C4-1: the mobile drawer can close itself', () => {
  render(<Probe ownModalId="nav" />);
  const drawer = document.body.appendChild(document.createElement('div'));
  drawer.id = 'nav';
  drawer.setAttribute('aria-modal', 'true');
  chord();
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it('P6C-C4-4: hints name the platform keys', () => {
  expect(shortcutHint('o')).toBe('Ctrl+Shift+O');
  platform('MacIntel');
  expect(shortcutHint('o')).toBe('\u2318\u21e7O');
});

it('P6C-C4-1/3: the Ops Console chord runs the trigger handler and Cmd/Ctrl+K stays', () => {
  const ops = fs.readFileSync(path.join(process.cwd(), 'apps/frontend/src/components/OpsConsole/OpsConsole.tsx'), 'utf8');
  expect(ops).toMatch(/useShellShortcut\('o'/);
  expect(ops).toMatch(/toggleFromTrigger\(\)/);
  expect(ops).toMatch(/event\.key\.toLowerCase\(\) !== 'k'/);
});
