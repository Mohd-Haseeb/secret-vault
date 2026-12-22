package expo.modules.vaultautofill

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.OutputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SaveCopyTest {
  @get:Rule val folder = TemporaryFolder()

  private val bytes = ByteArray(200_000) { (it * 31).toByte() }
  private fun source(): File = folder.newFile().apply { writeBytes(bytes) }

  @Test fun savesAndReadsBackTheSameBytes() {
    val out = ByteArrayOutputStream()
    val result = SaveCopy.copyAndCheck(source(), { out }, { ByteArrayInputStream(out.toByteArray()) })
    assertEquals("saved", result)
    assertArrayEquals(bytes, out.toByteArray())
  }

  @Test fun aCopyThatWasCutShortFails() {
    val out = ByteArrayOutputStream()
    val cut = { ByteArrayInputStream(out.toByteArray().copyOf(1000)) }
    assertEquals("failed", SaveCopy.copyAndCheck(source(), { out }, cut, wait = {}))
    assertEquals("failed", SaveCopy.copyAndCheck(source(), { out }, { ByteArrayInputStream(ByteArray(0)) }, wait = {}))
  }

  @Test fun leftoversOfALongerReplacedFileFail() {
    val out = ByteArrayOutputStream()
    val longer = { ByteArrayInputStream(out.toByteArray() + byteArrayOf(1)) }
    assertEquals("failed", SaveCopy.copyAndCheck(source(), { out }, longer, wait = {}))
  }

  @Test fun waitsForAProviderThatFinishesLate() {
    val out = ByteArrayOutputStream()
    var reads = 0
    val late = {
      reads += 1
      ByteArrayInputStream(if (reads < 3) ByteArray(0) else out.toByteArray())
    }
    var waits = 0
    assertEquals("saved", SaveCopy.copyAndCheck(source(), { out }, late, wait = { waits += 1 }))
    assertEquals(2, waits)
  }

  @Test fun aFullOrMissingTargetFails() {
    val full = object : OutputStream() {
      override fun write(b: Int) = throw IOException("no space")
    }
    val read = { throw AssertionError("must not be read back") }
    assertEquals("failed", SaveCopy.copyAndCheck(source(), { full }, read, wait = {}))
    assertEquals("failed", SaveCopy.copyAndCheck(source(), { null }, read, wait = {}))
    assertEquals("failed", SaveCopy.copyAndCheck(source(), { throw FileNotFoundException() }, read, wait = {}))
  }

  @Test fun aPlaceThatCannotBeReadIsUnverified() {
    val result = SaveCopy.copyAndCheck(source(), { ByteArrayOutputStream() }, { throw FileNotFoundException() }, wait = {})
    assertEquals("unverified", result)
  }

  @Test fun onlyFilesInTheCacheFolder() {
    val cache = folder.newFolder("cache")
    val inside = File(cache, "exports/1/a.svbackup").apply { parentFile!!.mkdirs(); writeText("x") }
    val outside = folder.newFile("other").apply { writeText("x") }
    assertNotNull(SaveCopy.sourceFile(cache, inside.path))
    assertNull(SaveCopy.sourceFile(cache, outside.path))
    assertNull(SaveCopy.sourceFile(cache, "${cache.path}/../other"))
    assertNull(SaveCopy.sourceFile(cache, "${cache.path}/missing"))
    assertNull(SaveCopy.sourceFile(cache, File(cache, "empty").apply { createNewFile() }.path))
    assertNull(SaveCopy.sourceFile(cache, null))
  }
}
