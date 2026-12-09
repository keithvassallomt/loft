import { describe, it, expect } from 'vitest';
import { enableChromiumFeatures, mergeFeatureList, LOFT_ENABLED_FEATURES } from '../src/main/chromiumFeatures';

function fakeCommandLine(initial?: string) {
  const switches = new Map<string, string>();
  if (initial !== undefined) switches.set('enable-features', initial);
  return {
    switches,
    getSwitchValue: (name: string) => switches.get(name) ?? '',
    appendSwitch: (name: string, value = '') => { switches.set(name, value); },
  };
}

describe('mergeFeatureList', () => {
  it('starts a list from nothing', () => {
    expect(mergeFeatureList('', ['A'])).toBe('A');
  });
  it('keeps existing features and appends new ones', () => {
    expect(mergeFeatureList('X,Y', ['A'])).toBe('X,Y,A');
  });
  it('does not duplicate a feature already present', () => {
    expect(mergeFeatureList('A,X', ['A'])).toBe('A,X');
  });
  it('tolerates stray whitespace and empty entries', () => {
    expect(mergeFeatureList(' X ,,Y,', ['A'])).toBe('X,Y,A');
  });
});

describe('enableChromiumFeatures', () => {
  it('no longer needs the file-transfer portal flag: Chromium 156 has it on by default', () => {
    expect(LOFT_ENABLED_FEATURES).not.toContain('XdgFileTransferPortal');
  });
  it('appends the given features', () => {
    const cl = fakeCommandLine();
    enableChromiumFeatures(cl, ['WebRtcPipeWireCamera']);
    expect(cl.switches.get('enable-features')).toBe('WebRtcPipeWireCamera');
  });
  it('preserves an --enable-features passed on the command line', () => {
    const cl = fakeCommandLine('X');
    enableChromiumFeatures(cl, ['WebRtcPipeWireCamera']);
    expect(cl.switches.get('enable-features')).toBe('X,WebRtcPipeWireCamera');
  });
  it('leaves the command line untouched when there is nothing to add', () => {
    const untouched = fakeCommandLine();
    enableChromiumFeatures(untouched, []);
    expect(untouched.switches.has('enable-features')).toBe(false);
    const passed = fakeCommandLine('X');
    enableChromiumFeatures(passed, []);
    expect(passed.switches.get('enable-features')).toBe('X');
  });
});
