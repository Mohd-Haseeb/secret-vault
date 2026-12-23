import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import React from 'react';
import { AccessibilityInfo, AppState, AppStateStatus, Modal } from 'react-native';
import PrivacyCover from '../src/components/app/PrivacyCover';
import SecretDetailScreen from '../src/screens/SecretDetailScreen';
import TotpScanScreen from '../src/screens/TotpScanScreen';
import { ThemeProvider } from '../src/theming';
import { quietActWarnings } from './support/quietAct';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
const mockLaunch = jest.fn();
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (...args: unknown[]) => mockLaunch(...args),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));
const mockDiscard = jest.fn(async (_uri: string) => undefined);
jest.mock('../src/storage/attachmentCleanup', () => ({
  ...jest.requireActual('../src/storage/attachmentCleanup'),
  discardOpenedAttachment: (uri: string) => mockDiscard(uri),
}));
jest.mock('expo-camera', () => ({
  CameraView: () => null,
  scanFromURLAsync: jest.fn(async () => []),
  useCameraPermissions: () => [{ granted: true, canAskAgain: true }, jest.fn(), jest.fn(async () => undefined)],
}));
// Destructive and "leaves the app" questions: answer yes.
jest.mock('../src/components/ui/confirm', () => ({
  ...jest.requireActual('../src/components/ui/confirm'),
  useConfirm: () => (options: { onConfirm: () => void }) => options.onConfirm(),
}));

quietActWarnings();

const picked = (uri: string, more: object = {}) => ({ canceled: false, assets: [{ uri, ...more }] });

beforeEach(() => {
  mockLaunch.mockReset();
  mockDiscard.mockClear();
  (Sharing.shareAsync as jest.Mock).mockClear();
  (DocumentPicker.getDocumentAsync as jest.Mock).mockClear();
  vaultMock.reset({
    entries: [
      makeEntry({
        id: 'gh',
        label: 'GitHub',
        kind: 'login',
        attachments: [{ id: 'att_1', name: 'id.jpg', mime: 'image/jpeg', size: 2048, addedAt: '2026-01-01' }],
      }),
    ],
  });
});

describe('photos on iPhone', () => {
  it('attaches a photo from the photo library, not from Files', async () => {
    mockLaunch.mockResolvedValue(
      picked('file:///cache/ImagePicker/1.heic', { fileName: 'IMG_1.heic', mimeType: 'image/heic' }),
    );
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('Add photo');
    await act(async () => {
      fireEvent.press(screen.getByText('Add photo'));
    });
    expect(vaultMock.actions.addAttachment).toHaveBeenCalledWith('gh', {
      uri: 'file:///cache/ImagePicker/1.heic',
      name: 'IMG_1.heic',
      mime: 'image/heic',
    });
    expect(DocumentPicker.getDocumentAsync).not.toHaveBeenCalled();
  });

  it('does nothing when the photo picker is cancelled', async () => {
    mockLaunch.mockResolvedValue({ canceled: true, assets: null });
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('Add photo');
    await act(async () => {
      fireEvent.press(screen.getByText('Add photo'));
    });
    expect(vaultMock.actions.addAttachment).not.toHaveBeenCalled();
  });

  it('reads a QR code from a screenshot in the photo library', async () => {
    mockLaunch.mockResolvedValue(picked('file:///cache/ImagePicker/2.png'));
    renderScreen(TotpScanScreen, undefined, 'TotpScan');
    await screen.findByText('From image');
    await act(async () => {
      fireEvent.press(screen.getByText('From image'));
    });
    expect(require('expo-camera').scanFromURLAsync).toHaveBeenCalledWith('file:///cache/ImagePicker/2.png', ['qr']);
    expect(DocumentPicker.getDocumentAsync).not.toHaveBeenCalled();
  });
});

describe('sharing an attached picture on iPhone', () => {
  const viewerOpen = () => screen.UNSAFE_getAllByType(Modal).some((modal) => modal.props.visible);

  async function openAndShare() {
    vaultMock.actions.openAttachment.mockResolvedValue('file:///cache/opened-attachments/x/id.jpg');
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('id.jpg');
    await act(async () => {
      fireEvent.press(screen.getByText('id.jpg'));
    });
    expect(viewerOpen()).toBe(true);
    jest.useFakeTimers();
    await act(async () => {
      fireEvent.press(screen.getByText('Open with…'));
    });
  }
  afterEach(() => jest.useRealTimers());

  it('closes the viewer before the share sheet, and deletes the copy only afterwards', async () => {
    await openAndShare();
    expect(viewerOpen()).toBe(false);
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    expect(mockDiscard).not.toHaveBeenCalled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(400);
    });
    expect(Sharing.shareAsync).toHaveBeenCalledTimes(1);
    expect(mockDiscard).toHaveBeenCalledWith('file:///cache/opened-attachments/x/id.jpg');
  });

  it('shares nothing if the vault locks while the viewer closes', async () => {
    await openAndShare();
    await act(async () => {
      vaultMock.set({ lockVersion: 1 });
      await jest.advanceTimersByTimeAsync(400);
    });
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    expect(mockDiscard).toHaveBeenCalledWith('file:///cache/opened-attachments/x/id.jpg');
  });
});

describe('PrivacyCover', () => {
  it.each([
    [true, 1],
    [false, 0],
  ])('with Reduce Transparency %s, covers an inactive app %i times', async (reduce, covers) => {
    const listeners: ((state: AppStateStatus) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as never;
    });
    jest.spyOn(AccessibilityInfo, 'isReduceTransparencyEnabled').mockResolvedValue(reduce);
    render(
      <ThemeProvider>
        <PrivacyCover />
      </ThemeProvider>,
    );
    await act(async () => undefined);
    expect(screen.queryAllByTestId('privacy-cover')).toHaveLength(0);
    act(() => listeners.forEach((listener) => listener('inactive')));
    expect(screen.queryAllByTestId('privacy-cover')).toHaveLength(covers);
    act(() => listeners.forEach((listener) => listener('active')));
    expect(screen.queryAllByTestId('privacy-cover')).toHaveLength(0);
  });
});
