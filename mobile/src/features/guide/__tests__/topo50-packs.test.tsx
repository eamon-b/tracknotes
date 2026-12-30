/**
 * The Offline maps screen's NZ Topo50 cards: what each says in each state,
 * and that each button acts on its own section's pack.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Text } from 'react-native';
import { nzTopo50Packs } from '@lib/nz-topo50';
import { approxSize, topo50CardModel } from '../topo50-pack-card';
import { Topo50Packs, TOPO50_PACKS_NOTE } from '../Topo50Packs';
import { useDownloadsStore, type TrailDownload } from '../../../state/downloads-store';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }), isDark: false }),
}));

jest.mock('../../../services/tile-manager', () => ({
  tileManager: {
    getTrailStatus: jest.fn(() => ({ totalSizeBytes: 452_984_832 })),
    getKeptDownloadBytes: jest.fn(() => 0),
  },
}));

const NORTH = nzTopo50Packs('te_araroa')[0];
const IDLE: TrailDownload = { state: 'absent', downloading: false, progress: 0 };
const configured = { configured: true, sizeOnDisk: 0 };

describe('topo50CardModel', () => {
  it('quotes the estimate until the manifest gives the real size', () => {
    expect(topo50CardModel(NORTH, IDLE, configured).title).toBe(
      `NZ Topo50 — North Island (${approxSize(NORTH.approxBytes)})`,
    );
    expect(
      topo50CardModel(NORTH, { ...IDLE, remoteSizeBytes: 300 * 1024 * 1024 }, configured).title,
    ).toBe('NZ Topo50 — North Island (~300 MB)');
  });

  it('offers Download when absent, and disables it with no pack host', () => {
    const model = topo50CardModel(NORTH, IDLE, configured);
    expect(model).toMatchObject({
      status: 'Not downloaded',
      primary: { action: 'download', label: 'Download', disabled: false },
      canDelete: false,
      progress: null,
    });
    expect(
      topo50CardModel(NORTH, IDLE, { configured: false, sizeOnDisk: 0 }).primary.disabled,
    ).toBe(true);
  });

  it('offers Cancel with progress while downloading', () => {
    const model = topo50CardModel(
      NORTH,
      { ...IDLE, downloading: true, progress: 0.42 },
      configured,
    );
    expect(model).toMatchObject({
      status: 'Downloading… 42%',
      primary: { action: 'cancel', label: 'Cancel' },
      progress: 0.42,
      canDelete: false,
    });
  });

  it('offers Update and Delete when a newer pack is served', () => {
    const model = topo50CardModel(
      NORTH,
      { ...IDLE, state: 'complete', updateAvailable: true, remoteVersion: '2027-03-01' },
      { configured: true, sizeOnDisk: 452_984_832 },
    );
    expect(model).toMatchObject({
      status: 'Downloaded',
      updateBadge: 'Update available (2027-03-01)',
      onDevice: 'On device: 432.0 MB',
      primary: { action: 'download', label: 'Update' },
      canDelete: true,
    });
  });

  it('says what an interrupted download keeps, and lets it be deleted', () => {
    const kept = { ...configured, keptBytes: 200 * 1024 * 1024 };
    expect(topo50CardModel(NORTH, IDLE, kept)).toMatchObject({
      status: 'Download interrupted',
      onDevice: '200.0 MB of an interrupted download is kept',
      primary: { action: 'download', label: 'Resume download' },
      canDelete: true,
    });
    expect(topo50CardModel(NORTH, { ...IDLE, downloading: true }, kept)).toMatchObject({
      onDevice: undefined,
      primary: { action: 'cancel' },
      canDelete: false,
    });
  });

  it('says a partial download needs finishing, and shows an error', () => {
    expect(topo50CardModel(NORTH, { ...IDLE, state: 'partial' }, configured)).toMatchObject({
      status: 'Partial download — download again to finish',
      canDelete: true,
    });
    expect(topo50CardModel(NORTH, { ...IDLE, error: 'Size mismatch' }, configured).status).toBe(
      'Error: Size mismatch',
    );
  });
});

describe('Topo50Packs', () => {
  const texts = (tree: ReactTestRenderer) =>
    tree.root.findAllByType(Text).map((t) => String(t.props.children));
  const button = (tree: ReactTestRenderer, label: string) =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];
  const press = (tree: ReactTestRenderer, label: string) => {
    const target = button(tree, label);
    expect(target).toBeDefined();
    act(() => {
      (target.props.onPress as () => void)();
    });
  };

  const actions = {
    hydrate: jest.fn(),
    loadRemoteSizes: jest.fn(async () => {}),
    checkForUpdates: jest.fn(async () => {}),
    startDownload: jest.fn(async () => {}),
    cancel: jest.fn(async () => {}),
    deleteTiles: jest.fn(),
  };

  const mounted: ReactTestRenderer[] = [];
  afterEach(() => {
    act(() => mounted.splice(0).forEach((t) => t.unmount()));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    useDownloadsStore.setState({
      ...actions,
      byTrail: {
        'te_araroa.topo50-south': { ...IDLE, state: 'complete' },
      },
    });
  });

  function render(baseUrl = 'https://data.example') {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <Topo50Packs sections={nzTopo50Packs('te_araroa')} baseUrl={baseUrl} />,
      );
    });
    mounted.push(tree);
    return tree;
  }

  it('says the packs are optional and lists one card per island', () => {
    const tree = render();
    const all = texts(tree);
    expect(all).toContain('NZ Topo50 (optional)');
    expect(all).toContain(TOPO50_PACKS_NOTE);
    expect(all.filter((t) => t.startsWith('NZ Topo50 — '))).toEqual([
      expect.stringMatching(/^NZ Topo50 — North Island \(~\d+ MB\)$/),
      expect.stringMatching(/^NZ Topo50 — South Island \(~\d+ MB\)$/),
    ]);
  });

  it('reads status, sizes and updates for its packs on open', () => {
    render();
    const ids = ['te_araroa.topo50-north', 'te_araroa.topo50-south'];
    expect(actions.hydrate).toHaveBeenCalledWith(ids);
    expect(actions.loadRemoteSizes).toHaveBeenCalledWith(ids, 'https://data.example');
    expect(actions.checkForUpdates).toHaveBeenCalledWith(ids, 'https://data.example');
  });

  it('downloads, and deletes, the section whose button was pressed', () => {
    const tree = render();
    press(tree, 'Download NZ Topo50 North Island');
    expect(actions.startDownload).toHaveBeenCalledWith(
      'te_araroa.topo50-north',
      'https://data.example',
    );
    press(tree, 'Delete NZ Topo50 South Island');
    expect(actions.deleteTiles).toHaveBeenCalledWith('te_araroa.topo50-south');
  });

  it('cancels a running download', () => {
    useDownloadsStore.setState({
      byTrail: { 'te_araroa.topo50-north': { ...IDLE, downloading: true, progress: 0.1 } },
    });
    const tree = render();
    press(tree, 'Cancel NZ Topo50 North Island');
    expect(actions.cancel).toHaveBeenCalledWith('te_araroa.topo50-north');
  });

  it('asks the host nothing when there is none', () => {
    render('');
    expect(actions.loadRemoteSizes).not.toHaveBeenCalled();
    expect(actions.checkForUpdates).not.toHaveBeenCalled();
  });
});
