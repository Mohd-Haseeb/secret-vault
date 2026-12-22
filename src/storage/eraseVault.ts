import AsyncStorage from '@react-native-async-storage/async-storage';
import { eraseAttachmentStore } from './attachmentCleanup';
import { deleteAutoBackupKeyRecord } from './autoBackupStorage';
import { eraseStoredEntries } from './vaultStorage';

/**
 * Deletes every entry, attached file, setting and the automatic backup key. Backup files are the
 * user's way back, so those stay. Throws when anything secret may be left; safe to run again.
 */
export async function eraseVaultStorage(): Promise<void> {
  await eraseStoredEntries();
  await eraseAttachmentStore();
  await deleteAutoBackupKeyRecord();
  await AsyncStorage.clear();
}
