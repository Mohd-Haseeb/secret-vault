package expo.modules.vaultautofill

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/**
 * "Save to phone" for an exported backup: copies the (already encrypted) file to the place the
 * user picks in Android's own save dialog (ACTION_CREATE_DOCUMENT), which needs no storage
 * permission. The copy is read back and compared, so a file that was cut short is never
 * reported as saved.
 */
object SaveCopy {
  const val REQUEST_CODE = 0x5718

  /** Some document providers finish writing a moment after the stream is closed. */
  private const val READ_BACK_TRIES = 4
  private const val READ_BACK_WAIT_MS = 500L

  fun buildIntent(name: String, mimeType: String): Intent =
    Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = mimeType
      putExtra(Intent.EXTRA_TITLE, name)
    }

  /** The file behind a file:// [path], only when it is inside [cacheDir]; null otherwise. */
  fun sourceFile(cacheDir: File, path: String?): File? {
    val file = File(path ?: return null).canonicalFile
    val inCache = file.path.startsWith(cacheDir.canonicalFile.path + File.separator)
    return file.takeIf { inCache && it.isFile && it.length() > 0 }
  }

  /** Copies [source] to [target]; a copy that failed is removed again. Slow: not for the main thread. */
  fun save(context: Context, source: File, target: Uri): String {
    val resolver = context.contentResolver
    val result = copyAndCheck(
      source,
      openOut = {
        // "wt" also empties a longer file the user chose to replace; not every provider knows it.
        try {
          resolver.openOutputStream(target, "wt")
        } catch (_: Exception) {
          resolver.openOutputStream(target, "w")
        }
      },
      openIn = { resolver.openInputStream(target) },
    )
    if (result == "failed") {
      try {
        DocumentsContract.deleteDocument(resolver, target)
      } catch (_: Exception) {
        // Left for the user to delete; they are told that saving failed.
      }
    }
    return result
  }

  /**
   * "saved": written, and reads back the same. "unverified": written, but the place can't be read
   * back. "failed": not written, or it reads back different.
   */
  fun copyAndCheck(
    source: File,
    openOut: () -> OutputStream?,
    openIn: () -> InputStream?,
    wait: (Long) -> Unit = Thread::sleep,
  ): String {
    val expected = try {
      val digest = MessageDigest.getInstance("SHA-256")
      val out = openOut() ?: return "failed"
      out.use { target ->
        source.inputStream().use { input -> input.forEachChunk { buffer, count ->
          target.write(buffer, 0, count)
          digest.update(buffer, 0, count)
        } }
        target.flush()
      }
      digest.digest()
    } catch (_: Exception) {
      return "failed"
    }
    var readable = false
    for (attempt in 1..READ_BACK_TRIES) {
      if (attempt > 1) wait(READ_BACK_WAIT_MS)
      try {
        val digest = MessageDigest.getInstance("SHA-256")
        val input = openIn() ?: continue
        input.use { it.forEachChunk { buffer, count -> digest.update(buffer, 0, count) } }
        readable = true
        if (MessageDigest.isEqual(digest.digest(), expected)) return "saved"
      } catch (_: Exception) {
        // Try again.
      }
    }
    return if (readable) "failed" else "unverified"
  }

  private inline fun InputStream.forEachChunk(use: (ByteArray, Int) -> Unit) {
    val buffer = ByteArray(64 * 1024)
    while (true) {
      val count = read(buffer)
      if (count < 0) return
      use(buffer, count)
    }
  }
}
